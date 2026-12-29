import assert = require('node:assert/strict')
import fs = require('node:fs')
import path = require('node:path')
import { isDeepStrictEqual } from 'node:util'

import type { AuditRow } from '../src/types'

// Use the same target normalization as the owner audit. Preserve repeated
// targets and their original positions. Only generated paths vary by engine.
function shared(target: string | null): target is string {
  return !!target && !/\/(?:\.worklets|@babel\/runtime|@oxc-project\/runtime)\//.test(target)
}

function graph(rows: AuditRow[]) {
  const sources = new Map<string, string[]>()
  for (const [file, , edges] of rows) {
    if (!shared(file)) continue
    assert(!sources.has(file), 'Duplicate source ' + file)
    sources.set(file, edges.map(([, target]) => target).filter(shared))
  }
  assert(sources.size, 'Empty audit')
  return sources
}

export function compareOrders(stock: AuditRow[], previous: AuditRow[], current: AuditRow[]) {
  const reference = graph(stock)
  const before = graph(previous)
  const after = graph(current)
  assert.equal(before.size, reference.size, 'Previous graph size changed')
  assert.equal(after.size, reference.size, 'Current graph size changed')
  const fixed: string[] = []
  const regressions: string[] = []
  const remaining: string[] = []

  for (const [file, targets] of reference) {
    const oldOrder = before.get(file)
    const newOrder = after.get(file)
    assert(oldOrder && newOrder, 'Missing source ' + file)
    const wasEqual = isDeepStrictEqual(oldOrder, targets)
    const isEqual = isDeepStrictEqual(newOrder, targets)
    if (wasEqual && isEqual) continue

    // Reject graph changes instead of reporting them as order changes.
    const expected = targets.toSorted()
    assert.deepEqual(oldOrder.toSorted(), expected, 'Previous targets changed for ' + file)
    assert.deepEqual(newOrder.toSorted(), expected, 'Current targets changed for ' + file)
    if (wasEqual) regressions.push(file)
    else if (isEqual) fixed.push(file)
    else remaining.push(file)
  }
  return {
    sharedSources: reference.size,
    previousDifferences: fixed.length + remaining.length,
    currentDifferences: regressions.length + remaining.length,
    fixed: fixed.sort(),
    regressions: regressions.sort(),
    remaining: remaining.sort(),
  }
}

if (require.main === module) {
  const [stock, previous, current] = process.argv.slice(2)
  if (!stock || !previous || !current)
    throw Error('Expected Metro, previous Vena and current Vena run directories')
  const result = Object.fromEntries(
    ['ios', 'android'].map((platform) => {
      const read = (dir: string, engine = 'vena'): AuditRow[] =>
        JSON.parse(
          fs.readFileSync(path.join(dir, platform + '-' + engine + '-1', 'main.js.audit'), 'utf8'),
        )
      const report = compareOrders(read(stock, 'metro'), read(previous), read(current))
      if (report.regressions.length) process.exitCode = 1
      return [platform, report]
    }),
  )
  console.log(JSON.stringify(result, null, 2))
}
