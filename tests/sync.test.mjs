import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'

// Exercise the CLI and SQLite across separate processes using an isolated set of listings.
test('a one-page budget resumes, preserves unavailable directories and indexes new roots', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'cinebox-sync-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  mkdirSync(join(dir, 'data'))
  const root = 'https://one.example/media/'
  const extra = 'https://two.example/'
  const configure = (urls) => writeFileSync(join(dir, 'sources.json'), JSON.stringify(urls))
  const read = (name) => JSON.parse(readFileSync(join(dir, 'dist/v1/' + name + '.json')))
  const run = (listing, force = false, priority = '') => {
    const code = `
      globalThis.fetch=async url=>{
        const files=${JSON.stringify(listing)}[url]
        if(!files)return new Response('unavailable',{status:503})
        return new Response('<h1>Index of /</h1>'+files.map(name=>'<a href="'+name+'"></a>').join(''))
      }
      if(${force})process.argv.push('--refresh')
      await import('${new URL('../scripts/sync.mjs', import.meta.url)}')
      await import('${new URL('../scripts/export.mjs', import.meta.url)}')
    `
    execFileSync(process.execPath, ['--input-type=module', '-e', code], {
      cwd: dir,
      stdio: 'pipe',
      env: {
        ...process.env,
        INDEX_FIRST: priority,
        PAGES_PER_SOURCE: '1',
        SYNC_SECONDS: '30',
      },
    })
  }
  function firstSeen() {
    const db = new DatabaseSync(join(dir, '.cache/catalog.sqlite'), { readOnly: true })
    try {
      return Object.fromEntries(db.prepare('SELECT name,first_seen FROM files JOIN arrivals ON files.id=arrivals.file_id').all()
        .map(({ name, first_seen }) => [name, first_seen]))
    } finally { db.close() }
  }
  configure([root])
  run({ [root]: ['Art/', 'Books/', 'readme', 'sample.mp4'] })
  assert.equal(read('catalog').servers[0].pending, 2)
  assert.equal(read('catalog').servers[0].fileCount, 2)
  const baseline = firstSeen().readme
  assert.ok(baseline > 0)
  configure([root, extra])
  run({ [root + 'Books/']: ['text.pdf', 'novel.epub'], [extra]: ['install.apk'] }, false, 'books')
  assert.deepEqual(
    read('catalog').servers.map((s) => s.fileCount),
    [4, 1],
  )
  assert.deepEqual(read('files-0')['Books/'].links, ['novel.epub', 'text.pdf'])
  assert.deepEqual(read('files-1')[''].links, ['install.apk'])
  assert.equal(read('catalog').servers[0].pending, 1)
  run({ [root + 'Art/']: [] })
  assert.equal(read('catalog').servers[0].pending, 0)
  assert.ok(firstSeen()['text.pdf'] >= baseline)
  run({}, true)
  assert.equal(firstSeen().readme, baseline)
  assert.deepEqual(
    read('catalog').servers.map((s) => s.failed),
    [1, 1],
  )
  assert.equal(read('catalog').servers[0].fileCount, 4)
  configure([root])
  run({ [root]: ['newfile.unknown'] }, true)
  assert.equal(read('catalog').servers.length, 1)
  assert.deepEqual(Object.keys(read('files-0')), [''])
  assert.deepEqual(read('files-0')[''].links, ['newfile.unknown'])
})
