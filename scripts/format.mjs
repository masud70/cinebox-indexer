import { createHash } from 'node:crypto'

export const digest = (bytes) => createHash('sha256').update(bytes).digest('hex')

export function revision(parts) {
  return digest(
    JSON.stringify(
      Object.keys(parts)
        .sort()
        .map((path) => [path, parts[path].sha256]),
    ),
  )
}
