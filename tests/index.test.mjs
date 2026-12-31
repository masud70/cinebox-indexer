import { test } from 'node:test'
import { treeFor } from '../scripts/files.mjs'
import assert from 'node:assert/strict'
import { parseListing, sourceRoot } from '../scripts/listings.mjs'
import { compile, parseFile, preference } from '../scripts/catalog.mjs'

const root = 'https://example.org/files/'
test('autoindex links are restricted to children of the configured folder', () => {
  const listing = `<a href="../">up</a><a href="?C=N;O=D">Sort</a><a href="/files/Title%20One/">One</a>
    <a href="A&amp;B/">Two</a><a href="clip.MP4">video</a><a href="sample.mkv"></a>
    <a href="Subs/">subs</a><a href="foo.vtt">caption</a><a href="https://elsewhere.example/"></a>
    <a href="%2e%2e/"></a><a href="%2fother/"></a><a href="games/"></a><a href="malware.exe"></a>`
  assert.deepEqual(parseListing(listing, root), [
    'A&B/',
    'Subs/',
    'Title%20One/',
    'clip.MP4',
    'foo.vtt',
    'games/',
    'malware.exe',
    'sample.mkv',
  ])
  assert.equal(sourceRoot('https://example.org/files'), root)
  assert.throws(() => sourceRoot('https://name:pass@example.org/'))
  assert.throws(() => parseListing('<h1>Request rejected</h1>', root))
})
test('new hosts, qualities, duplicate releases, TV episodes and nested captions', () => {
  const other = 'https://video.example/'
  const pages = new Map([
    [root, ['Unvisited/', 'Rain.2023.1080p.English.mp4', 'Rain.2023.1080p.English.srt']],
    [other, ['Rain.2023.Hindi.720p.mkv', 'Subs/']],
    [other + 'Subs/', ['2_English.srt', 'Bangla.vtt']],
    [other + 'TV%20Series/News/', ['News.S01E01.mp4', 'News.S01E02.mp4', 'News.S01E02.English.srt']],
  ])
  const { titles } = compile(pages, [root, other], [])
  assert.equal(titles.length, 2)
  assert.equal(treeFor(root, pages, new Set(), new Map()).stats.pending, 1)
  const [movie, series] = titles
  assert.equal(movie.name, 'Rain')
  assert.equal(movie.files.length, 2)
  assert.equal(movie.files[0].quality, '1080p')
  assert.deepEqual(movie.files[1].audio, ['Hindi'])
  assert.deepEqual(
    movie.files[1].subs.map((s) => s.label),
    ['English', 'Bengali'],
  )
  assert.ok(preference(movie.files[0]) > preference(movie.files[1]))
  assert.equal(series.kind, 'series')
  assert.equal(series.files[0].subs.length, 0)
  assert.equal(series.files[1].subs.length, 1)
  assert.equal(series.files[1].episode, 2)
  assert.equal(parseFile(root + 'Test%20(2020)%202160p.mkv').source.quality, '4K')
})

test('numeric titles keep their leading year', () => {
  const t = parseFile(root + '1917.2019.1080p.mp4')
  assert.equal(t.name, '1917')
  assert.equal(t.year, 2019)
})

test('every listed file is available independently of movie metadata', () => {
  const links = parseListing(
    `<a href=".hidden"></a><a href="installer.apk"></a><a href="Empty/"></a>
    <a href="Sound%20Track/"></a><a href="Pending/"></a><a href="no-extension"></a>
    <a href="data.tar.gz"></a><a href="Poster.jpg"></a><a href="Disk.iso"></a>
    <a href="Sample.mp4"></a><a href="show.mp4"></a><a href="show.srt"></a>
    <a href="odd%23name%3F.pdf"></a><a href="index.html"></a><a href="show.mp4"></a>`,
    root,
  )
  const pages = new Map([
    [root, links],
    [root + 'Empty/', []],
    [root + 'Sound%20Track/', ['track.flac', 'song.mp3', 'cover.png']],
  ])
  const { titles } = compile(pages, [root], [])
  assert.equal(titles.length, 1)
  const { tree, stats } = treeFor(
    root,
    pages,
    new Set([root + 'Empty/']),
    new Map([[root + 'show.mp4', titles[0].id]]),
  )
  assert.deepEqual(stats, { fileCount: 14, folders: 3, pending: 1, unavailable: 0, legacy: 1 })
  assert.deepEqual(tree[''].links, links)
  assert.equal(tree[''].titles['show.mp4'], titles[0].id)
  assert.equal(tree['Empty/'].legacy, true)
  assert.ok(!tree['Pending/'])
  assert.deepEqual(tree['Sound%20Track/'].links, ['track.flac', 'song.mp3', 'cover.png'])
})

test('abbreviated releases and missing posters preserve every source and its folder link', () => {
  const collection = root + 'Forest%20Road%20and%20the%20Lost%20Island%20(2020)/'
  const pages = new Map([
    [
      root,
      [collection.slice(root.length), 'Forest.Road.Lost.Island.2020.mkv', 'Forest.Road.Lost.Island.2018.3gp'],
    ],
    [collection, ['FR.and.the.Lost.Island.2020.vob', 'Forest.Road.and.the.Lost.Island.2020.m2ts']],
  ])
  const { titles } = compile(pages, [root], [])
  assert.equal(titles.length, 2)
  const feature = titles.find((t) => t.year === 2020)
  assert.equal(feature.name, 'Forest Road and the Lost Island')
  assert.equal(feature.files.length, 3)
  const ids = new Map(titles.flatMap((t) => t.files.map((f) => [f.url, t.id])))
  const { tree } = treeFor(root, pages, new Set(), ids)
  for (const [url, files] of pages) {
    for (const f of files.filter((l) => !l.endsWith('/'))) {
      const id = tree[url.slice(root.length)].titles[f]
      assert.ok(titles.find((t) => t.id === id).files.some((v) => v.url === url + f))
    }
  }
})

test('subtitles in individual episode folders stay with the corresponding episode', () => {
  const base = root + 'TV%20Series/Rain/'
  const pages = new Map([
    [base, ['Rain.S01E01.mp4', 'Rain.S01E02.mp4', 'Subs/']],
    [base + 'Subs/', ['Rain.S01E01/', 'Rain.S01E02/', 'Rain.S02E01/']],
    [base + 'Subs/Rain.S01E01/', ['3_English.srt']],
    [base + 'Subs/Rain.S01E02/', ['Tracks/']],
    [base + 'Subs/Rain.S01E02/Tracks/', ['Hindi.vtt']],
    [base + 'Subs/Rain.S02E01/', ['Spanish.srt']],
  ])
  const { titles } = compile(pages, [root], [])
  const [first, second] = titles[0].files
  assert.deepEqual(first.subs, [{ label: 'English', url: base + 'Subs/Rain.S01E01/3_English.srt' }])
  assert.deepEqual(second.subs, [{ label: 'Hindi', url: base + 'Subs/Rain.S01E02/Tracks/Hindi.vtt' }])
})
