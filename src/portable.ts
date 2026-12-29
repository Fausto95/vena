import { createHash, randomUUID } from 'node:crypto'
import fs = require('node:fs')
import path = require('node:path')

import { ResolverFactory } from 'oxc-resolver'

import { transform } from './compiler'
import native = require('./native')
import type { Artifact, BuildOptions } from './types'

type CachedModule = { artifact: Artifact; digest: string; targets: string[] }

function hash(content: string | Buffer) {
  return createHash('sha256').update(content).digest('hex')
}

function atomic(file: string, data: string | Buffer) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const temp = file + '.' + randomUUID() + '.tmp'
  fs.writeFileSync(temp, data)
  fs.renameSync(temp, file)
}

function fingerprint(root: string, files: string[]) {
  const hasher = createHash('sha256')
  for (const name of files) {
    const file = path.resolve(root, name)
    hasher.update(file)
    if (fs.existsSync(file)) hasher.update(fs.readFileSync(file))
  }
  return hasher.digest('hex')
}

function resolver(platform: string) {
  const extensions = ['.js', '.jsx', '.ts', '.tsx', '.mjs', '.cjs', '.json']
  return new ResolverFactory({
    extensions: extensions.flatMap((ext) => ['.' + platform + ext, '.native' + ext, ext]),
    conditionNames: ['react-native', 'require', 'default'],
    mainFields: ['react-native', 'browser', 'main'],
    aliasFields: ['react-native', 'browser'],
    symlinks: true,
  })
}

// Install the record before calling a factory so a circular require sees the
// current partial exports. Remove it again on failure so a later call may retry.
const runtime =
  '(function(){const f=[],c=[];function d(i,fn,t){f[i]=[fn,t]}function r(i){if(c[i])return c[i].exports;const m=c[i]={exports:{}},[fn,t]=f[i];try{fn.call(m.exports,m,m.exports,k=>{if(!Object.prototype.hasOwnProperty.call(t,k))throw Error("Unknown dependency "+k);return r(t[k])});return m.exports}catch(e){delete c[i];throw e}}\n'

function buildPortable(opts: BuildOptions) {
  const { root, entry, platform, output, maps = true, nativeOnly = false, cache = true } = opts
  const main = path.resolve(root, entry)
  const base = path.join(root, '.vena')
  const indexFile = path.join(
    base,
    hash(JSON.stringify([main, platform, maps, nativeOnly])) + '.json',
  )
  const abi = fingerprint(root, [
    'package.json',
    'package-lock.json',
    'pnpm-lock.yaml',
    'yarn.lock',
    'bun.lock',
    __filename,
    require.resolve('./compiler'),
    require.resolve('./modules'),
    require.resolve('./source'),
    require.resolve('./lingui'),
    require.resolve('./maps'),
    require.resolve('./flow'),
    require.resolve('./platform'),
    require.resolve('./codegen'),
    require.resolve('./native'),
    require.resolve('../vena.node'),
    path.join(__dirname, '../../package-lock.json'),
  ])
  let previous = new Map<string, CachedModule>()
  if (cache) {
    try {
      const index = JSON.parse(fs.readFileSync(indexFile, 'utf8'))
      if (index.abi === abi) previous = new Map(index.modules)
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT' && !(e instanceof SyntaxError)) throw e
    }
  }
  const modules = new Map<string, CachedModule>(),
    edges = new Map<string, string[]>(),
    queue = new Set([main])
  const virtual = new Map<string, string>(),
    origins = new Map<string, string>()
  const resolve = resolver(platform)
  const stats = {
    modules: 0,
    hits: 0,
    blood: 0,
    oxc: 0,
    flow: 0,
    worklets: 0,
    json: 0,
    asset: 0,
    refresh: 0,
    relinked: 0,
  }
  for (const file of queue) {
    const source = virtual.get(file) ?? fs.readFileSync(file, 'utf8')
    const digest = hash(source)
    const old = previous.get(file)
    let artifact: Artifact
    if (old?.digest === digest && old.artifact?.code != null && Array.isArray(old.artifact.deps)) {
      artifact = old.artifact
      stats.hits++
    } else {
      artifact = transform(source, file, { root, maps, nativeOnly, platform })
    }
    for (const generated of artifact.files ?? []) {
      const id = path.join(root, 'node_modules', generated.path)
      virtual.set(id, generated.content)
      origins.set(id, file)
    }
    stats[artifact.backend]++

    // Always re-resolve to catch new platform variants, changed package exports
    // and removed files, including changes outside the original graph.
    const targets = artifact.deps.map((spec) => {
      const generated = path.join(root, 'node_modules', spec)
      if (virtual.has(generated)) {
        queue.add(generated)
        return generated
      }
      const result = resolve.sync(path.dirname(origins.get(file) ?? file), spec)
      if (!result.path) throw Error(file + ': cannot resolve ' + spec + ' (' + result.error + ')')
      queue.add(result.path)
      return result.path
    })
    if (old && JSON.stringify(old.targets) !== JSON.stringify(targets)) stats.relinked++
    modules.set(file, { digest, artifact, targets })
    edges.set(file, targets)
  }
  const order = native.order(edges, main)
  const ids = new Map(order.map((file, i) => [file, i]))
  stats.modules = order.length
  const sections: { offset: { line: number; column: number }; map: Artifact['map'] }[] = []
  let line = 1
  const factories = order.map((file) => {
    const {
      artifact: { code, deps, map },
      targets,
    } = modules.get(file)!
    if (maps) sections.push({ offset: { line: line + 1, column: 0 }, map })
    line += 3 + (code.match(/\r\n?|\n|\u2028|\u2029/g) || []).length
    return { code, table: Object.fromEntries(deps.map((name, i) => [name, ids.get(targets[i])!])) }
  })
  let bundle = runtime + native.link(factories) + 'return r(0)})();\n'
  if (maps) {
    const name = path.basename(output)
    atomic(output + '.map', JSON.stringify({ version: 3, file: name, sections }))
    bundle += '//# sourceMappingURL=' + encodeURIComponent(name) + '.map\n'
  }
  atomic(output, bundle)
  if (cache && (stats.hits !== modules.size || stats.relinked || previous.size !== modules.size))
    atomic(indexFile, JSON.stringify({ abi, modules: [...modules] }))
  return { ...stats, bytes: Buffer.byteLength(bundle) }
}

function watchPortable(options: BuildOptions, log = console.log) {
  const build = () => {
    try {
      log(buildPortable(options))
    } catch (e) {
      console.error(e instanceof Error ? e.message : e)
    }
  }
  build()
  let timer: NodeJS.Timeout | undefined
  const output = path.resolve(options.output)
  return fs.watch(options.root, { recursive: true }, (_, file) => {
    if (
      !file ||
      file.startsWith('.vena/') ||
      file.startsWith('.git/') ||
      path.resolve(options.root, file).startsWith(output) ||
      file.endsWith('.tmp')
    )
      return
    clearTimeout(timer)
    timer = setTimeout(build, 50)
  })
}

export { buildPortable, watchPortable, atomic, hash, fingerprint }
