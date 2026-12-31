import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { gzipSync, gunzipSync } from 'node:zlib'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'
import { openCatalog } from '../examples/catalog.mjs'
import { verify } from '../scripts/verify.mjs'

function example(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'cinebox-export-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const server = 'https://example.test/library/'
  const pages = [
    [server, ['TV%20Series/', 'notes.pdf', 'Private/']],
    [server + 'TV%20Series/', ['Rain.S01E01.mp4', 'Rain.S01E01.en.srt']],
  ].map(([url, links]) => [url, Date.now(), JSON.stringify(links), 2])
  mkdirSync(join(cwd, 'data'))
  writeFileSync(join(cwd, 'sources.json'), JSON.stringify([server]))
  writeFileSync(
    join(cwd, 'data/listings.json.gz'),
    gzipSync(JSON.stringify({ pages, failures: [[server + 'Private/', Date.now()]] })),
  )
  const run = (name, ...args) =>
    execFileSync(
      process.execPath,
      [fileURLToPath(new URL('../scripts/' + name + '.mjs', import.meta.url)), ...args],
      { cwd, stdio: 'pipe', encoding: 'utf8' },
    )
  run('sync', '--offline')
  run('export')
  const dir = join(cwd, 'dist/v1')
  const get = (path) => readFileSync(join(dir, path))
  const load = async (url) => new Response(get(url.pathname.slice(4)))
  return { cwd, dir, server, get, run, load }
}

test('SQLite and HTTP readers find the same files, releases, captions and unavailable directories', async (t) => {
  const { cwd, dir, server, load, get, run } = example(t)
  const manifest = verify(dir)
  assert.deepEqual(manifest.counts, {
    files: 3,
    directories: 2,
    videos: 1,
    titles: 1,
    pending: 0,
    unavailable: 1,
  })
  const client = await openCatalog('https://catalog.example/v1', load)
  const {
    titles: [title],
  } = await client.catalog()
  const [video] = await client.versions(title.id)
  const folders = await client.files(0)
  assert.equal(
    server + 'TV%20Series/' + folders['TV%20Series/'].links.find((n) => n.endsWith('.mp4')),
    video.url,
  )
  const dbPath = join(cwd, 'client.db')
  writeFileSync(dbPath, gunzipSync(new Uint8Array(await client.sqlite())))
  const db = new DatabaseSync(dbPath, { readOnly: true })
  try {
    const row = db.prepare('SELECT * FROM file_urls WHERE title_id=?').get(title.id)
    assert.equal(row.url, video.url)
    assert.equal(row.episode, 1)
    const sub = db
      .prepare('SELECT f.url FROM subtitles s JOIN file_urls f ON s.file_id=f.id WHERE s.video_id=?')
      .get(row.id)
    assert.equal(sub.url, video.subs[0].url)
    assert.equal(db.prepare("SELECT status FROM folders WHERE name='Private'").get().status, 'unavailable')
    assert.equal(
      db.prepare("SELECT url FROM file_urls WHERE name='notes.pdf'").get().url,
      server + 'notes.pdf',
    )
    assert.equal(
      db.prepare("SELECT name FROM sqlite_master WHERE name IN ('pages','settings','failures')").get(),
      undefined,
    )
  } finally {
    db.close()
  }
  run('export')
  assert.equal(verify(dir).revision, manifest.revision)
  assert.equal(get('catalog.sqlite.gz').length, manifest.parts['catalog.sqlite.gz'].bytes)
})

test('clients and publication checks reject stale or damaged data and unexpected files', async (t) => {
  const { dir, load } = example(t)
  const client = await openCatalog('https://example.org/v1/', load)
  writeFileSync(join(dir, 'secret.key'), 'test')
  assert.throws(() => verify(dir))
  rmSync(join(dir, 'secret.key'))
  writeFileSync(join(dir, 'catalog.sqlite.gz'), 'incomplete download')
  await assert.rejects(client.sqlite(), /Inconsistent/)
  assert.throws(() => verify(dir), /Damaged part/)
})
