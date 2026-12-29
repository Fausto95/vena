'use strict'
// Validate the exact output pair and optimized bytecode installed by a recheck.
const fs = require('node:fs')
const path = require('node:path')
const { createHash } = require('node:crypto')
const assert = require('node:assert/strict')
const { inspect } = require('./registry')
const { TraceMap, originalPositionFor, decodedMappings } = require('@jridgewell/trace-mapping')
const input = require('./results/recheck.json')
const report = {}
const hash = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex')
for (const platform of ['ios', 'android']) {
  const file = path.resolve(__dirname, '../dist', platform + '.js')
  const samples = input.samples.filter((s) => s.platform === platform && s.engine === 'vena')
  assert.equal(samples.length, input.rounds)
  const digest = hash(file),
    mapHash = hash(file + '.map'),
    hbc = hash(file + '.hbc')
  for (const sample of samples) {
    assert.equal(sample.sha256, digest)
    assert.equal(sample.map, mapHash)
  }
  assert.equal(hbc, input.bytecode[platform + '-vena'].sha256)
  const registry = inspect(file)
  assert.equal(registry.factories, samples[0].modules)
  assert.deepEqual(registry, input.registry[platform + '-vena'])
  const script = fs.readFileSync(file, 'utf8')
  const map = JSON.parse(fs.readFileSync(file + '.map', 'utf8'))
  assert.equal(map.version, 3)
  const bodyLines = new Map()
  let line = 0
  for (const match of script.matchAll(/(?:\r\n?|\n|\u2028|\u2029)(__d\()?/g)) {
    line++
    if (match[1]) bodyLines.set(line + 1, script.indexOf('\n', match.index + match[0].length) + 1)
  }
  assert.equal(bodyLines.size, samples[0].modules)
  let last = -1,
    traced = 0,
    withSource = 0
  for (const section of map.sections) {
    assert.equal(section.offset.column, 0)
    assert.ok(section.offset.line > last && bodyLines.has(section.offset.line))
    last = section.offset.line
    const sub = section.map
    const tm = new TraceMap(sub)
    const mappings = decodedMappings(tm)
    const index = mappings.findIndex((row) => row.some((s) => s.length >= 4))
    if (index < 0) {
      // Only a comments-only factory or a synthetic ESM marker may have
      // no traceable source segment. Catch dropped re-export mappings.
      const start = bodyLines.get(last)
      const end = script.indexOf('\n},', start)
      assert.ok(end >= start)
      const body = script
        .slice(start, end)
        .replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '')
        .trim()
      assert.ok(
        !body || body === '"use strict";Object.defineProperty(exports,"__esModule",{value:true});',
        sub.sources[0],
      )
      continue
    }
    const column = mappings[index].find((s) => s.length >= 4)[0]
    const original = originalPositionFor(tm, { line: index + 1, column })
    assert.ok(original.line > 0 && original.source)
    traced++
    if (sub.sourcesContent?.some((s) => typeof s === 'string')) withSource++
  }
  assert.ok(traced > 0)
  assert.equal(traced, withSource)
  const checks = input.comparisons.filter((c) => c.platform === platform)
  assert.equal(checks.length, input.rounds)
  for (const c of checks) {
    assert.equal(c.app.vena, c.app.stock)
    assert.equal(c.assets.vena, c.assets.stock)
    assert.equal(c.app.common, c.app.stock)
    assert.equal(c.assets.identical, c.assets.stock)
    assert.equal(c.messages.sameFrequencies, true)
    assert.equal(c.worklets.stock, c.worklets.vena)
    assert.deepEqual(c.worklets.nestedDeltas, [])
    assert.deepEqual(c.worklets.workletDeltas, [])
    assert.deepEqual(c.targetDifferences, [])
    assert.deepEqual(c.slotDifferences, [])
    assert.deepEqual(c.sourceOnlyStock, [])
    assert.deepEqual(c.sourceOnlyVena, [])
    assert.ok(c.nativeViews.stock > 0)
    assert.equal(c.nativeViews.stock, c.nativeViews.vena)
    assert.deepEqual(c.nativeViews.mismatches, [])
  }
  report[platform] = {
    sha256: digest,
    mapSha256: mapHash,
    bytecodeSha256: hbc,
    registry,
    sections: map.sections.length,
    traced,
    markerOrEmpty: map.sections.length - traced,
    withSource,
    identicalColdBuilds: samples.length,
    optionalSlots: samples[0].edges - registry.targets,
  }
}
fs.writeFileSync(
  path.join(__dirname, 'results/validation.json'),
  JSON.stringify(report, null, 2) + '\n',
)
console.log(report)
