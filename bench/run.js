'use strict'
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { createHash } = require('node:crypto')
const { performance } = require('node:perf_hooks')

const project = path.resolve(__dirname, '..')
const root = path.join(project, '.bench/bluesky')
const node = path.join(root, 'node_modules/.bin/node')
const read = (file) => JSON.parse(fs.readFileSync(file, 'utf8'))
const version = (name) => read(path.join(root, 'node_modules', name, 'package.json')).version
const workers = Number(process.env.WORKERS || 8)
const rounds = Number(process.env.ROUNDS || 3)
const worklets = path.join(root, 'node_modules/react-native-worklets/.worklets')
fs.mkdirSync(worklets, { recursive: true })
const runDir = fs.mkdtempSync(path.join(project, '.bench/run-'))
console.log('Run directory', path.relative(project, runDir))
const results = path.join(project, 'bench/results')
fs.mkdirSync(results, { recursive: true })
const report = {
  app: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(),
  name: read(path.join(root, 'package.json')).name,
  host: os.cpus()[0].model,
  arch: os.arch(),
  node: execFileSync(node, ['-v'], { encoding: 'utf8' }).trim(),
  metro: version('metro'),
  babel: version('@babel/core'),
  expo: version('expo'),
  reactNative: version('react-native'),
  hermes: version('hermes-compiler'),
  platform: os.platform(),
  workers,
  rounds,
  minify: false,
  dev: false,
  profile: 'hermes-stable',
  samples: [],
  comparisons: [],
}
// The optional recheck repeats only Vena against a completed run. Reference
// files are consulted in the parent after each build, never by the compiler.
const referenceDir = process.argv[2] ? path.resolve(process.argv[2]) : null
const previous = referenceDir ? read(path.join(results, 'expo.json')) : null
if (referenceDir) {
  if (Object.keys(previous.bytecode ?? {}).length !== 4)
    throw Error('Finish the baseline Hermes checks first')
  for (const field of [
    'app',
    'metro',
    'node',
    'workers',
    'rounds',
    'minify',
    'dev',
    'platform',
    'reactNative',
    'expo',
    'host',
  ]) {
    if (previous[field] !== report[field]) throw Error('Mismatched baseline ' + field)
  }
  report.reference = 'Reused the stock Metro measurements in expo.json. All Vena samples ran again.'
}
function save() {
  fs.writeFileSync(
    path.join(results, referenceDir ? 'recheck.json' : 'expo.json'),
    JSON.stringify(report, null, 2) + '\n',
  )
}
const { compare } = require('./compare')
function sample(platform, engine, round) {
  const name = [platform, engine, round].join('-')
  const dir = path.join(runDir, name)
  fs.mkdirSync(dir)
  // Only the pinned, disposable checkout is used here. Preserve prior
  // generated worklets outside it, so each cold sample regenerates its own.
  const backup = path.join(dir, 'old-worklets')
  fs.mkdirSync(backup)
  for (const name of fs.readdirSync(worklets))
    if (/^\d+\.js$/.test(name)) fs.renameSync(path.join(worklets, name), path.join(backup, name))
  const output = path.join(dir, 'main.js')
  const env = {
    ...process.env,
    NODE_ENV: 'production',
    BABEL_ENV: 'production',
    EXPO_NO_TELEMETRY: '1',
    TMPDIR: dir,
    TMP: dir,
    TEMP: dir,
  }
  const opts = {
    root,
    engine,
    output,
    entry: 'index.ts',
    platform,
    workers,
    audit: output + '.audit',
  }
  const start = performance.now()
  try {
    const guard =
      engine === 'metro' ? [] : ['--require', path.join(project, 'build/test/no-babel.js')]
    execFileSync(node, [...guard, path.join(__dirname, 'worker.js'), JSON.stringify(opts)], {
      env,
      stdio: ['ignore', 'ignore', 'inherit'],
    })
  } finally {
    var ms = +(performance.now() - start).toFixed(2)
    for (const f of fs.readdirSync(worklets))
      if (/^\d+\.js$/.test(f)) fs.renameSync(path.join(worklets, f), path.join(dir, f))
    for (const f of fs.readdirSync(backup))
      fs.renameSync(path.join(backup, f), path.join(worklets, f))
  }
  if (engine === 'vena' && fs.readdirSync(dir).some((f) => /^\d+\.js$/.test(f)))
    throw Error('Unexpected Worklets side files from Vena')
  const stats = read(output + '.json')
  console.log(name, ms, 'ms', stats.modules, 'modules', stats.blood || 0, 'Blood')
  report.samples.push({ platform, engine, round, ms, ...stats })
  save()
  return output
}
const outputs = new Map()
const pairs = []
for (let round = 1; round <= rounds; round++) {
  for (const platform of ['ios', 'android']) {
    const order = (round + (platform === 'ios' ? 0 : 1)) % 2 ? ['metro', 'vena'] : ['vena', 'metro']
    const files = {}
    for (const engine of order) {
      if (engine === 'metro' && referenceDir) {
        const old = previous.samples.find(
          (row) => row.engine === engine && row.platform === platform && row.round === round,
        )
        const file = path.join(referenceDir, [platform, engine, round].join('-'), 'main.js')
        if (!old) throw Error('Stock reference does not match the timed build')
        report.samples.push(old)
        files.metro = file
      } else files[engine] = sample(platform, engine, round)
    }
    pairs.push({ files, platform, round })
  }
}

// Compare after all samples. The audit parses two large bundles and can
// otherwise compete with the next cold process for memory and filesystem IO.
for (const { files, platform, round } of pairs) {
  const stock = report.samples.find(
    (row) => row.engine === 'metro' && row.round === round && row.platform === platform,
  )
  if (
    !stock ||
    createHash('sha256').update(fs.readFileSync(files.metro)).digest('hex') !== stock.sha256
  )
    throw Error('Stock reference does not match the timed build')

  if (round === 1 && platform === 'ios') {
    const scripts = read(files.metro + '.audit')
      .map((r) => r[0])
      .filter((f) => !f.includes('node_modules/') && /\.[jt]sx?$/.test(f))
    fs.writeFileSync(path.join(results, 'corpus.json'), JSON.stringify(scripts, null, 2) + '\n')
  }

  for (const [engine, file] of Object.entries(files)) {
    outputs.set(platform + '-' + engine, file)
    if (engine === 'metro') continue
    const diff = compare(files.metro, file)
    console.log(
      platform,
      engine,
      diff.sharedFiles,
      'shared paths,',
      diff.matchingTargets,
      'shared edges',
    )
    report.comparisons.push({ platform, engine, round, ...diff })
    save()
  }
}
// Outside the timer. Verify the last distinct output for each platform/lane.
const hermesc = path.join(
  root,
  'node_modules/hermes-compiler/hermesc',
  process.platform === 'darwin' ? 'osx-bin' : 'linux64-bin',
  'hermesc',
)
report.registry = {}
for (const [id, file] of outputs) report.registry[id] = require('./registry').inspect(file)
save()
report.bytecode = {}
for (const [id, file] of outputs) {
  if (referenceDir && id.endsWith('-metro')) {
    report.bytecode[id] = previous.bytecode[id]
    save()
    continue
  }
  const log = fs.openSync(file + '.hermes.log', 'w')
  try {
    execFileSync(hermesc, ['-O', '-emit-binary', '-out', file + '.hbc', file], {
      stdio: ['ignore', log, log],
    })
  } finally {
    fs.closeSync(log)
  }
  const bytes = fs.readFileSync(file + '.hbc')
  report.bytecode[id] = {
    bytes: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'),
  }
  if (referenceDir && id.endsWith('-vena')) {
    const output = path.join(project, 'dist', id.split('-')[0] + '.js')
    fs.mkdirSync(path.dirname(output), { recursive: true })
    for (const suffix of ['', '.map', '.hbc']) {
      const temp = output + suffix + '.tmp-' + process.pid
      fs.copyFileSync(file + suffix, temp)
      fs.renameSync(temp, output + suffix)
    }
  }
  console.log(id, bytes.length, 'bytes of HBC')
  save()
}
