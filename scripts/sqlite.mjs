import { DatabaseSync } from 'node:sqlite'
import { readFileSync, renameSync, rmSync } from 'node:fs'
import { gzipSync } from 'node:zlib'
import { decode } from './listings.mjs'
import { key } from './catalog.mjs'

// A new database for readers. Never distribute the crawler's mutable database
// (which also holds failures, checkpoints and previously deleted content).
export function buildSQLite(servers, titles, pages, failures, arrivals = new Map()) {
  const path = '.cache/catalog.sqlite'
  const temp = path + '.next'
  rmSync(temp, { force: true })
  const db = new DatabaseSync(temp)
  try {
    db.exec(`
      PRAGMA user_version = 1;
      PRAGMA foreign_keys = ON;
      BEGIN;
      CREATE TABLE servers (
        id INTEGER PRIMARY KEY, url TEXT NOT NULL UNIQUE, file_count INTEGER NOT NULL,
        pending INTEGER NOT NULL, failed INTEGER NOT NULL
      );
      CREATE TABLE titles (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, search_key TEXT NOT NULL, kind TEXT NOT NULL,
        year INTEGER, imdb TEXT, rating REAL, minutes INTEGER, director TEXT,
        genres TEXT NOT NULL, cast_members TEXT NOT NULL
      ) WITHOUT ROWID;
      CREATE TABLE folders (
        id INTEGER PRIMARY KEY, server_id INTEGER NOT NULL REFERENCES servers,
        parent_id INTEGER REFERENCES folders, path TEXT NOT NULL, name TEXT NOT NULL, status TEXT NOT NULL
      );
      CREATE TABLE files (
        id INTEGER PRIMARY KEY, folder_id INTEGER NOT NULL REFERENCES folders, link TEXT NOT NULL,
        name TEXT NOT NULL, title_id TEXT REFERENCES titles, season INTEGER, episode INTEGER,
        quality TEXT, audio TEXT, preference_order INTEGER
      );
      CREATE TABLE arrivals (
        file_id INTEGER PRIMARY KEY REFERENCES files, first_seen INTEGER NOT NULL
      );
      CREATE INDEX newest_files ON arrivals(first_seen DESC, file_id);
      CREATE TABLE subtitles (
        video_id INTEGER NOT NULL REFERENCES files, file_id INTEGER NOT NULL REFERENCES files,
        label TEXT NOT NULL, PRIMARY KEY(video_id, file_id)
      ) WITHOUT ROWID;
      CREATE VIEW file_urls AS
        SELECT f.*, d.server_id, s.url || d.path || f.link AS url
        FROM files f JOIN folders d ON d.id = f.folder_id JOIN servers s ON s.id = d.server_id;
    `)
    const server = db.prepare('INSERT INTO servers VALUES (?, ?, ?, ?, ?)')
    const title = db.prepare('INSERT INTO titles VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    const folder = db.prepare('INSERT INTO folders VALUES (NULL, ?, ?, ?, ?, ?)')
    const file = db.prepare('INSERT INTO files VALUES (NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    const arrival = db.prepare('INSERT INTO arrivals VALUES (?, ?)')
    const subtitle = db.prepare('INSERT INTO subtitles VALUES (?, ?, ?)')
    const versions = new Map()
    for (const t of titles) {
      title.run(
        t.id,
        t.name,
        key(t.name),
        t.kind,
        t.year ?? null,
        t.imdb ?? null,
        t.rating ?? null,
        t.minutes ?? null,
        t.director ?? null,
        JSON.stringify(t.genres ?? []),
        JSON.stringify(t.cast ?? []),
      )
      t.files.forEach((release, rank) => versions.set(release.url, { release, id: t.id, rank }))
    }
    const fileIds = new Map()
    for (const [i, s] of servers.entries()) {
      server.run(i, s.url, s.fileCount, s.pending, s.failed)
      const queue = [{ parent: null, path: '', name: '' }]
      for (const { parent, path, name } of queue) {
        const url = s.url + path
        const links = pages.get(url)
        const status = failures.has(url) ? (links ? 'stale' : 'unavailable') : links ? 'indexed' : 'pending'
        const folderId = folder.run(i, parent, path, name, status).lastInsertRowid
        for (const link of links ?? []) {
          if (link.endsWith('/')) {
            queue.push({ parent: folderId, path: path + link, name: decode(link.slice(0, -1)) })
            continue
          }
          const entry = versions.get(url + link)
          const v = entry?.release
          const result = file.run(
            folderId,
            link,
            decode(link),
            entry?.id ?? null,
            v?.season ?? null,
            v?.episode ?? null,
            v?.quality ?? null,
            v ? JSON.stringify(v.audio) : null,
            entry?.rank ?? null,
          )
          fileIds.set(url + link, result.lastInsertRowid)
          const seen = arrivals.get(url + link)
          if (seen != null) arrival.run(result.lastInsertRowid, seen)
        }
      }
    }
    for (const [url, { release }] of versions) {
      for (const sub of release.subs) subtitle.run(fileIds.get(url), fileIds.get(sub.url), sub.label)
    }
    db.exec(`
      CREATE INDEX title_search ON titles(search_key);
      CREATE INDEX browse_folders ON folders(parent_id);
      CREATE INDEX browse_files ON files(folder_id);
      CREATE INDEX episodes ON files(title_id, preference_order) WHERE title_id IS NOT NULL;
      COMMIT;
    `)
  } finally {
    db.close()
  }
  renameSync(temp, path)
  return gzipSync(readFileSync(path), { level: 6 })
}
