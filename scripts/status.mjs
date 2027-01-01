import { DatabaseSync } from 'node:sqlite'
import { existsSync } from 'node:fs'
import { loadSources } from './listings.mjs'
import { summarize } from './database.mjs'

if (!existsSync('.cache/listings.db')) {
  console.log('No local index yet. Run npm run export to import the snapshot or npm run index:full to scan.')
} else {
  const db = new DatabaseSync('.cache/listings.db', { readOnly: true, timeout: 5000 })
  const sources = loadSources()
  const summary = summarize(db, sources)
  db.close()
  console.table(summary)
  const total = (key) => Object.values(summary).reduce((num, state) => num + state[key], 0)
  console.log(
    `${total('files')} files in ${total('directories')} directory listings. ${total('pending')} waiting, ${total('failed')} unavailable at the last check. ${total('overdue')} indexed folders last refreshed at least 24 hours ago.`,
  )
}
