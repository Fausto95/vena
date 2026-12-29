import { createHash, hash } from 'node:crypto'
import fs = require('node:fs')
import path = require('node:path')
import { promisify } from 'node:util'

import { build } from './graph'
import { configure } from './metro'
import { loadProject, type Project } from './project'
import native = require('./native')
import type { BuildOptions, Stats, AuditRow } from './types'

const writeBuffer = promisify(fs.writeFile)
const writeVector = promisify(fs.writev)

async function writeFile(file: string, data: string | Buffer) {
  // Submit the actual buffer to libuv before synchronous hashing starts.
  // An asynchronous open would defer the write until the next event-loop turn.
  const fd = fs.openSync(file, 'w')
  try {
    await writeBuffer(fd, data)
  } finally {
    fs.closeSync(fd)
  }
}

const digest = (s: string | Uint8Array) => hash('sha256', s)

// The section payloads are already UTF-8 bytes from the workers. Pass them
// directly to the OS, avoiding two full-size copies of the indexed map.
async function writeMap(file: string, parts: Uint8Array[]) {
  const fd = fs.openSync(file, 'w')
  try {
    let remaining = parts
    while (remaining.length) {
      let { bytesWritten } = await writeVector(fd, remaining)
      if (!bytesWritten) throw Error('Could not write source map ' + file)
      let i = 0
      while (i < remaining.length && bytesWritten >= remaining[i].length)
        bytesWritten -= remaining[i++].length
      if (i === remaining.length) return
      remaining = remaining.slice(i)
      if (bytesWritten) remaining[0] = remaining[0].subarray(bytesWritten)
    }
  } finally {
    fs.closeSync(fd)
  }
}

const lines = (s: string) => s.match(/\r\n?|\n|\u2028|\u2029/g)?.length ?? 0

function prelude(project: Project, inputs: string[], refresh?: boolean) {
  let output =
    'var __DEV__=' +
    !!refresh +
    ',__METRO_GLOBAL_PREFIX__="",__BUNDLE_START_TIME__=Date.now(),global=globalThis,process=globalThis.process||{};\nprocess.env=process.env||{};process.env.NODE_ENV="' +
    (refresh ? 'development' : 'production') +
    '";\n'
  for (const file of [
    'metro-runtime/src/polyfills/require.js',
    '@react-native/js-polyfills/console.js',
    '@react-native/js-polyfills/error-guard.js',
    'react-native-worklets/bundleMode/polyfills/prepareBundleMode.js',
  ]) {
    if (file.startsWith('react-native-worklets') && !project.worklets) continue
    const absolute = project.runtimeFile(file)
    if (!absolute) {
      if (file.startsWith('metro-runtime'))
        throw Error(
          'Missing metro-runtime for ' + project.root + '. Install the app dependencies first.',
        )
      continue
    }
    inputs.push(absolute)
    let code = fs.readFileSync(absolute, 'utf8')
    if (code.includes('@flow')) code = require('./flow').lowerFlow(absolute, code).code
    if (file.endsWith('prepareBundleMode.js'))
      code = code.replace(
        '_WORKLETS_BUNDLE_MODE_ENABLED = false',
        '_WORKLETS_BUNDLE_MODE_ENABLED = true',
      )
    output += '(function(global){\n' + code + '\n})(globalThis);\n'
  }
  return output
}

async function buildExpo(opts: BuildOptions): Promise<Stats> {
  const { root, output, audit, refresh } = opts
  const project = loadProject(root, opts.platform)
  await configure(project, opts.metroConfig)
  const entry = project.entry(opts.entry)
  if (opts.localEntryOnly && !entry.startsWith(root + path.sep)) throw Error('Missing local entry')
  if ([output, output + '.map', opts.mapOutput].includes(entry))
    throw Error('Bundle and map outputs must differ from the input')
  opts = { ...opts, entry }
  const snapshot =
    opts.snapshot &&
    !project.metro &&
    !project.transformer &&
    !opts.assetsDest &&
    !opts.onAssets &&
    !opts.onGraph
      ? (require('./snapshot') as typeof import('./snapshot')).snapshot(opts)
      : null
  const cached = snapshot?.restore()
  if (cached) return cached

  const extra: string[] = []
  const [{ ordered, inputs, profile, assets }, prefix] = await Promise.all([
    build(opts, project),
    Promise.resolve().then(() => prelude(project, extra, refresh)),
  ])
  inputs.push(...extra)

  if (opts.assetsDest || opts.onAssets) {
    const { resources, copyResources } = require('./resources') as typeof import('./resources')
    const files = resources(root, assets)
    if (opts.assetsDest) copyResources(project, opts.platform, files, opts.assetsDest)
    opts.onAssets?.(files)
  }

  const t = performance.now()
  let offset = lines(prefix)
  const sections: Uint8Array[] = [],
    records: AuditRow[] = [],
    ids = new Map<string, number>()
  const base = root + path.sep
  const rel = (f: string | null) =>
    f && (f.startsWith(base) ? f.slice(base.length) : path.relative(root, f))
  const endSection = Buffer.from('}')
  let edges = 0

  for (const m of ordered) {
    const file = rel(m.file)!
    ids.set(file, m.id)
    edges += m.deps.length
    if (m.map)
      sections.push(
        Buffer.from(
          (sections.length ? ',' : '') +
            '{"offset":{"line":' +
            (offset + 1) +
            ',"column":0},"map":',
        ),
        m.map,
        endSection,
      )
    offset += 3 + m.lines
    if (audit || snapshot)
      records.push([file, m.digest ?? digest(m.code), m.deps.map((d, i) => [d, rel(m.targets[i])])])
  }

  let startup = ''
  for (const file of [
    ...[
      'react-native/src/setup-env.js',
      'react-native/Libraries/Core/InitializeCore.js',
      'expo/build/winter/index.js',
      '@expo/metro-runtime/build/index.js',
    ]
      .filter((f) => !f.includes('InitializeCore') || (!project.bluesky && !project.expensify))
      .map((f) => project.runtimeFile(f))
      .filter((f): f is string => !!f)
      .map((f) => rel(fs.realpathSync(f))!),
    rel(ordered[0].file)!,
  ]) {
    if (ids.has(file)) startup += '__r(' + ids.get(file) + ');\n'
  }

  const map = [Buffer.from('{"version":3,"sections":['), ...sections, Buffer.from(']}')]
  const code = native.link(ordered, true, true, prefix, startup)
  profile.serializeMs = performance.now() - t
  const write = performance.now()

  // Start filesystem writes before hashing. Keep buffers alive and wait for
  // all writes before reporting or recording a snapshot.
  const writes = [writeMap(output + '.map', map), writeFile(output, code)]
  if (audit) writes.push(writeFile(audit, JSON.stringify(records)))
  const sha256 = digest(code)
  const mapHash = createHash('sha256')
  for (const part of map) mapHash.update(part)
  const mapDigest = mapHash.digest('hex')
  await Promise.all(writes)

  const summary = {
    modules: ordered.length,
    edges,
    bytes: Buffer.byteLength(code),
    sha256,
    map: mapDigest,
    blood: profile.byBackend.blood?.count || 0,
    profile,
  }
  profile.writeAndHashMs = performance.now() - write
  if (opts.onGraph) opts.onGraph(ordered)
  return snapshot ? snapshot.save(records, summary, inputs) : summary
}

export { buildExpo }
