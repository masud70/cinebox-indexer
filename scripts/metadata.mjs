import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import { request } from './listings.mjs'

const info = new Map()
const target = '.cache/metadata.json'
mkdirSync('.cache', { recursive: true })
if (existsSync(target)) for (const row of JSON.parse(readFileSync(target))) info.set(row.imdb, row)
let failures = 0
async function load(path) {
  try {
    const { metas } = JSON.parse(
      await request(
        `https://cinemeta-catalogs.strem.io/${path.split('/')[1]}/catalog/${path}.json`,
        5_000_000,
      ),
    )
    for (const m of metas) {
      if (!/^tt\d+$/.test(m.id) || !m.name || !m.year) continue
      info.set(m.id, {
        imdb: m.id,
        name: m.name,
        year: parseInt(m.year),
        kind: m.type,
        genres: m.genre?.slice(0, 4),
        rating: parseFloat(m.imdbRating) || undefined,
        minutes: parseInt(m.runtime) || undefined,
        director: m.director?.[0],
        cast: m.cast?.slice(0, 3),
      })
    }
  } catch (error) {
    failures++
    if (failures <= 3) console.warn(path, error.cause?.message ?? error.message)
  }
  await sleep(380)
}
const year = new Date().getUTCFullYear()
for (const kind of ['movie', 'series']) {
  for (const path of [
    'top',
    'imdbRating',
    ...Array.from({ length: 5 }, (_, i) => `year/genre=${year - i}`),
  ]) {
    await load(`${kind}/${path}`)
    if (failures >= 5) break
  }
  if (failures >= 5) break
}
// Expand coverage over successive builds without requesting a separate page per movie.
const cursorPath = '.cache/cursor.json'
const cursor = existsSync(cursorPath) ? JSON.parse(readFileSync(cursorPath)) : 0
const pages = process.argv.includes('--expand') ? 80 : 6
for (let i = 0; i < pages && failures < 5; i++) {
  const j = (cursor + i) % 225
  const kind = j % 5 === 4 ? 'series' : 'movie'
  const skip = (kind === 'movie' ? j - Math.floor(j / 5) : Math.floor(j / 5)) + 1
  await load(`${kind}/top/skip=${skip * 50}`)
}
if (failures < 5) writeFileSync(cursorPath, JSON.stringify((cursor + pages) % 225))
if (process.argv.includes('--initial')) {
  for (const kind of ['movie', 'series']) {
    for (let i = 1; i <= 12 && failures < 6; i++) await load(`${kind}/top/skip=${i * 100}`)
    for (let i = year - 5; i >= 1990 && failures < 6; i--) await load(`${kind}/year/genre=${i}`)
  }
}
writeFileSync(target, JSON.stringify([...info.values()]))
console.log(`Cached ${info.size} title matches. ${failures} lists unavailable.`)
