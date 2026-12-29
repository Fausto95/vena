'use strict'

const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const { hash } = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const { inspect } = require('./registry')

const project = path.resolve(__dirname, '..')
const root = path.join(project, '.bench/expensify')
const read = (file) => JSON.parse(fs.readFileSync(file, 'utf8'))
const version = (name) => read(path.join(root, 'node_modules', name, 'package.json')).version
const workers = Number(process.env.WORKERS || 8)
const rounds = Number(process.env.ROUNDS || 3)
for (const n of [workers, rounds]) assert.ok(Number.isSafeInteger(n) && n > 0)
const run = fs.mkdtempSync(path.join(project, '.bench/expensify-run-'))
const dist = path.join(project, 'dist')
const reportFile = path.join(__dirname, 'results/expensify-full.json')
const app = read(path.join(root, 'package.json'))

const report = {
  app: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(),
  name: app.name,
  node: process.version,
  requestedNode: app.engines.node,
  host: os.cpus()[0].model,
  arch: process.arch,
  platform: process.platform,
  reactNative: version('react-native'),
  worklets: version('react-native-worklets'),
  hermes: version('hermes-compiler'),
  entry: 'index.js',
  engine: 'vena',
  workers,
  rounds,
  dev: false,
  minify: false,
  maps: true,
  snapshot: false,
  samples: [],
  verified: {},
}
assert.equal(report.name, 'new.expensify')
console.log('Run directory', path.relative(project, run))
fs.mkdirSync(dist, { recursive: true })
fs.mkdirSync(path.dirname(reportFile), { recursive: true })
const save = () => fs.writeFileSync(reportFile, JSON.stringify(report, null, 2) + '\n')
const outputs = new Map()

// Each sample includes process startup, the complete reachable graph and all writes.
// The child cannot consume a previous graph, reference audit or transform cache.
for (let round = 1; round <= rounds; round++) {
  for (const platform of ['ios', 'android']) {
    const dir = path.join(run, platform + '-' + round)
    fs.mkdirSync(dir)
    const output = path.join(dir, 'main.js')
    const options = {
      root,
      platform,
      entry: report.entry,
      engine: report.engine,
      workers,
      output,
      audit: output + '.audit',
    }
    const env = {
      ...process.env,
      NODE_ENV: 'production',
      EXPO_NO_TELEMETRY: '1',
      TMPDIR: dir,
      TMP: dir,
      TEMP: dir,
    }
    const start = performance.now()
    execFileSync(
      process.execPath,
      [
        '--require',
        path.join(project, 'build/test/no-babel.js'),
        path.join(__dirname, 'worker.js'),
        JSON.stringify(options),
      ],
      { env, stdio: ['ignore', 'ignore', 'inherit'] },
    )
    const ms = +(performance.now() - start).toFixed(2)
    const stats = read(output + '.json')
    assert.ok(!stats.restored)
    const previous = report.samples.find((s) => s.platform === platform)
    if (previous)
      for (const key of ['sha256', 'map', 'modules', 'edges'])
        assert.equal(stats[key], previous[key], key)
    report.samples.push({ platform, round, ms, ...stats })
    outputs.set(platform, output)
    console.log(platform, round, ms, 'ms', stats.modules, 'modules', stats.edges, 'slots')
    save()
  }
}

const hermesc = path.join(
  root,
  'node_modules/hermes-compiler/hermesc',
  process.platform === 'darwin' ? 'osx-bin' : 'linux64-bin',
  'hermesc',
)
for (const [platform, file] of outputs) {
  const samples = report.samples.filter((s) => s.platform === platform)
  const times = samples.map((s) => s.ms).sort((a, b) => a - b)
  const stats = samples[0]
  const registry = inspect(file)
  assert.equal(registry.factories, stats.modules)
  assert.ok(registry.startup.includes(0))
  const audit = read(file + '.audit')
  assert.equal(audit[0][0], report.entry)
  assert.equal(audit.length, stats.modules)
  assert.equal(
    audit.reduce((n, [, , deps]) => n + deps.length, 0),
    stats.edges,
  )
  const appScripts = audit.filter(
    ([f]) => !f.includes('node_modules/') && /\.[cm]?[jt]sx?$/.test(f),
  ).length
  const packages = audit.filter(
    ([f]) => f.includes('node_modules/') && !f.includes('/.worklets/'),
  ).length
  assert.ok(
    appScripts > 0 &&
      packages > 0 &&
      stats.profile.worklets > 0 &&
      stats.profile.byBackend.asset.count > 0,
  )
  assert.equal(hash('sha256', fs.readFileSync(file)), stats.sha256)
  assert.equal(hash('sha256', fs.readFileSync(file + '.map')), stats.map)
  const sections = read(file + '.map').sections
  assert.ok(sections.length > 0)
  let last = -1
  for (const { offset, map } of sections) {
    assert.ok(offset.line > last && offset.column === 0)
    assert.equal(map.version, 3)
    last = offset.line
  }

  const log = fs.openSync(file + '.hermes.log', 'w')
  const start = performance.now()
  try {
    execFileSync(hermesc, ['-O', '-emit-binary', '-out', file + '.hbc', file], {
      stdio: ['ignore', log, log],
    })
  } finally {
    fs.closeSync(log)
  }
  const hermesMs = +(performance.now() - start).toFixed(2)
  const hbc = fs.readFileSync(file + '.hbc')
  const medianMs = (times[Math.floor((rounds - 1) / 2)] + times[Math.floor(rounds / 2)]) / 2
  report.verified[platform] = {
    medianMs,
    appScripts,
    packageFiles: packages,
    sections: sections.length,
    registry,
    hermesMs,
    bytecode: { bytes: hbc.length, sha256: hash('sha256', hbc) },
  }
  const out = path.join(dist, 'expensify-' + platform + '.js')
  for (const suffix of ['', '.map', '.hbc']) {
    const temp = out + suffix + '.tmp-' + process.pid
    fs.copyFileSync(file + suffix, temp)
    fs.renameSync(temp, out + suffix)
  }
  save()
  console.log(platform, 'verified', medianMs, 'ms median', hbc.length, 'HBC bytes')
}
