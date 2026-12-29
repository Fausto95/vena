'use strict'
// A runtime import is evidence a module was compiled. It says nothing about
// the number of memo slots or the semantics of each transformed function.
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const { hash } = require('node:crypto')
const [stock, vena] = process.argv.slice(2)
if (!stock || !vena)
  throw Error('Usage: node bench/owners.js <Metro run directory> <Vena run directory>')
const report = require('./results/recheck.json')
function audit(dir, platform, engine, round) {
  const p = path.join(dir, platform + '-' + engine + '-' + round, 'main.js')
  const sample = report.samples.find(
    (x) => x.engine === engine && x.round === round && x.platform === platform,
  )
  const source = fs.readFileSync(p)
  assert.equal(hash('sha256', source), sample.sha256)
  const rows = JSON.parse(fs.readFileSync(p + '.audit', 'utf8'))
  assert.equal(rows.length, sample.modules)
  assert.equal(
    rows.reduce((n, [, , edges]) => n + edges.length, 0),
    sample.edges,
  )
  // Metro serializes by module ID, independently of audit discovery order.
  // Match its pre-serialization body hash before attributing calls to a file.
  const factories = source.toString().split('\n__d(').slice(1)
  assert.equal(factories.length, rows.length)
  const metroBodies = new Map()
  if (engine === 'metro') {
    for (const body of factories) {
      const end = body.lastIndexOf('},')
      assert.ok(end >= 0)
      metroBodies.set(hash('sha256', '__d(' + body.slice(0, end + 1) + ');'), body)
    }
  }

  const memo = { calls: 0, slots: 0 }
  const sizes = new Map()
  for (const [index, [name, digest]] of rows.entries()) {
    const body = engine === 'metro' ? metroBodies.get(digest) : factories[index]
    assert.ok(body, name)
    const calls = body.matchAll(
      /\b(?:var|const|let) (?:\$|_vM_*\d+)\s*=\s*\(0,\s*require\((?:_vDeps|_dependencyMap)\[\d+\]\)\.c\)\((\d+)\)/g,
    )
    const cells = Array.from(calls, (m) => Number(m[1]))
    memo.calls += cells.length
    for (const size of cells) memo.slots += size
    if (cells.length) sizes.set(name, cells)
  }

  assert.ok(memo.calls)
  return { rows, memo, sizes }
}
function owners(rows) {
  return rows
    .filter(
      ([f, , edges]) =>
        !f.includes('node_modules/') &&
        !f.startsWith('../') &&
        /\.[jt]sx?$/.test(f) &&
        edges.some(([, target]) => target?.endsWith('/react/compiler-runtime.js')),
    )
    .map(([f]) => f)
    .sort()
}
const result = {}
const details = {}
for (const platform of ['ios', 'android']) {
  const rounds = []
  for (let round = 1; round <= report.rounds; round++) {
    const {
        rows: ref,
        memo: stockMemo,
        sizes: stockSizes,
      } = audit(stock, platform, 'metro', round),
      { rows: out, memo: venaMemo, sizes: venaSizes } = audit(vena, platform, 'vena', round)
    let normalizedSources = 0,
      orderedSources = 0
    const expected = owners(ref),
      actual = owners(out)
    assert.ok(expected.length)
    assert.deepEqual(actual, expected)
    const cacheDifferences = []
    const orderDifferences = []
    const sameCalls = [],
      sameSizes = []
    let missingCalls = 0,
      extraCalls = 0,
      absoluteSlotDifference = 0
    const sum = (values) => values.reduce((a, b) => a + b, 0)
    for (const file of expected) {
      const left = stockSizes.get(file),
        right = venaSizes.get(file)
      assert.ok(left && right, file)
      if (left.length === right.length) sameCalls.push(file)
      if (require('node:util').isDeepStrictEqual(left, right)) sameSizes.push(file)
      else
        cacheDifferences.push({ file, stock: left, vena: right, slotDelta: sum(right) - sum(left) })
      missingCalls += Math.max(0, left.length - right.length)
      extraCalls += Math.max(0, right.length - left.length)
      absoluteSlotDifference += Math.abs(sum(left) - sum(right))
    }
    const comparison = report.comparisons.find((c) => c.platform === platform && c.round === round)
    const bySource = new Map(out.map(([f, , edges]) => [f, edges]))
    const repeated = []
    // Verify every normalized target as a multiset independently of compare.js.
    const relevant = (x) =>
      x &&
      !x.includes('/.worklets/') &&
      !x.includes('/@babel/runtime/') &&
      !x.includes('/@oxc-project/runtime/')
    function counts(edges) {
      const map = new Map()
      for (const [, target] of edges)
        if (relevant(target)) map.set(target, (map.get(target) || 0) + 1)
      return map
    }
    for (const [f, , edges] of ref) {
      if (!relevant(f)) continue
      assert.ok(bySource.has(f), f)
      normalizedSources++
      const ordered = (xs) => xs.map(([, target]) => target).filter(relevant)
      const stockOrder = ordered(edges)
      const venaOrder = ordered(bySource.get(f))
      if (require('node:util').isDeepStrictEqual(stockOrder, venaOrder)) orderedSources++
      else {
        const first = stockOrder.findIndex((target, i) => target !== venaOrder[i])
        orderDifferences.push({ file: f, first, stock: stockOrder[first], vena: venaOrder[first] })
      }
      const left = counts(edges),
        right = counts(bySource.get(f))
      assert.deepEqual(new Set(left.keys()), new Set(right.keys()), f)
      for (const [target, stockCount] of left)
        if (right.get(target) !== stockCount)
          repeated.push({ file: f, target, stock: stockCount, vena: right.get(target) })
    }
    assert.deepEqual(repeated, comparison.slotDifferences)
    assert.deepEqual(repeated, [])
    const differences = {
      order: orderDifferences.sort((a, b) => a.file.localeCompare(b.file)),
      caches: cacheDifferences.sort(
        (a, b) => Math.abs(b.slotDelta) - Math.abs(a.slotDelta) || a.file.localeCompare(b.file),
      ),
    }
    if (round === 1) details[platform] = differences
    else assert.deepEqual(differences, details[platform], 'Parity findings changed between runs')
    rounds.push({
      round,
      stock: expected.length,
      vena: actual.length,
      ownersSha256: hash('sha256', JSON.stringify(actual)),
      repeatedTargetDifferences: repeated.length,
      normalizedSources,
      orderedSources,
      differentOrdering: normalizedSources - orderedSources,
      memo: {
        stock: stockMemo,
        vena: venaMemo,
        sameCallCount: sameCalls.length,
        sameSizeSequence: sameSizes.length,
        missingCalls,
        extraCalls,
        absoluteSlotDifference,
      },
    })
  }
  result[platform] = rounds
}
if (process.argv.includes('--details')) {
  fs.writeFileSync(
    path.resolve(__dirname, '../.bench/bluesky-differences.json'),
    JSON.stringify(details, null, 2) + '\n',
  )
}
console.log(JSON.stringify(result, null, 2))
