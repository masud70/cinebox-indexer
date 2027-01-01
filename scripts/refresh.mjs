import { fingerprint } from './listings.mjs'

const windowMs = 2 * 60 * 60 * 1000
const groups = 8
export const dayMs = 24 * 60 * 60 * 1000

// Compare against the latest due window, even if the runner missed that window.
// A URL keeps its phase between runners. Checking a folder early or late never
// advances other folders, and a failed request never resets the success time.
function dueSince(url, depth, now) {
  const window = Math.floor(now / windowMs)
  if (depth <= 2) return window * windowMs
  const phase = parseInt(fingerprint(url).slice(0, 4), 16) % groups
  return (window - ((window - phase + groups) % groups)) * windowMs
}

export function needsScan(url, depth, now, page, failure, { full, force }) {
  if (force) return true
  if (failure) return full || failure.attempted < dueSince(url, 0, now)
  return page?.version !== 2 || !Number.isFinite(page.checked) || page.checked < dueSince(url, depth, now)
}
