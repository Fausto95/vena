'use strict'
// A compiler-only comparison. Never depend on traversal order, Metro cache
// warmth, or the number of files that the native parser happened to accept.
const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { performance } = require('node:perf_hooks')
const { createHash } = require('node:crypto')
const assert = require('node:assert/strict')
const root = path.resolve(__dirname, '../.bench/bluesky')
const fileList = path.resolve(__dirname, 'results/corpus.json')
const read = (file) => JSON.parse(fs.readFileSync(file, 'utf8'))
const digest = (content) => createHash('sha256').update(content).digest('hex')

function worker(engine, out) {
  process.chdir(root)
  const transform =
    engine === 'babel' ? require('./reference').reference : require('../build/src/compiler').transform
  const files = read(fileList)
  const stats = {
    modules: files.length,
    bytes: 0,
    sourceBytes: 0,
    blood: 0,
    babel: 0,
    worklets: 0,
    bloodSourceBytes: 0,
  }
  const results = []
  for (const name of files) {
    const file = path.resolve(root, name)
    const source = fs.readFileSync(file, 'utf8')
    const { code, backend } = transform(source, file, {
      root,
      platform: 'ios',
      maps: false,
      emitOnly: true,
    })
    stats[backend] = (stats[backend] || 0) + 1
    stats.sourceBytes += Buffer.byteLength(source)
    if (backend === 'blood') stats.bloodSourceBytes += Buffer.byteLength(source)
    stats.bytes += Buffer.byteLength(code)
    results.push([name, digest(code), backend])
  }
  fs.writeFileSync(out, JSON.stringify({ stats, results }))
}
function compare() {
  const temp = fs.mkdtempSync(path.join(root, '..', 'compilers-'))
  const node = path.join(root, 'node_modules/.bin/node')
  const report = { corpus: digest(fs.readFileSync(fileList)), samples: [], comparisons: [] }
  for (let round = 1; round <= Number(process.env.ROUNDS || 3); round++) {
    const rows = {}
    for (const engine of round % 2 ? ['babel', 'vena'] : ['vena', 'babel']) {
      const out = path.join(temp, engine + round + '.json')
      const start = performance.now()
      const guard = engine === 'babel' ? [] : ['--require', require.resolve('../build/test/no-babel.js')]
      execFileSync(node, [...guard, __filename, engine, out], {
        stdio: 'inherit',
        env: {
          ...process.env,
          NODE_ENV: 'production',
          BABEL_ENV: 'production',
          EXPO_NO_TELEMETRY: '1',
        },
      })
      const ms = +(performance.now() - start).toFixed(2)
      const { stats, results } = read(out)
      rows[engine] = results
      report.samples.push({ engine, round, ms, ...stats })
      console.log(engine, round, ms, 'ms', stats.modules, 'files', stats.blood, 'native')
    }
    const changed = []
    for (const [i, [name, hash]] of rows.babel.entries()) {
      const [other, otherHash, backend] = rows.vena[i]
      assert.equal(other, name)
      if (hash !== otherHash) changed.push([name, backend])
    }
    report.comparisons.push({ round, identical: rows.babel.length - changed.length, changed })
    fs.writeFileSync(
      path.join(__dirname, 'results/compiler.json'),
      JSON.stringify(report, null, 2) + '\n',
    )
  }
}
if (process.argv[2]) worker(process.argv[2], path.resolve(process.argv[3]))
else compare()
