import { DatabaseSync } from 'node:sqlite'
import { tmpdir } from 'node:os'
import { gunzipSync } from 'node:zlib'
// Validate one complete release before allowing it to replace a usable catalog.
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, lstatSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { digest, revision } from './format.mjs'
import { sourceRoot } from './listings.mjs'

export function verify(dir = 'dist/v1') {
  const inventory = readdirSync(dir, { withFileTypes: true })
  assert(
    lstatSync(dir).isDirectory() && inventory.every((entry) => entry.isFile()),
    'Unexpected directory or link',
  )
  const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json')))
  const { parts, counts } = manifest
  assert.equal(manifest.schemaVersion, 1)
  assert.equal(manifest.revision, revision(parts), 'Inconsistent revision')
  assert.deepEqual(
    inventory.map((entry) => entry.name).sort(),
    ['manifest.json', ...Object.keys(parts)].sort(),
  )
  const unread = new Set(Object.keys(parts))
  function load(name) {
    assert(unread.delete(name), 'Missing or repeated part ' + name)
    const data = readFileSync(join(dir, name))
    assert(data.length < 95_000_000, name + ' needs to be split before publication')
    assert.deepEqual(parts[name], { bytes: data.length, sha256: digest(data) }, 'Damaged part ' + name)
    return name === 'catalog.sqlite.gz' ? data : JSON.parse(data)
  }

  const archive = load('catalog.sqlite.gz')
  const temp = mkdtempSync(join(tmpdir(), 'cinebox-verify-'))
  try {
    const file = join(temp, 'check.db')
    writeFileSync(file, gunzipSync(archive, { maxOutputLength: 512 * 1024 * 1024 }))
    const db = new DatabaseSync(file, { readOnly: true })
    try {
      const first = (sql) => Object.values(db.prepare(sql).get())[0]
      assert.equal(first('pragma user_version'), 1)
      assert.equal(first('pragma quick_check'), 'ok')
      assert.equal(db.prepare('pragma foreign_key_check').get(), undefined)
      assert.equal(first('select count(*) from files'), counts.files)
      assert.equal(first('select count(*) from titles'), counts.titles)
      assert.equal(first('select count(*) from files where title_id is not null'), counts.videos)
      assert.equal(
        first("select count(*) from folders where status in ('indexed','stale')"),
        counts.directories,
      )
    } finally {
      db.close()
    }
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }

  const { titles, servers } = load('catalog.json')
  assert(servers.length > 0, 'No sources configured')
  const titleIds = new Set(titles.map((t) => t.id))
  assert.equal(titleIds.size, titles.length)
  const videos = new Map()
  let directories = 0,
    total = 0
  for (const [i, server] of servers.entries()) {
    assert.equal(sourceRoot(server.url), server.url)
    const tree = load('files-' + i + '.json')
    const queue = Object.hasOwn(tree, '') ? [''] : []
    let files = 0,
      mapped = 0,
      folders = 0
    for (const path of queue) {
      const row = tree[path]
      for (const name of row.links) {
        assert(name && !/[?#]/.test(name) && !name.slice(0, -1).includes('/'))
        const key = path + name
        if (name.endsWith('/')) {
          folders++
          if (Object.hasOwn(tree, key)) queue.push(key)
          continue
        }
        files++
        const id = row.titles && Object.hasOwn(row.titles, name) && row.titles[name]
        if (id) {
          assert(titleIds.has(id), 'Broken title reference')
          videos.set(server.url + key, id)
          mapped++
        }
      }
    }
    assert.equal(Object.keys(tree).length, queue.length, 'Unreachable directory')
    assert.equal(server.fileCount, files)
    assert.equal(server.count, mapped)
    assert.equal(server.folders, folders)
    directories += queue.length
    total += files
  }
  assert(total > 0, 'Empty export. Keep the previous catalog.')
  const videoCount = videos.size
  for (const file of [...unread]) {
    assert(/^versions-[0-9a-f]{2}\.json$/.test(file), 'Unexpected part ' + file)
    for (const [id, list] of Object.entries(load(file))) {
      assert(/^[a-f0-9]{16}$/.test(id) && file === 'versions-' + id.slice(0, 2) + '.json')
      assert(titleIds.delete(id) && list.length, 'Title must have exactly one nonempty release list')
      for (const version of list) {
        const root = servers[version.server].url
        assert(version.url.startsWith(root) && videos.get(version.url) === id)
        videos.delete(version.url)
        for (const track of version.subs) assert(track.url.startsWith(root))
      }
    }
  }
  assert.equal(videos.size, 0, 'Unmatched video link')
  assert.equal(titleIds.size, 0, 'Missing title details')
  const sum = (key) => servers.reduce((n, s) => n + s[key], 0)
  assert.deepEqual(counts, {
    titles: titles.length,
    videos: videoCount,
    files: total,
    directories,
    pending: sum('pending'),
    unavailable: sum('failed'),
  })
  return manifest
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { revision, counts } = verify(process.argv[2])
  console.log('Verified', revision, counts)
}
