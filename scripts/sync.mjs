import { appendFileSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import { decode, fingerprint, parseListing, request, loadSources } from './listings.mjs'
import { openIndex, summarize } from './database.mjs'

const sources = loadSources()
const offline = process.argv.includes('--offline')
const snapshot = process.argv.includes('--snapshot')
const full = process.argv.includes('--full')
const force = process.argv.includes('--refresh')
const db = openIndex()
// Existing links in restored checkpoints predate tracking. Never invent arrival dates for them.
const record = db.prepare('INSERT OR IGNORE INTO arrivals VALUES (?,?)')
const find = db.prepare('SELECT checked,links,version FROM pages WHERE url=?')
const save = db.prepare(`INSERT INTO pages (url,checked,links,version) VALUES (?,?,?,2)
  ON CONFLICT(url) DO UPDATE SET checked=excluded.checked,links=excluded.links,version=2`)
const retry = db.prepare('SELECT attempted FROM failures WHERE url=?')
const fail = db.prepare('INSERT OR REPLACE INTO failures VALUES (?,?)')
const clear = db.prepare('DELETE FROM failures WHERE url=?')

function budget(name) {
  if (!process.env[name]) return Infinity
  const n = Number(process.env[name])
  if (!Number.isSafeInteger(n) || n <= 0) throw new Error(name + ' must be a positive integer')
  return n
}

// There is no default request or time cap. A runner can stop at a checkpoint
// and dispatch the next job. SQLite is the queue: missing children are discovered
// again on restart without depending on a particular order or an in-memory cursor.
const now = Date.now()
const limit = full ? Infinity : budget('PAGES_PER_SOURCE')
const groupSize = 6
const batchTime = (budget('SYNC_SECONDS') * 1000) / Math.max(1, Math.ceil(sources.length / groupSize))
const hour = 3600000
const normalize = (text) => text.toLowerCase().replace(/[^\p{L}\p{M}\p{N}]/gu, '')
const priority = normalize(process.env.INDEX_FIRST || '')

async function scan(root) {
  const deadline = Date.now() + batchTime
  const preferred = [],
    unseen = [],
    stale = []
  const seen = new Set()
  let checked = 0,
    failed = 0,
    consecutiveErrors = 0,
    paused = false

  function children(url, depth, links) {
    for (const link of links) if (link.endsWith('/')) enqueue(url + link, depth + 1)
  }
  function enqueue(url, depth) {
    if (seen.has(url)) return
    seen.add(url)
    const prev = find.get(url)
    const failure = retry.get(url)
    const later = depth && !full && !force && failure && now - failure.attempted < 24 * hour
    // Spread the large groups of existing folders across scheduled runs.
    const spread = depth > 2 ? parseInt(fingerprint(url).slice(0, 4), 16) : 0
    const ttl = depth <= 2 ? 5 : depth === 3 ? 24 + (spread % 24) : 72 + (spread % 96)
    const fresh = !force && !failure && prev?.version === 2 && now - prev.checked < ttl * hour
    if (fresh || later) {
      if (prev) children(url, depth, JSON.parse(prev.links))
      return
    }
    // Resolve stale parents before requesting their children. Removed folders
    // must not be fetched or relinked by a leftover queue entry.
    const job = { url, depth, checked: prev?.checked }
    if (!depth || (priority && normalize(decode(url.slice(root.length))).includes(priority)))
      preferred.push(job)
    else if (prev) stale.push(job)
    else unseen.push(job)
  }
  enqueue(root, 0)
  stale.sort((a, b) => a.checked - b.checked || a.depth - b.depth)
  let nextPriority = 0,
    nextNew = 0,
    nextOld = 0,
    attempts = 0
  const remaining = () => preferred.length - nextPriority + unseen.length - nextNew + stale.length - nextOld

  async function visit({ url, depth, checked: previous }) {
    let body, links
    try {
      body = await request(url, 16_000_000)
      links = parseListing(body.toString(), url)
    } catch (error) {
      fail.run(url, Date.now())
      if (++failed <= 4) console.warn(url, error.cause?.message ?? error.message)
      // A folder can return an HTML page without a directory listing. Treat
      // that as a single unavailable folder, just like a 403 or 404.
      if (error.status === 429) paused = true
      if ((!body && !error.status) || error.status >= 500) consecutiveErrors++
      else consecutiveErrors = 0
      if (previous !== undefined) children(url, depth, JSON.parse(find.get(url).links))
      return
    }
    consecutiveErrors = 0
    db.exec('BEGIN IMMEDIATE')
    const existing = new Set(JSON.parse(find.get(url)?.links ?? '[]'))
    const time = Date.now()
    for (const link of links) {
      if (!link.endsWith('/') && !existing.has(link)) record.run(url + link, time)
    }
    save.run(url, time, JSON.stringify(links))
    clear.run(url)
    db.exec('COMMIT')
    checked++
    children(url, depth, links)
  }
  while (remaining() && attempts < limit && Date.now() < deadline) {
    const batch = []
    while (remaining() && batch.length < 2 && attempts < limit) {
      let job
      if (nextPriority < preferred.length) job = preferred[nextPriority++]
      else if (nextOld < stale.length && (nextNew >= unseen.length || attempts % 3 === 0))
        job = stale[nextOld++]
      else job = unseen[nextNew++]
      batch.push(job)
      attempts++
    }
    const started = Date.now()
    await Promise.all(batch.map(visit))
    if (paused || consecutiveErrors >= 8) {
      paused = true
      console.warn(
        root,
        'Paused after rate limiting or repeated connection errors. Will retry on the next scheduled scan.',
      )
      break
    }
    if (attempts % 500 < 2) console.log(root, { checked, failed, queued: remaining() })
    if (remaining() && attempts < limit) await sleep(Math.max(0, 500 - (Date.now() - started)))
  }
  console.log(root, { checked, failed, remaining: remaining(), paused })
  return !paused && remaining() > 0 && attempts > 0
}

try {
  let resume = false
  if (!offline) {
    for (let i = 0; i < sources.length; i += groupSize) {
      const more = await Promise.all(sources.slice(i, i + groupSize).map(scan))
      if (more.some(Boolean)) resume = true
    }
  }
  if (!offline || snapshot) {
    const summary = summarize(db, sources, { prune: !offline, snapshot })
    console.table(summary)
    if (process.argv.includes('--report')) {
      if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, 'resume=' + resume + '\n')
      if (process.env.GITHUB_STEP_SUMMARY) {
        const rows = Object.values(summary).map((s, i) =>
          ['Server ' + (i + 1), s.directories, s.files, s.pending, s.failed].join(' | '),
        )
        appendFileSync(
          process.env.GITHUB_STEP_SUMMARY,
          [
            '## Directory index',
            '',
            'Source | Scanned folders | Files | Waiting | Unavailable',
            '---|---:|---:|---:|---:',
            ...rows,
            '',
            resume
              ? 'More listings are queued. The next scan will continue from this checkpoint.'
              : 'The next scheduled scan will refresh due listings and retry unavailable sources.',
            '',
          ].join('\n'),
        )
      }
    }
  }
} finally {
  db.close()
}
