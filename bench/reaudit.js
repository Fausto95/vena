'use strict'
// Replay comparisons after changes to an inspector. Keep all timings and
// require the original, hash-verified bundles for every round and engine.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { hash } = require('node:crypto')
const { compare } = require('./compare')
const report = require('./results/recheck.json')
const [stock, vena] = process.argv.slice(2)
if (!stock || !vena) throw Error('Usage: node bench/reaudit.js <Metro run> <Vena run>')

function sample(dir, platform, engine, round) {
  const file = path.join(dir, [platform, engine, round].join('-'), 'main.js')
  const s = report.samples.find(
    (row) => row.platform === platform && row.engine === engine && row.round === round,
  )
  assert.equal(hash('sha256', fs.readFileSync(file)), s.sha256)
  // Archived Metro runs may retain only the original map digest. The
  // comparisons below inspect factories and audit rows, never map content.
  if (engine === 'metro' && !fs.existsSync(file + '.map')) {
    assert.equal(JSON.parse(fs.readFileSync(file + '.json', 'utf8')).map, s.map)
    console.log(platform, round, 'Metro map archived as a digest only')
  } else assert.equal(hash('sha256', fs.readFileSync(file + '.map')), s.map)
  const rows = JSON.parse(fs.readFileSync(file + '.audit', 'utf8'))
  assert.equal(rows.length, s.modules)
  assert.equal(
    rows.reduce((n, [, , deps]) => n + deps.length, 0),
    s.edges,
  )
  return file
}

const comparisons = []
for (let round = 1; round <= report.rounds; round++) {
  for (const platform of ['ios', 'android']) {
    const diff = compare(
      sample(stock, platform, 'metro', round),
      sample(vena, platform, 'vena', round),
    )
    console.log(platform, round, diff.nativeViews)
    comparisons.push({ platform, engine: 'vena', round, ...diff })
  }
}
report.comparisons = comparisons
const target = path.join(__dirname, 'results/recheck.json')
const temp = target + '.tmp-' + process.pid
fs.writeFileSync(temp, JSON.stringify(report, null, 2) + '\n')
fs.renameSync(temp, target)
