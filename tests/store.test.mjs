import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'

const store = fileURLToPath(new URL('../scripts/index-store.sh', import.meta.url))
const sync = new URL('../scripts/sync.mjs', import.meta.url)
const exportSite = new URL('../scripts/export.mjs', import.meta.url)
const root = 'https://example.org/files/'

function fixture(t) {
  const directory = mkdtempSync(join(tmpdir(), 'cinebox-branch-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const remote = join(directory, 'origin.git')
  execFileSync('git', ['init', '-q', '--bare', remote])
  return function runner(name) {
    const cwd = join(directory, name)
    mkdirSync(join(cwd, 'data'), { recursive: true })
    writeFileSync(join(cwd, 'sources.json'), JSON.stringify([root]))
    const execute = (bin, args, options = {}) =>
      execFileSync(bin, args, {
        cwd,
        stdio: 'pipe',
        encoding: 'utf8',
        env: {
          ...process.env,
          RUNNER_TEMP: cwd,
          INDEX_FIRST: '',
          SYNC_SECONDS: '60',
          PAGES_PER_SOURCE: '',
          GITHUB_OUTPUT: join(cwd, 'outputs'),
          GITHUB_STEP_SUMMARY: join(cwd, 'summary'),
          ...options,
        },
      })
    execute('git', ['init', '-q', '-b', 'main'])
    execute('git', ['remote', 'add', 'origin', remote])
    const read = (file, encoding = 'utf8') => readFileSync(join(cwd, file), encoding)
    const json = (name) => JSON.parse(read('dist/v1/' + name + '.json'))
    const write = (file, data) => writeFileSync(join(cwd, file), data)
    const state = (op) => execute('bash', [store, op])
    function run(listings, flags = [], options = {}) {
      write('outputs', '')
      // Move the clock forward per request to simulate a runner deadline without network or sleeps.
      const code = `
        const requests=[]
        const listings=${JSON.stringify(listings)}
        let milliseconds=Number(process.env.TEST_NOW) || Date.UTC(2027, 0, 1, 0, 17)
        Date.now=()=>milliseconds
        globalThis.fetch=async url=>{
          requests.push(url)
          milliseconds+=1100
          const links=listings[url]
          if(typeof links==='string')return new Response(links)
          if(!Array.isArray(links))return new Response('unavailable',{status:links || 503})
          return new Response('<h1>Index of</h1>'+links.map(name=>'<a href="'+name+'"></a>').join(''))
        }
        process.argv.push('--report', ...${JSON.stringify(flags)})
        await import('${sync}')
        await import('${exportSite}')
        console.log('REQUESTS '+JSON.stringify(requests))
      `
      const log = execute(process.execPath, ['--input-type=module', '-e', code], options)
      return JSON.parse(log.split('REQUESTS ')[1])
    }
    const database = () => new DatabaseSync(join(cwd, '.cache/listings.db'))
    return { run, state, read, json, write, database }
  }
}

test('a checkpoint survives new runners and catalogs can build while the full scan continues', (t) => {
  const runner = fixture(t)
  const first = runner('first')
  first.state('restore')
  assert.deepEqual(first.run({}, ['--offline']), [])
  assert.equal(first.json('catalog').servers[0].pending, 1)
  assert.equal(first.json('catalog').servers[0].failed, 0)
  const initial = { [root]: ['TV/', 'old.pdf', 'blocked/'] }
  assert.deepEqual(first.run(initial, [], { SYNC_SECONDS: '1' }), [root])
  assert.equal(first.read('outputs'), 'resume=true\n')
  assert.equal(first.json('catalog').servers[0].pending, 2)
  first.write('.cache/metadata.json', '[]')
  first.write('.cache/cursor.json', '13')
  first.write('.cache/private.txt', 'must stay local')
  first.state('save')
  const index = runner('index')
  index.state('restore')
  assert.equal(index.read('.cache/cursor.json'), '13')
  assert.throws(() => index.read('.cache/private.txt'))
  const tv = root + 'TV/'
  const season = tv + 'Series/'
  const requests = index.run(
    {
      [tv]: ['Series/'],
      [season]: ['Series.S01E01.mp4', 'Series.S01E01.srt', 'Subs/'],
      [season + 'Subs/']: ['English.srt'],
      [root + 'blocked/']: 403,
    },
    ['--full'],
    { PAGES_PER_SOURCE: '1' },
  )
  assert.deepEqual(requests, [tv, root + 'blocked/', season, season + 'Subs/'])
  assert.equal(index.read('outputs'), 'resume=false\n')
  assert.equal(index.json('catalog').servers[0].pending, 0)
  assert.equal(index.json('catalog').servers[0].unavailable, 1)
  assert.deepEqual(index.json('files-0')[''].unavailable, ['blocked/'])

  const during = runner('during')
  during.state('restore')
  assert.deepEqual(during.run({}, ['--offline']), [])
  assert.equal(during.json('catalog').servers[0].pending, 2)
  index.state('save')
  const deployed = runner('deployed')
  deployed.state('restore')
  assert.deepEqual(deployed.run({}, ['--offline', '--snapshot']), [])
  assert.equal(deployed.json('catalog').titles.length, 1)
  assert.deepEqual(deployed.json('files-0'), index.json('files-0'))
  const fresh = runner('from-snapshot')
  fresh.write('data/listings.json.gz', deployed.read('data/listings.json.gz', null))
  assert.deepEqual(fresh.run({}, ['--offline']), [])
  assert.deepEqual(fresh.json('files-0'), index.json('files-0'))
  assert.deepEqual(deployed.run({}), [])
  // An old writer cannot roll back a newer checkpoint.
  during.write('.cache/cursor.json', '14')
  assert.throws(() => during.state('save'))
})

test('a changed bundled snapshot fills gaps while preserving newer online listings', (t) => {
  const local = fixture(t)('updated-seed')
  const child = root + 'Library/'
  const oldRoot = [root, 1, JSON.stringify(['old.txt']), 2]
  // The old snapshot format stored the array directly.
  local.write('data/listings.json.gz', gzipSync(JSON.stringify([oldRoot])))
  assert.deepEqual(local.run({}, ['--offline']), [])
  assert.deepEqual(local.json('files-0')[''].links, ['old.txt'])
  local.run({ [root]: ['Library/', 'New.txt'] }, [], { PAGES_PER_SOURCE: '1' })
  assert.equal(local.json('catalog').servers[0].pending, 1)
  const snapshot = {
    pages: [oldRoot, [child, 2, JSON.stringify(['book.epub']), 2]],
    failures: [[root, 2]],
  }
  local.write('data/listings.json.gz', gzipSync(JSON.stringify(snapshot)))
  assert.deepEqual(local.run({}, ['--offline']), [])
  const tree = local.json('files-0')
  assert.deepEqual(tree[''].links, ['Library/', 'New.txt'])
  assert.deepEqual(tree['Library/'].links, ['book.epub'])
  const server = local.json('catalog').servers[0]
  assert.equal(server.pending, 0)
  assert.equal(server.failed, 0)
})

test('incremental scans discover new subtrees, retain a failed listing, then prune deleted branches', (t) => {
  const local = fixture(t)('incremental')
  const child = root + 'Library/'
  local.run({ [root]: ['Library/'], [child]: ['First.mp4'] })
  const db = local.database()
  db.exec('UPDATE pages SET checked=1')
  db.close()
  assert.deepEqual(local.run({ [root]: ['Library/', 'New/'], [child]: 503, [root + 'New/']: ['book.pdf'] }), [
    root,
    root + 'New/',
    child,
  ])
  assert.ok(local.json('files-0')['Library/'].stale)
  assert.equal(local.json('catalog').servers[0].fileCount, 2)
  assert.equal(local.json('catalog').titles[0].name, 'First')
  assert.deepEqual(local.run({}), [])
  const next = local.database()
  next.exec('UPDATE pages SET checked=1')
  next.close()
  const requests = local.run({ [root]: ['New/'], [root + 'New/']: ['new.pdf'] })
  assert.deepEqual(requests, [root, root + 'New/'])
  assert.deepEqual(local.json('files-0')['New/'].links, ['new.pdf'])
  assert.equal(local.json('catalog').titles.length, 0)
  assert.equal(local.json('catalog').servers[0].failed, 0)
  const final = local.database()
  assert.equal(final.prepare('SELECT url FROM pages WHERE url=?').get(child), undefined)
  final.close()
})

test('a full scan goes past the former page cap and follows children linked by its last folder', (t) => {
  const local = fixture(t)('large')
  const folders = Array.from({ length: 700 }, (_, i) => String(i).padStart(3, '0') + '/')
  const listing = Object.fromEntries(folders.map((f) => [root + f, ['manual.pdf']]))
  listing[root] = folders
  listing[root + '699/'] = ['manual.pdf', 'Episodes/']
  listing[root + '699/Episodes/'] = ['Show.S01E01.mkv']
  const urls = local.run(listing, ['--full'], { SYNC_SECONDS: '', PAGES_PER_SOURCE: '1' })
  assert.equal(new Set(urls).size, 702)
  assert.equal(local.json('catalog').servers[0].pending, 0)
  assert.equal(local.json('catalog').servers[0].fileCount, 701)
  assert.equal(local.read('outputs'), 'resume=false\n')
  assert.deepEqual(local.run({}), [])
})

test('a rate limit pauses that source without a dispatch loop, and a full retry recovers', (t) => {
  const local = fixture(t)('throttled')
  const source = { [root]: ['A/', 'B/', 'C/'], [root + 'A/']: 429, [root + 'B/']: [], [root + 'C/']: [] }
  assert.deepEqual(local.run(source), [root, root + 'A/', root + 'B/'])
  assert.equal(local.json('catalog').servers[0].pending, 1)
  assert.equal(local.json('catalog').servers[0].failed, 1)
  assert.equal(local.read('outputs'), 'resume=false\n')
  source[root + 'A/'] = ['movie.mp4']
  assert.deepEqual(local.run(source, ['--full']), [root + 'A/', root + 'C/'])
  assert.equal(local.json('catalog').servers[0].pending, 0)
  assert.equal(local.json('catalog').servers[0].failed, 0)
})

test('HTML pages without listings do not interrupt a healthy server', (t) => {
  const local = fixture(t)('exercise-folders')
  const lessons = Array.from({ length: 10 }, (_, i) => 'Exercise-' + i + '/')
  const listing = Object.fromEntries(lessons.map((link) => [root + link, '<h1>Example page</h1>']))
  listing[root] = [...lessons, 'Videos/']
  listing[root + 'Videos/'] = ['Tutorial.mp4']
  const requests = local.run(listing, ['--full'])
  assert.ok(requests.includes(root + 'Videos/'))
  const server = local.json('catalog').servers[0]
  assert.equal(server.failed, 10)
  assert.equal(server.pending, 0)
  assert.equal(server.fileCount, 1)
})

test('a two-hour scan recovers a failed deep listing and reports old cached folders until success', (t) => {
  const local = fixture(t)('daily')
  const branch = root + 'a/'
  const parent = branch + 'b/'
  const leaf = parent + 'c/'
  const tree = { [root]: ['a/'], [branch]: ['b/'], [parent]: ['c/'], [leaf]: ['old.pdf'] }
  const at = (hour) => ({ TEST_NOW: String(Date.UTC(2027, 0, 1, hour, 17)) })
  assert.deepEqual(local.run(tree, [], at(0)), [root, branch, parent, leaf])
  assert.deepEqual(local.run({}, [], at(1)), [])
  assert.deepEqual(local.run({ ...tree, [leaf]: 503 }, [], at(24)), [root, branch, parent, leaf])
  assert.match(local.read('summary'), /example\.org \| 4 \| 1 \| 0 \| 1 \| 1/)
  assert.equal(local.json('catalog').servers[0].fileCount, 1)
  assert.deepEqual(local.run(tree, [], at(25)), [])
  assert.deepEqual(local.run({ ...tree, [leaf]: ['old.pdf', 'new.pdf'] }, [], at(26)), [root, branch, parent, leaf])
  assert.match(local.read('summary'), /example\.org \| 4 \| 2 \| 0 \| 0 \| 0/)
  assert.equal(local.json('catalog').servers[0].fileCount, 2)
})
