// Each directory stores the URL segments exactly as published, including trailing slashes.
// A missing listing is either awaiting its first scan or marked unavailable.
export function treeFor(root, pages, legacy, videoIds, failures = new Set()) {
  const tree = Object.create(null)
  const stats = { fileCount: 0, folders: 0, pending: 0, unavailable: 0, legacy: 0 }
  if (!pages.has(root) && !failures.has(root)) stats.pending++
  const queue = ['']
  for (let i = 0; i < queue.length; i++) {
    const path = queue[i]
    const url = root + path
    const links = pages.get(url)
    if (!links) continue
    const row = (tree[path] = { links })
    if (failures.has(url)) row.stale = true
    if (legacy.has(url)) {
      row.legacy = true
      stats.legacy++
    }
    for (const link of links) {
      if (link.endsWith('/')) {
        stats.folders++
        if (failures.has(url + link)) {
          stats.unavailable++
          ;(row.unavailable ??= []).push(link)
        }
        if (pages.has(url + link)) queue.push(path + link)
        else if (!failures.has(url + link)) stats.pending++
      } else {
        stats.fileCount++
        const id = videoIds.get(url + link)
        if (id) (row.titles ??= Object.create(null))[link] = id
      }
    }
  }
  return { tree, stats }
}
