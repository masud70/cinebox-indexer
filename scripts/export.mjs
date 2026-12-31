import { buildSQLite } from './sqlite.mjs'
import { DatabaseSync } from 'node:sqlite'
import { mkdirSync, readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs'
import { treeFor } from './files.mjs'
import { compile, preference } from './catalog.mjs'
import { loadSources } from './listings.mjs'
import { digest, revision } from './format.mjs'

const read = (path, fallback) => (existsSync(path) ? JSON.parse(readFileSync(path)) : fallback)
const sources = loadSources()
const db = new DatabaseSync('.cache/listings.db', { readOnly: true, timeout: 5000 })
db.exec('BEGIN')
const failures = new Set(
  db
    .prepare('SELECT url FROM failures')
    .all()
    .map((row) => row.url),
)
const find = db.prepare('SELECT checked,links,version FROM pages WHERE url=?')
const active = new Map()
const legacy = new Set()
const servers = sources.map((url) => ({
  url,
  indexed: !!find.get(url),
  failed: Number(failures.has(url)),
  count: 0,
  folders: 0,
}))
function visit(url) {
  if (active.has(url)) return
  const row = find.get(url)
  if (!row) return
  const links = JSON.parse(row.links)
  active.set(url, links)
  if (row.version < 2) legacy.add(url)
  for (const link of links) if (link.endsWith('/')) visit(url + link)
}
for (const root of sources) visit(root)
const arrivals = new Map(
  db.prepare('SELECT url, first_seen FROM arrivals').all().map(({ url, first_seen }) => [url, first_seen]),
)
db.exec('COMMIT')
db.close()

const metadata = [...read('data/titles.json', []), ...read('.cache/metadata.json', [])]
const { titles } = compile(active, sources, metadata)
if (process.argv.includes('--snapshot')) {
  const matches = new Set(titles.map((t) => t.imdb))
  const rows = new Map(metadata.filter((m) => matches.has(m.imdb)).map((m) => [m.imdb, m]))
  writeFileSync('data/titles.json', JSON.stringify([...rows.values()], null, 2) + '\n')
}
const out = 'dist/v1'
rmSync(out, { recursive: true, force: true })
mkdirSync(out, { recursive: true })
const parts = {}
function write(name, value) {
  const file = name + '.json'
  const data = Buffer.from(JSON.stringify(value))
  writeFileSync(out + '/' + file, data)
  parts[file] = { bytes: data.length, sha256: digest(data) }
}
const shards = {}
const summaries = []
const videoIds = new Map()
for (const title of titles) {
  const { files, ...t } = title
  files.sort(
    (a, b) =>
      (a.season || 0) - (b.season || 0) ||
      (a.episode || 0) - (b.episode || 0) ||
      preference(b) - preference(a) ||
      a.server - b.server ||
      a.url.localeCompare(b.url),
  )
  for (const file of files) {
    servers[file.server].count++
    videoIds.set(file.url, t.id)
  }
  const variants = [...new Set(files.map((f) => JSON.stringify([f.server, f.audio, !!f.subs.length])))].map(
    (v) => JSON.parse(v),
  )
  const shard = t.id.slice(0, 2)
  ;(shards[shard] ??= {})[t.id] = files
  summaries.push({
    ...t,
    variants,
    quality: files[0].quality,
    cc: files.some((f) => f.subs.length),
    servers: [...new Set(files.map((f) => f.server))],
    audio: [...new Set(files.flatMap((f) => f.audio))],
  })
}
for (const [key, versions] of Object.entries(shards)) write('versions-' + key, versions)
for (const [i, server] of servers.entries()) {
  const { tree, stats } = treeFor(server.url, active, legacy, videoIds, failures)
  server.failed += stats.unavailable
  Object.assign(server, stats)
  write('files-' + i, tree)
}
write('catalog', { titles: summaries, servers })
const sqlite = buildSQLite(servers, titles, active, failures, arrivals)
writeFileSync(out + '/catalog.sqlite.gz', sqlite)
parts['catalog.sqlite.gz'] = { bytes: sqlite.length, sha256: digest(sqlite) }
const total = (key) => servers.reduce((sum, server) => sum + server[key], 0)
const counts = {
  titles: summaries.length,
  videos: total('count'),
  files: total('fileCount'),
  directories: active.size,
  pending: total('pending'),
  unavailable: total('failed'),
}
const manifest = {
  schemaVersion: 1,
  revision: revision(parts),
  generatedAt: new Date().toISOString(),
  counts,
  parts,
}
// Write the inventory last. Only a fully validated export can be published.
writeFileSync(out + '/manifest.json', JSON.stringify(manifest, null, 2) + '\n')
console.log(counts)
