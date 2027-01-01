import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { needsScan } from '../scripts/refresh.mjs'

const hour = 3600000
const start = Date.UTC(2027, 0, 1, 0, 17)
const url = 'https://example.org/library/'
const page = (hours) => ({ version: 2, checked: start + hours * hour })
const normal = { full: false, force: false }

test('two-hour schedule, shallow refresh, immediate discovery and explicit retries', () => {
  const workflow = readFileSync(new URL('../.github/workflows/index.yml', import.meta.url), 'utf8')
  assert.match(workflow, /cron: '17 \*\/2 \* \* \*'/)
  for (const depth of [0, 1, 2]) {
    assert.equal(needsScan(url, depth, start + hour, page(0), null, normal), false)
    assert.equal(needsScan(url, depth, start + 2 * hour, page(0), null, normal), true)
  }
  const failed = { attempted: start }
  assert.equal(needsScan(url, 10, start, null, null, normal), true)
  assert.equal(needsScan(url, 10, start, page(-25), failed, normal), false)
  assert.equal(needsScan(url, 10, start, page(-25), failed, { full: true }), true)
  assert.equal(needsScan(url, 10, start, page(0), null, { force: true }), true)
  assert.equal(needsScan(url, 10, start + 2 * hour, page(0), failed, normal), true)
})

test('all deep folders refresh within 16 hours and missed groups catch up on the next run', () => {
  const counts = Array(8).fill(0)
  for (let i = 0; i < 512; i++) {
    const folder = url + i + '/'
    const depth = 3 + (i % 40)
    const due = (hours, last) => needsScan(folder, depth, start + hours * hour, page(last), null, normal)
    let last = 0
    for (let h = 2; h <= 48; h += 2) {
      if (due(h, last)) {
        assert.ok(h - last <= 16)
        if (h <= 16) counts[h / 2 - 1]++
        assert.equal(due(h, h), false)
        assert.equal(due(h + 6, last), true)
        last = h
      }
    }
    assert.ok(last > 32)
    assert.equal(due(16, 0), true)
  }
  assert.equal(counts.reduce((sum, n) => sum + n, 0), 512)
  assert.ok(counts.every((n) => n > 0))
})
