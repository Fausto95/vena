import assert = require('node:assert/strict')
import { test } from 'node:test'

import { compareOrders } from '../bench/order-delta'
import type { AuditRow } from '../src/types'

function source(file: string, ...targets: string[]): AuditRow {
  return [file, '', targets.map((t) => [t, t])]
}

test('The order comparison catches regressions even when the total improves', () => {
  const reference = ['a', 'b', 'c', 'd'].map((f) => source(f, 'x', 'y', 'x'))
  const previous = ['a', 'b', 'c'].map((f) => source(f, 'x', 'x', 'y'))
  previous.push(source('d', 'x', 'node_modules/@babel/runtime/unused', 'y', 'x'))
  const current = [reference[0], reference[1], previous[2], source('d', 'y', 'x', 'x')]
  assert.deepEqual(compareOrders(reference, previous, current), {
    sharedSources: 4,
    previousDifferences: 3,
    currentDifferences: 2,
    fixed: ['a', 'b'],
    regressions: ['d'],
    remaining: ['c'],
  })
})

test('Missing sources and changed repeat counts are graph errors', () => {
  const rows = [source('a', 'x', 'x', 'y')]
  assert.throws(() => compareOrders(rows, rows, [source('a', 'x', 'y')]), /targets changed/)
  assert.throws(() => compareOrders(rows, [source('b', 'x', 'x', 'y')], rows), /Missing source/)
})
