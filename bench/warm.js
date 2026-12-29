'use strict'
const fs = require('node:fs')
const path = require('node:path')
const { performance } = require('node:perf_hooks')
const { execFileSync } = require('node:child_process')
const assert = require('node:assert/strict')
const project = path.resolve(__dirname, '..')
const root = path.join(project, '.bench/bluesky')
const node = path.join(root, 'node_modules/.bin/node')
const cli = path.join(project, 'build/src/cli.js')
const temp = fs.mkdtempSync(path.join(project, '.bench/restarts-'))
const report = { portable: [], expo: [] }
function time(...args) {
  const start = performance.now()
  const output = execFileSync(node, [cli, ...args], {
    env: { ...process.env, EXPO_NO_TELEMETRY: '1', TMPDIR: temp },
    encoding: 'utf8',
  })
  const ms = +(performance.now() - start).toFixed(2)
  return { ms, ...JSON.parse(output.trim().split('\n').at(-1)) }
}
const sample = path.join(temp, 'sample')
fs.mkdirSync(sample)
const count = 1000
fs.writeFileSync(
  path.join(sample, 'index.ts'),
  Array.from({ length: count }, (_, i) => 'import "./m' + i + '"').join('\n'),
)
for (let i = 0; i < count; i++)
  fs.writeFileSync(path.join(sample, 'm' + i + '.ts'), 'export const n=' + i)
const build = () =>
  time(
    'portable',
    'index.ts',
    '--root',
    sample,
    '--native-only',
    '--out',
    path.join(temp, 'sample.js'),
  )
const initial = build()
assert.equal(initial.hits, 0)
report.portableCold = initial
for (let round = 1; round <= 5; round++) {
  const warm = build()
  assert.equal(warm.hits, count + 1)
  fs.writeFileSync(path.join(sample, 'm1.ts'), 'export const n=' + (round + 1))
  const edit = build()
  assert.equal(edit.hits, count)
  assert.notEqual(warm.bytes, 0)
  assert.ok(
    fs
      .readFileSync(path.join(temp, 'sample.js'), 'utf8')
      .includes('const n=' + (round + 1) + ';exports.n=n;'),
  )
  report.portable.push({ round, warmMs: warm.ms, editMs: edit.ms })
}
function save() {
  fs.writeFileSync(
    path.join(__dirname, 'results/warm.json'),
    JSON.stringify(report, null, 2) + '\n',
  )
}
save()
for (const platform of ['ios', 'android']) {
  const out = path.join(temp, platform + '.js')
  const bundle = () =>
    time(
      'bundle',
      'index.ts',
      '--root',
      root,
      '--snapshot',
      '--out',
      out,
      '--platform',
      platform,
      '--workers',
      '8',
    )
  const base = bundle()
  assert.equal(base.snapshotSaved, true)
  const times = []
  for (let j = 0; j < 5; j++) {
    const next = bundle()
    assert.equal(next.restored, true)
    assert.equal(next.sha256, base.sha256)
    times.push(next.ms)
  }
  console.log(platform, base.modules, times)
  report.expo.push({ platform, modules: base.modules, sha256: base.sha256, times })
  save()
}
