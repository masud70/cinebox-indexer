// A complete desktop example. Store the downloaded DB separately from bookmarks
// and playback progress so replacing the catalog preserves the user's data.
import { DatabaseSync } from 'node:sqlite'
import { gunzipSync } from 'node:zlib'
import { existsSync, readFileSync, writeFileSync, renameSync, mkdirSync, rmSync, mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { openCatalog } from './catalog.mjs'

const [base, dir = '.cache/client', term = 'Moon Knight'] = process.argv.slice(2)
if (!base) throw new Error('Supply the URL of the catalog v1/ directory')
mkdirSync(dir, { recursive: true })
const path = join(dir, 'catalog.sqlite')
const cached = join(dir, 'catalog.sha256')
try {
  const remote = await openCatalog(base)
  const hash = remote.manifest.parts['catalog.sqlite.gz'].sha256
  if (existsSync(path) && existsSync(cached) && readFileSync(cached, 'utf8') === hash) {
    console.log('Catalog unchanged')
  } else {
    const temp = mkdtempSync(join(dir, '.download-'))
    try {
      const next = join(temp, 'next.sqlite')
      const body = await remote.sqlite()
      writeFileSync(next, gunzipSync(new Uint8Array(body), { maxOutputLength: 512 * 1024 * 1024 }))
      const check = new DatabaseSync(next, { readOnly: true })
      try {
        if (
          check.prepare('PRAGMA user_version').get().user_version !== 1 ||
          check.prepare('PRAGMA quick_check').get().quick_check !== 'ok' ||
          check.prepare('SELECT COUNT(*) AS n FROM files').get().n !== remote.manifest.counts.files
        )
          throw new Error('Invalid SQLite database')
      } finally {
        check.close()
      }
      // Invalidate the cache marker before swapping the file in case of interruption.
      rmSync(cached, { force: true })
      renameSync(next, path)
      writeFileSync(cached, hash)
      console.log('Updated', remote.manifest.counts.files, 'files')
    } finally {
      rmSync(temp, { recursive: true, force: true })
    }
  }
} catch (error) {
  if (!existsSync(path)) throw error
  console.warn('Using the last downloaded database.', error.message)
}
const db = new DatabaseSync(path, { readOnly: true })
try {
  console.table(
    db
      .prepare(
        `SELECT t.name, t.year, f.server_id, f.season, f.episode, f.quality
    FROM titles t JOIN file_urls f ON t.id = f.title_id WHERE t.name = ? COLLATE NOCASE
    ORDER BY f.preference_order LIMIT 30`,
      )
      .all(term),
  )
} finally {
  db.close()
}
