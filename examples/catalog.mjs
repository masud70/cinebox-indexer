// Browser ES module, also works in Node 24. Call once per refresh. Keep your last
// working revision until all parts you use have downloaded and passed verification.
export async function openCatalog(base, fetcher = fetch) {
  const root = new URL(base)
  if (!root.pathname.endsWith('/')) root.pathname += '/'
  const response = await fetcher(new URL('manifest.json', root), { cache: 'no-cache' })
  if (!response.ok) throw new Error('Manifest HTTP ' + response.status)
  const manifest = await response.json()
  if (manifest.schemaVersion !== 1) throw new Error('Unsupported catalog version')

  async function read(name) {
    const part = manifest.parts[name]
    if (
      !part ||
      !/^(?:catalog\.sqlite\.gz|catalog\.json|files-\d+\.json|versions-[0-9a-f]{2}\.json)$/.test(name)
    )
      throw new Error('Unknown catalog part')
    const url = new URL(name, root)
    url.searchParams.set('v', part.sha256)
    const reply = await fetcher(url)
    if (!reply.ok) throw new Error(name + ' HTTP ' + reply.status)
    const bytes = await reply.arrayBuffer()
    const hash = await crypto.subtle.digest('SHA-256', bytes)
    const actual = Array.from(new Uint8Array(hash), (n) => n.toString(16).padStart(2, '0')).join('')
    if (bytes.byteLength !== part.bytes || actual !== part.sha256) {
      throw new Error('Inconsistent catalog revision. Retain the last copy and retry from the manifest.')
    }
    return bytes
  }

  const json = async (name) => JSON.parse(new TextDecoder().decode(await read(name)))
  return {
    manifest,
    catalog: () => json('catalog.json'),
    files: (server) => json('files-' + server + '.json'),
    async versions(id) {
      if (!/^[a-f0-9]{16}$/.test(id)) throw new Error('Invalid title ID')
      return (await json('versions-' + id.slice(0, 2) + '.json'))[id] ?? []
    },
    sqlite: () => read('catalog.sqlite.gz'),
  }
}
