// Opt-in for deterministic, single-root applications. Validate the output pair,
// source files, owning directories and config inputs before skipping all work.
// The graph is retained separately from the fast-path stamp list.
import { createHash, randomUUID } from 'node:crypto'
import fs = require('node:fs')
import path = require('node:path')

import type { BuildOptions, Stats, AuditRow } from './types'

type Index = { version: number; files: [string, string | null][]; result: Stats }

function hash(value: string) {
  return createHash('sha256').update(value).digest('hex')
}

function stamp(file: string) {
  const stat = fs.statSync(file, { throwIfNoEntry: false })
  return stat ? [stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs].join('/') : null
}

function write(file: string, value: unknown) {
  const tmp = file + '.' + randomUUID() + '.tmp'
  fs.writeFileSync(tmp, JSON.stringify(value))
  fs.renameSync(tmp, file)
}

function read(file: string): Index | null {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT' || e instanceof SyntaxError) return null
    throw e
  }
}

function snapshot(opts: BuildOptions) {
  const { root, output, entry, platform, engine, minify } = opts
  const env = Object.keys(process.env)
    .sort()
    .map((k) => [k, process.env[k]])
  const key = hash(
    JSON.stringify([
      root,
      output,
      entry,
      platform,
      engine,
      minify,
      !!opts.refresh,
      process.version,
      env,
    ]),
  )
  const folder = path.join(root, '.vena', key)
  fs.mkdirSync(folder, { recursive: true })
  const indexFile = path.join(folder, 'index.json')
  const graphFile = path.join(folder, 'graph.json')
  const old = read(indexFile)
  return {
    restore() {
      if (old?.version !== 2 || !Array.isArray(old.files)) return null
      for (const [file, expected] of old.files) if (stamp(file) !== expected) return null
      return { ...old.result, restored: true }
    },
    save(records: AuditRow[], result: Stats, prelude: string[]) {
      const files = new Set([output, output + '.map', graphFile, ...prelude])
      for (const name of fs.readdirSync(__dirname))
        if (name.endsWith('.js')) files.add(path.join(__dirname, name))
      files.add(require.resolve('../vena.node'))
      files.add(require.resolve('../../package-lock.json'))
      const runtime = path.resolve(__dirname, '../../node_modules/@oxc-project/runtime') + path.sep
      const directories = new Set([root])
      for (const [relative] of records) {
        const file = path.resolve(root, relative)
        // Virtual worklets come exclusively from the tracked source files.
        if (/^node_modules\/react-native-worklets\/\.worklets\/\d+\.js$/.test(relative)) continue
        if (file.startsWith(runtime)) {
          files.add(file)
          continue
        }
        if (!file.startsWith(root + path.sep) || !fs.existsSync(file))
          return { ...result, restored: false, snapshotSaved: false }
        files.add(file)
        let dir = path.dirname(file)
        while (dir !== root && !directories.has(dir)) {
          directories.add(dir)
          dir = path.dirname(dir)
        }
      }
      for (const dir of directories) {
        files.add(dir)
        const pkg = path.join(dir, 'package.json')
        if (fs.existsSync(pkg)) files.add(pkg)
      }
      for (const name of fs.readdirSync(root)) {
        if (
          /^(\.env|metro\.config|vena\.config|app\.|jsconfig|tsconfig|package|yarn\.lock|pnpm-lock|bun\.lock)/.test(
            name,
          )
        )
          files.add(path.join(root, name))
      }
      write(graphFile, records)
      const stats = { ...result, restored: false, snapshotSaved: true }
      write(indexFile, {
        version: 2,
        files: Array.from(files, (file) => [file, stamp(file)]),
        result: stats,
      })
      return stats
    },
  }
}

export { snapshot }
