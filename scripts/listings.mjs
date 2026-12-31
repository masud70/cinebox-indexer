import { readFileSync } from 'node:fs'
import { Parser } from 'htmlparser2'
import { createHash } from 'node:crypto'

export const video = /\.(?:mp4|m4v|webm|mkv|mov|avi|mpg|mpeg|wmv|ts|m2ts|flv|ogv|3gp|vob)$/i
export const caption = /\.(?:srt|vtt)$/i
export const subfolder = /^(?:subs?|subtitles?|captions?)([._ -].*)?$/i
export const fingerprint = (value) => createHash('sha256').update(value).digest('hex').slice(0, 16)
export function decode(path) {
  try {
    return decodeURIComponent(path)
  } catch {
    return path
  }
}
export function sourceRoot(value) {
  const url = new URL(value)
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
    throw new Error('Use a public HTTPS folder URL without credentials or parameters')
  }
  if (!url.pathname.endsWith('/')) url.pathname += '/'
  return url.href
}

// Keep the original encoded path. Some servers use non-UTF8 filenames.
export function parseListing(html, base) {
  const links = new Set()
  const parent = new URL(base)
  const parser = new Parser({
    onopentag(tag, attrs) {
      if (tag !== 'a' || !attrs.href || /[?#]/.test(attrs.href)) return
      let url
      try {
        url = new URL(attrs.href, parent)
      } catch {
        return
      }
      if (url.origin !== parent.origin || url.username || url.password || !url.href.startsWith(base)) return
      const child = url.href.slice(base.length)
      const label = decode(child.replace(/\/$/, ''))
      if (!label || /[/\\\x00-\x1f]/.test(label)) return
      // Include dotfiles when the directory actually links them. Never synthesize paths.
      if (label === '.' || label === '..') return
      links.add(child)
    },
  })
  parser.end(html)
  if (!links.size && !/index of/i.test(html)) throw new Error('No directory listing')
  return [...links].sort()
}

export async function request(url, limit, timeout = 15000) {
  const response = await fetch(url, {
    redirect: 'error',
    signal: AbortSignal.timeout(timeout),
    headers: { 'User-Agent': 'CineBox/2.0 (public directory index)' },
  })
  if (!response.ok || Number(response.headers.get('content-length')) > limit) {
    await response.body?.cancel()
    throw Object.assign(new Error(`HTTP ${response.status} or oversized response`), {
      status: response.status,
    })
  }
  const result = []
  let size = 0
  for await (const chunk of response.body) {
    if ((size += chunk.length) > limit) throw new Error('Response too large')
    result.push(chunk)
  }
  return Buffer.concat(result)
}

export function loadSources() {
  const config = JSON.parse(readFileSync('sources.json', 'utf8'))
  if (!Array.isArray(config) || !config.length) throw new Error('Configure at least one source')
  const roots = [...new Set(config.map(sourceRoot))]
  for (const root of roots) {
    if (roots.some((other) => root !== other && root.startsWith(other)))
      throw new Error('Overlapping source roots. Keep just the parent of ' + root)
  }
  return roots
}
