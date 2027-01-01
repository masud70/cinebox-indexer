import { DatabaseSync } from 'node:sqlite'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { gzipSync, gunzipSync } from 'node:zlib'
import { fingerprint } from './listings.mjs'
import { dayMs } from './refresh.mjs'

const seed = 'data/listings.json.gz'

export function openIndex() {
  mkdirSync('.cache', { recursive: true })
  const db = new DatabaseSync('.cache/listings.db', { timeout: 10000 })
  db.exec(`
    CREATE TABLE IF NOT EXISTS pages (url TEXT PRIMARY KEY, checked INTEGER, links TEXT, version INTEGER DEFAULT 1);
    CREATE TABLE IF NOT EXISTS arrivals (url TEXT PRIMARY KEY, first_seen INTEGER NOT NULL) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS failures (url TEXT PRIMARY KEY, attempted INTEGER);
    CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);
  `)
  if (
    !db
      .prepare('PRAGMA table_info(pages)')
      .all()
      .some((col) => col.name === 'version')
  ) {
    db.exec('ALTER TABLE pages ADD COLUMN version INTEGER DEFAULT 1')
  }
  if (!existsSync(seed)) return db
  const buffer = readFileSync(seed)
  const revision = fingerprint(buffer)
  if (db.prepare("SELECT value FROM settings WHERE key='seed'").get()?.value === revision) return db

  // Merge a newer bundled snapshot without rolling a runner's checkpoint back.
  const snapshot = JSON.parse(gunzipSync(buffer))
  const insert = db.prepare(`INSERT INTO pages(url,checked,links,version) VALUES (?,?,?,?)
    ON CONFLICT(url) DO UPDATE SET checked=excluded.checked, links=excluded.links, version=excluded.version
    WHERE excluded.version>pages.version OR (excluded.version=pages.version AND excluded.checked>pages.checked)`)
  const arrival = db.prepare('INSERT OR IGNORE INTO arrivals VALUES (?,?)')
  const failure = db.prepare(`INSERT INTO failures(url, attempted) VALUES (?,?)
    ON CONFLICT(url) DO UPDATE SET attempted=excluded.attempted WHERE excluded.attempted>failures.attempted`)
  db.exec('BEGIN IMMEDIATE')
  for (const [url, checked, links, version = 1] of snapshot.pages ?? snapshot)
    insert.run(url, checked, links, version)
  for (const [url, time] of snapshot.arrivals ?? []) arrival.run(url, time)
  for (const [url, attempted] of snapshot.failures ?? []) failure.run(url, attempted)
  db.exec(
    'DELETE FROM failures WHERE EXISTS (SELECT 1 FROM pages WHERE pages.url=failures.url AND pages.checked>=failures.attempted)',
  )
  db.prepare("INSERT OR REPLACE INTO settings VALUES ('seed',?)").run(revision)
  db.exec('COMMIT')
  return db
}

// Only a successful parent listing can remove a subtree. A failed request leaves
// the old parent links intact, so its previously indexed children remain reachable.
export function summarize(db, sources, { prune = false, snapshot = false } = {}) {
  const cutoff = Date.now() - dayMs
  const reachable = new Set()
  const find = db.prepare('SELECT checked, links, version FROM pages WHERE url=?')
  const failures = new Map(
    db
      .prepare('SELECT * FROM failures')
      .all()
      .map(({ url, attempted }) => [url, attempted]),
  )
  const pages = []
  const summary = {}
  for (const root of sources) {
    const state = (summary[root] = { files: 0, directories: 0, pending: 0, failed: 0, overdue: 0 })
    const queue = [root]
    for (const url of queue) {
      const row = find.get(url)
      if (failures.has(url)) state.failed++
      if (!row) {
        if (!failures.has(url)) state.pending++
        reachable.add(url)
        continue
      }
      if (snapshot && !reachable.has(url)) pages.push([url, row.checked, row.links, row.version])
      reachable.add(url)
      state.directories++
      if (row.checked <= cutoff) state.overdue++
      for (const link of JSON.parse(row.links)) {
        if (link.endsWith('/')) queue.push(url + link)
        else state.files++
      }
    }
  }

  if (prune) {
    const remove = db.prepare('DELETE FROM pages WHERE url=?')
    const forget = db.prepare('DELETE FROM failures WHERE url=?')
    db.exec('BEGIN IMMEDIATE')
    for (const { url } of db.prepare('SELECT url FROM pages').all()) if (!reachable.has(url)) remove.run(url)
    for (const url of failures.keys()) if (!reachable.has(url)) forget.run(url)
    db.exec('COMMIT')
  }
  if (snapshot) {
    const arrivals = db.prepare('SELECT url, first_seen FROM arrivals ORDER BY url').all()
      .filter(({ url }) => reachable.has(url.slice(0, url.lastIndexOf('/') + 1)))
      .map(({ url, first_seen }) => [url, first_seen])
    const data = { pages, arrivals, failures: [...failures].filter(([url]) => reachable.has(url)) }
    mkdirSync('data', { recursive: true })
    writeFileSync(seed + '.tmp', gzipSync(JSON.stringify(data), { level: 9 }))
    renameSync(seed + '.tmp', seed)
  }
  return summary
}
