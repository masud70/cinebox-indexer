import { caption, decode, fingerprint, subfolder, video } from './listings.mjs'

const languages = {
  English: 'eng(?:lish)?|en',
  Hindi: 'hin(?:di)?|hi',
  Bengali: 'bengali|bangla|beng?|bn',
  Tamil: 'tamil|tam|ta',
  Telugu: 'telugu|tel|te',
  Malayalam: 'malayalam|mal|ml',
  Kannada: 'kannada|kan|kn',
  Korean: 'korean|kor|ko',
  Chinese: 'chinese|mandarin|chi|zh',
  Japanese: 'japanese|jpn|ja',
  Spanish: 'spanish|spa|es',
  French: 'french|fra|fre|fr',
  German: 'german|ger|deu|de',
  Italian: 'italian|ita|it',
  Arabic: 'arabic|ara|ar',
  Urdu: 'urdu|urd|ur',
  Punjabi: 'punjabi|pan|pa',
  Russian: 'russian|rus|ru',
  Portuguese: 'portuguese|por|pt',
  Turkish: 'turkish|tur|tr',
  Dutch: 'dutch|nld|nl',
  Thai: 'thai|tha|th',
  Indonesian: 'indonesian|ind|id',
  Persian: 'persian|farsi|fa',
}
const patterns = Object.entries(languages).map(([label, pattern]) => [
  label,
  new RegExp(`\\b(?:${pattern})\\b`, 'i'),
])
function detect(text, short = false) {
  const words = text.replaceAll('_', ' ')
  return patterns
    .filter(([, re]) => (words.match(re)?.[0].length || 0) >= (short ? 2 : 3))
    .map(([name]) => name)
}
export const key = (str) => str.toLowerCase().replace(/[^\p{Letter}\p{Number}]/gu, '')
const formatRE =
  /\b(?:2160p?|1080p?|720p?|480p?|4k|hdrip|webrip|web.dl|blu.ray|bluray|brrip|dvdrip|hdtv|hdcam|hdts|x26[45]|h\.?26[45]|hevc|ddn|multi.audio|dual.audio)\b/i
const seasonRE = /\bS(?:eason)?[ .-]*(\d{1,2})(?:[ .-]*E(?:p(?:isode)?)?[ .-]*(\d{1,4}))?\b/i
const episodeRE = /\bE(?:p(?:isode)?)?[ .-]*(\d{1,4})\b/i
const tidy = (str) => str.replace(/[._]+/g, ' ').replace(/\s+/g, ' ').trim()
const trim = (str) =>
  tidy(str)
    .replace(/^[\s\[(\-]+|[\s([\-]+$/g, '')
    .trim()
const basename = (name) => name.replace(/\.[^.]+$/, '')
const withCase = (name) => (/^[^A-Z]+$/.test(name) ? name.replace(/\b[a-z]/g, (c) => c.toUpperCase()) : name)

export function parseFile(url) {
  const parts = decode(new URL(url).pathname).split('/').filter(Boolean)
  const file = tidy(basename(parts.pop() || '').replace(/^\[(?:www\.|[\w.-]+\.com).*?\]\s*/i, ''))
  const parent = tidy(parts.at(-1) || '')
  const tv = parts.findIndex((d) => /^(?:tv[ ._-]*(?:series|shows?)|series|tv$)/i.test(d))
  const season = file.match(seasonRE) || parent.match(seasonRE)
  const episode = file.match(episodeRE)?.[1] || file.match(seasonRE)?.[2]
  const series = !!season || tv >= 0 || !!episode
  let raw = file
  if (series && tv >= 0 && parts[tv + 1]) raw = tidy(parts[tv + 1])
  else if (series && !trim(file.split(seasonRE)[0].split(episodeRE)[0])) {
    raw = trim(parent.split(seasonRE)[0]) || tidy(parts.at(-2) || parent)
  } else if (/^(?:movie|video|main|film|\d{1,3})$/i.test(file) && parent) raw = parent
  // A title may start with a year (1917, 2001 A Space Odyssey).
  const yearMatch = raw.match(/[^0-9]((?:19|20)\d{2})(?!\d|p)/i)
  const year =
    yearMatch && yearMatch.index > 0
      ? Number(yearMatch[1])
      : Number(parts.findLast((x) => /^(?:19|20)\d{2}$/.test(x))) || undefined
  let name = raw.split(seasonRE)[0].split(episodeRE)[0].split(formatRE)[0]
  if (yearMatch && yearMatch.index > 0) name = name.slice(0, yearMatch.index)
  name = trim(name).replace(
    /(?:[ .-]+(?:English|Hindi|Tamil|Telugu|Dual Audio|Multi Audio|Dubbed|Bengali|IMAX|Extended|Director.s Cut))+$/i,
    '',
  )
  if (!name) name = trim(raw) || file
  // Expand initials only when both the rest of the title and the release year agree.
  const prefix = !series && year && name.match(/^([A-Z]{2,5}) (.{8,})$/)
  if (prefix && parent.includes(String(year))) {
    const full = trim(parent.slice(0, parent.indexOf(String(year))))
    const words = full.split(' ')
    const n = prefix[1].length
    if (
      words
        .slice(0, n)
        .map((word) => word[0])
        .join('')
        .toUpperCase() === prefix[1] &&
      key(words.slice(n).join(' ')) === key(prefix[2])
    )
      name = full
  }
  const formatSource = file + ' ' + parent
  const quality = formatSource.match(/\b(2160|1080|720|576|480|360)p?\b/i)?.[1]
  let audio = detect(file.slice(Math.min(name.length, file.length)))
  if (!audio.length) audio = detect(parts.join(' '))
  return {
    name: withCase(name),
    kind: series ? 'series' : 'movie',
    year,
    source: {
      url,
      quality: quality
        ? quality === '2160'
          ? '4K'
          : quality + 'p'
        : /\b4k\b/i.test(formatSource)
          ? '4K'
          : undefined,
      audio,
      season: season ? Number(season[1]) : undefined,
      episode: episode ? Number(episode) : undefined,
    },
  }
}

// A season can contain Subs/<episode name>/3_English.srt. Keep the
// episode from the enclosing directory when the track only names a language.
function collectTracks(pages, dir, links) {
  const tracks = []
  const folders = [{ path: dir, links }]
  for (const folder of folders) {
    for (const link of folder.links) {
      if (caption.test(link)) {
        const name = basename(decode(link))
        const ep = tidy(name).match(seasonRE)
        tracks.push({
          url: folder.path + link,
          name,
          episode: ep?.[2] ? ep : folder.episode,
          parent: folder.stem,
        })
      } else if (link.endsWith('/')) {
        const name = decode(link.slice(0, -1))
        if (folder.path === dir && !subfolder.test(name)) continue
        const nested = pages.get(folder.path + link)
        if (!nested) continue
        const ep = tidy(name).match(seasonRE)
        folders.push({
          path: folder.path + link,
          links: nested,
          episode: ep?.[2] ? ep : folder.episode,
          stem: key(name),
        })
      }
    }
  }
  return tracks
}

function subtitlesFor(file, others, tracks) {
  const filename = basename(decode(file))
  const stem = key(filename)
  const episode = tidy(decode(file)).match(seasonRE)
  const found = []
  for (const { url, name, episode: ep, parent } of tracks) {
    const exact = key(name).startsWith(stem)
    if (episode?.[2] && ep?.[2]) {
      if (+episode[1] !== +ep[1] || +episode[2] !== +ep[2]) continue
    } else if (others.length > 1 && !exact && parent !== stem) continue
    const lang = detect(exact ? name.slice(filename.length) : name, true)[0]
    const title =
      (lang || 'Subtitles') + (/\b(sdh|hi)\b/i.test(tidy(name)) && lang === 'English' ? ' (SDH)' : '')
    const number = found.filter((item) => item.label.startsWith(title)).length + 1
    found.push({ url, label: title + (number > 1 ? ' ' + number : '') })
  }
  return found
}

export function compile(pages, sources, metadata) {
  const byName = new Map()
  const byYear = new Map()
  for (const meta of metadata) {
    const label = meta.kind + key(meta.name)
    byName.set(label, meta)
    byYear.set(label + meta.year, meta)
  }
  const titles = new Map()
  for (const [dir, links] of pages) {
    const server = sources.findIndex((s) => dir.startsWith(s))
    if (server < 0) continue
    // Keep promotional clips out of the movie shelves. Files shows every listed entry.
    const movies = links.filter(
      (link) => video.test(link) && !/\b(sample|trailer)\b|^rarbg\.(?:com|to|org)\./i.test(decode(link)),
    )
    if (!movies.length) continue
    const tracks = collectTracks(pages, dir, links)
    for (const file of movies) {
      const { name, year, kind, source } = parseFile(dir + file)
      if (!name) continue
      const label = kind + key(name)
      const meta = byYear.get(label + year) || (!year || kind === 'series' ? byName.get(label) : undefined)
      const id = fingerprint(label + (kind === 'series' ? '' : (year ?? '')))
      if (!titles.has(id)) titles.set(id, { id, name, year, kind, ...meta, files: [] })
      titles.get(id).files.push({ ...source, server, subs: subtitlesFor(file, movies, tracks) })
    }
  }
  // A release may omit articles or conjunctions. Require a single longer title
  // from the same year before grouping the files, and keep distinct IMDb matches.
  const aliases = new Map()
  for (const title of titles.values()) {
    if (title.kind !== 'movie' || !title.year) continue
    const short = title.name.replace(/\b(?:and|the|an?)\b/gi, ' ')
    if (short === title.name || short.trim().split(/\s+/).length < 4) continue
    const id = fingerprint('movie' + key(short) + title.year)
    if (id !== title.id && titles.has(id)) aliases.set(id, aliases.has(id) ? null : title)
  }
  for (const [id, full] of aliases) {
    const short = titles.get(id)
    if (!full || short.imdb) continue
    full.files.push(...short.files)
    titles.delete(id)
  }
  return { titles: [...titles.values()] }
}

export function preference(file) {
  const format = /\.(mp4|webm|m4v)$/i.test(file.url) ? 20 : 0
  const quality = { '4K': 5, '1080p': 4, '720p': 3, '480p': 2 }[file.quality] || 0
  return (
    format +
    quality +
    (file.subs.length ? 3 : 0) -
    (/x265|hevc|h\.?265/i.test(file.url) ? 9 : 0) -
    (/hdts|hdcam/i.test(file.url) ? 10 : 0)
  )
}
