'use strict'

// Time the ordinary CLI, including process startup and both output files.
// Keep the full graph audit in run.js. Validate the output of this lighter
// measurement against those audited bytes after all samples have finished.
const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const { hash } = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { setTimeout: delay } = require('node:timers/promises')

const project = path.resolve(__dirname, '..')
const root = path.join(project, '.bench/bluesky')
const worklets = path.join(root, 'node_modules/react-native-worklets/.worklets')
const node = path.join(root, 'node_modules/.bin/node')
const audit = require('./results/recheck.json')
const run = fs.mkdtempSync(path.join(project, '.bench/cli-'))
const report = {
  app: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(),
  host: os.cpus()[0].model,
  node: execFileSync(node, ['-v'], { encoding: 'utf8' }).trim(),
  workers: audit.workers,
  rounds: Number(process.env.ROUNDS ?? audit.rounds),
  intervalMs: Number(process.env.INTERVAL_MS ?? 2000),
  snapshot: false,
  audit: false,
  samples: [],
}

async function main() {
  assert.ok(Number.isInteger(report.rounds) && report.rounds > 0)
  assert.ok(Number.isInteger(report.intervalMs) && report.intervalMs >= 0)
  assert.equal(report.app, audit.app)
  assert.equal(report.node, audit.node)
  const backup = path.join(run, 'previous')
  fs.mkdirSync(backup)
  fs.mkdirSync(worklets, { recursive: true })
  const generated = () => fs.readdirSync(worklets).filter((file) => /^\d+\.js$/.test(file))
  const outputs = []
  try {
    for (const file of generated())
      fs.renameSync(path.join(worklets, file), path.join(backup, file))
    for (let round = 1; round <= report.rounds; round++) {
      for (const platform of ['ios', 'android']) {
        await delay(report.intervalMs)
        const dir = path.join(run, platform + '-' + round)
        fs.mkdirSync(dir)
        const file = path.join(dir, 'main.js')
        const args = [
          '--require',
          path.join(project, 'build/test/no-babel.js'),
          path.join(project, 'build/src/cli.js'),
          'bundle',
          'index.ts',
          '--root',
          root,
          '--platform',
          platform,
          '--workers',
          String(report.workers),
          '--reset-cache',
          '--bundle-output',
          file,
        ]
        const env = {
          ...process.env,
          TMPDIR: dir,
          TMP: dir,
          TEMP: dir,
          NODE_ENV: 'production',
          BABEL_ENV: 'production',
          EXPO_NO_TELEMETRY: '1',
        }
        const start = performance.now()
        const json = execFileSync(node, args, { env, encoding: 'utf8' })
        const ms = +(performance.now() - start).toFixed(2)
        const stats = JSON.parse(json)
        assert.ok(!stats.restored)
        assert.deepEqual(generated(), [])
        const row = { platform, round, ms, ...stats }
        report.samples.push(row)
        outputs.push({ file, row })
        console.log(platform, round, ms, 'ms')
      }
    }
  } finally {
    for (const name of fs.readdirSync(backup))
      fs.renameSync(path.join(backup, name), path.join(worklets, name))
  }
  for (const { file, row } of outputs) {
    const expected = audit.samples.find(
      (s) =>
        s.engine === 'vena' &&
        s.platform === row.platform &&
        s.round === ((row.round - 1) % audit.rounds) + 1,
    )
    for (const key of ['sha256', 'map', 'modules', 'edges']) assert.equal(row[key], expected[key])
    assert.equal(hash('sha256', fs.readFileSync(file)), row.sha256)
    assert.equal(hash('sha256', fs.readFileSync(file + '.map')), row.map)
  }
  report.summary = {}
  for (const platform of ['ios', 'android']) {
    const values = report.samples
      .filter((row) => row.platform === platform)
      .map((row) => row.ms)
      .sort((a, b) => a - b)
    const n = values.length
    report.summary[platform] = {
      underOneSecond: values.filter((x) => x < 1000).length,
      medianMs: (values[Math.floor((n - 1) / 2)] + values[Math.floor(n / 2)]) / 2,
      p95Ms: values[Math.ceil(n * 0.95) - 1],
      maxMs: values[n - 1],
    }
  }
  console.log(report.summary)
  fs.writeFileSync(
    path.join(__dirname, 'results/cold-cli.json'),
    JSON.stringify(report, null, 2) + '\n',
  )
  // Only release the verified copies created in this run's own fresh directories.
  for (const { file } of outputs) {
    fs.unlinkSync(file)
    fs.unlinkSync(file + '.map')
  }
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
