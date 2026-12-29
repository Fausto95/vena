'use strict'
// A compiler corpus, independent of the private hybrid mobile application.
// Parse factory bodies without evaluating any app or plugin-authored code.
const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { compileFunction } = require('node:vm')
const { createHash } = require('node:crypto')
const { transform } = require('../build/src/compiler')
const { TraceMap, decodedMappings } = require('@jridgewell/trace-mapping')
const root = path.resolve(__dirname, '../.bench/expensify')
const workletsRoot = path.resolve(root, '../expensify-tools')
const git = (...args) =>
  execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 8 << 20 }).trim()
const revision = git('rev-parse', 'HEAD')
// The app imports the render debugger and proxy settings from outside src/.
const paths = ['index.js', 'src', 'modules', 'assets', 'wdyr.ts', 'config/proxyConfig.ts']
const files = git('ls-files', '-z', '--', ...paths)
  .split('\0')
  .filter((f) => /\.[cm]?[jt]sx?$/.test(f) && !f.endsWith('.d.ts'))
if (!files.includes('index.js') || git('status', '--porcelain', '--', ...paths))
  throw Error('Expected clean Expensify sources')
const worklets = require(
  path.join(workletsRoot, 'node_modules/react-native-worklets/package.json'),
).version
if (worklets !== require(path.join(root, 'package.json')).dependencies['react-native-worklets'])
  throw Error('Run npm run setup:expensify')
const importForwarding = {
  moduleNames: ['expensify-common', 'expensify-common/utils', 'html-entities'],
  relativePaths: ['@expensify/react-native-live-markdown'],
}
// Resolve the public source tree from index.js. Third-party packages are
// explicit leaves. Use Re.Pack's TS path aliases and native file variants.
function sourceGraph(platform, modules) {
  const extensions = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs']
  const resolver = new (require('oxc-resolver').ResolverFactory)({
    extensions: ['.' + platform, '.native', '']
      .flatMap((suffix) => extensions.map((ext) => suffix + ext))
      .concat('.json'),
    tsconfig: { configFile: path.join(root, 'tsconfig.json'), references: 'auto' },
  })
  const paths = fs.readFileSync(path.join(root, 'tsconfig.json'), 'utf8')
  const aliases = new Set([...paths.matchAll(/"([^"]+)\/\*"\s*:/g)].map((m) => m[1]))
  const pending = new Set(['index.js'])
  const graph = new Map()
  const packages = new Set()
  const resources = new Set()
  const errors = []
  let slots = 0,
    generated = 0
  for (const name of pending) {
    const row = modules.get(name)
    if (!row) {
      errors.push({ file: name, error: 'Missing compiled module' })
      continue
    }
    const { file, deps } = row
    const dir = path.dirname(path.join(root, file))
    const local = []
    if (name !== file) generated++
    for (const spec of deps) {
      let target
      if (spec.startsWith('react-native-worklets/.worklets/')) target = spec
      else if (spec.startsWith('.') || aliases.has(spec.split('/')[0])) {
        const res = resolver.sync(dir, spec)
        if (!res.path) {
          errors.push({ file, error: 'Unresolved ' + spec })
          continue
        }
        target = path.relative(root, res.path)
        if (!/\.[cm]?[jt]sx?$/.test(target)) {
          resources.add(target)
          continue
        }
      } else {
        packages.add(spec)
        continue
      }
      local.push(target)
      pending.add(target)
      slots++
    }
    graph.set(name, local)
  }
  const order = require('../build/src/native').order(graph, 'index.js')
  if (!order.includes('src/App.tsx') || order.length !== graph.size)
    throw Error('Incomplete entry traversal')
  return {
    reachable: order.length,
    generated,
    slots,
    resources: resources.size,
    externalSpecifiers: packages.size,
    digest: createHash('sha256')
      .update(JSON.stringify(order.map((f) => [f, graph.get(f)])))
      .digest('hex'),
    errors,
  }
}

const report = { revision, worklets, files: files.length, targets: {} }
function verify(code, file) {
  compileFunction(
    code,
    ['global', 'require', '_importDefault', '_importAll', 'module', 'exports', '_vDeps'],
    { filename: file },
  )
}
for (const platform of ['ios', 'android']) {
  const digest = createHash('sha256')
  const r = (report.targets[platform] = {
    parsed: 0,
    mapped: 0,
    markerOrEmpty: 0,
    slots: 0,
    memoized: 0,
    factories: 0,
    errors: [],
  })
  const modules = new Map()
  const start = performance.now()
  const opts = { root, platform, workletsRoot, importForwarding, bundle: true, maps: true }
  for (const file of files) {
    try {
      const filename = path.join(root, file)
      const source = fs.readFileSync(filename, 'utf8')
      const result = transform(source, filename, opts)
      verify(result.code, file)
      modules.set(file, { file, deps: result.deps })
      r.parsed++
      if (!result.map || result.map.sourcesContent?.[0] !== source)
        throw Error('Missing original source')
      if (decodedMappings(new TraceMap(result.map)).some((line) => line.length)) r.mapped++
      else {
        const body = result.code.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '').trim()
        if (
          body &&
          body !== '"use strict";Object.defineProperty(exports,"__esModule",{value:true});'
        )
          throw Error('Missing mappings for emitted statements')
        r.markerOrEmpty++
      }
      for (const gen of result.files ?? []) {
        const child = transform(
          gen.content,
          path.join(
            workletsRoot,
            'node_modules/react-native-worklets/.worklets',
            path.basename(gen.path),
          ),
          opts,
        )
        verify(child.code, gen.path)
        const id = 'react-native-worklets/.worklets/' + path.basename(gen.path)
        const previous = modules.get(id)
        if (previous && JSON.stringify(previous.deps) !== JSON.stringify(child.deps))
          throw Error('Conflicting Worklets dependency table')
        modules.set(id, { file, deps: child.deps })
        r.factories++
      }
      digest.update(JSON.stringify([file, result.code, result.deps]))
      r.slots += result.deps.length
      r.memoized += Number(result.deps.includes('react/compiler-runtime'))
    } catch (e) {
      r.errors.push({ file, error: e.message.replaceAll(root, '<app>').slice(0, 240) })
      process.exitCode = 1
    }
  }
  r.graph = sourceGraph(platform, modules)
  if (r.graph.errors.length) process.exitCode = 1
  r.elapsedWithChecksMs = Math.round(performance.now() - start)
  r.digest = digest.digest('hex')
  console.log(platform, { ...r, errors: r.errors.length }, r.errors.slice(0, 3))
}
fs.mkdirSync(path.join(__dirname, 'results'), { recursive: true })
fs.writeFileSync(
  path.join(__dirname, 'results/expensify.json'),
  JSON.stringify(report, null, 2) + '\n',
)
