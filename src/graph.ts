import fs = require('node:fs')
import os = require('node:os')
import path = require('node:path')
import { Worker } from 'node:worker_threads'

import { contextModule } from './context'
import native = require('./native')
import { type Project, publicEnvironment } from './project'
import { resolver } from './resolver'
import type { BuildOptions, Packet, Linked, Profile } from './types'

type PoolWorker = Worker & { load: number }

async function build(opts: BuildOptions, project: Project) {
  const {
    root,
    platform,
    entry,
    workers = Math.min(8, os.availableParallelism()),
    refresh = false,
    minify = false,
  } = opts

  const { expo, expensify, reactCompiler, worklets, routerRoot } = project
  const { find, asset, assets, virtualRoot, packages, aliasRoot } = resolver(
    root,
    platform,
    project,
    refresh,
    !!(opts.snapshot || opts.onGraph),
  )

  const entryFile = entry
  const queue = [entryFile],
    pending = new Set(queue),
    idle: PoolWorker[] = [],
    pool: PoolWorker[] = []
  const publicEnv = expo ? publicEnvironment(root, refresh) : {}
  // Only a live development session has a transform cache. Always resolve
  // its edges again so file creation, deletion and redirection take effect.
  const cache = refresh && !project.transformer && !project.metro ? opts.incremental : undefined
  const stamps = new Map<string, string>()
  if (cache) {
    const key = JSON.stringify([
      root,
      platform,
      expo,
      reactCompiler,
      worklets,
      routerRoot,
      publicEnv,
      project.settings,
      project.legacyViews,
      minify,
      !!opts.onGraph,
    ])
    if (cache.key !== key) cache.packets.clear()
    cache.key = key
  }
  const reusing = !!cache?.packets.size
  const origins = new Map<string, string>()
  const checkOrigins = new Map<string, Set<string>>()
  const virtual = new Map<string, string>(),
    edges = new Map<string, (string | null)[]>(),
    modules = new Map<string, Packet>()

  const profile: Profile = {
    stages: {},
    resolveMs: 0,
    readWorkerMs: 0,
    transformWorkerMs: 0,
    byBackend: {},
    reactCompiler: 0,
    memoizedModules: 0,
  }
  const start = performance.now()
  let done = false,
    termination

  try {
    await new Promise<void>((resolve, reject) => {
      const stop = (e: unknown) => {
        done = true
        reject(e)
      }

      function collect(m: Packet | { file: string; error: string }, reused = false) {
        if (done) return
        if ('error' in m) throw Error(m.file + '\n' + m.error)
        const t = performance.now()
        const { file } = m
        if (cache && !reused && stamps.has(file) && !m.files?.length) {
          cache.packets.set(file, { stamp: stamps.get(file)!, packet: { ...m } })
        }
        if (reused) profile.reused = (profile.reused ?? 0) + 1

        for (const [k, v] of Object.entries(m.timing ?? {}))
          profile.stages[k] = (profile.stages[k] ?? 0) + v
        profile.readWorkerMs += m.read ?? 0
        profile.transformWorkerMs += m.ms ?? 0
        profile.reactCompiler += +!!m.rc
        if (m.rc && m.deps.includes('react/compiler-runtime')) profile.memoizedModules++
        const group = (profile.byBackend[m.backend] ??= { count: 0, workerMs: 0 })
        group.count++
        group.workerMs += m.ms ?? 0

        for (const gen of m.files ?? []) {
          const id = virtualRoot + path.basename(gen.path)
          // Identical factories can originate at several locations. Compare the
          // executable parts, independent of the order jobs finish in.
          gen.content = gen.content.replace(/^\/\/# workletSourceMap=\S+$/m, '')
          if (virtual.has(id) && virtual.get(id) !== gen.content)
            throw Error('Conflicting generated worklet ' + id)
          virtual.set(id, gen.content)
          if (!origins.has(id)) origins.set(id, file)
          else if (origins.get(id) !== file) {
            if (!checkOrigins.has(id)) checkOrigins.set(id, new Set())
            checkOrigins.get(id)!.add(file)
          }
        }

        if (m.files?.length) m.files = undefined
        modules.set(file, m)

        const targets = m.deps.map((s, i) => {
          if (s.startsWith('vena:context:')) {
            const context = contextModule(file, s, root, routerRoot, platform)
            virtual.set(context.file, context.code)
            return context.file
          }
          return find(origins.get(file) ?? file, s, m.esm?.[i], m.optional?.[i])
        })
        // A weak reference gets a slot but must not pull a module into the bundle.
        const strong = m.weak ? targets.filter((_, i) => !m.weak![i]) : targets
        if (m.weak) m.targets = targets
        edges.set(file, strong)
        for (const target of strong)
          if (target && !pending.has(target)) {
            pending.add(target)
            queue.push(target)
          }
        profile.resolveMs += performance.now() - t
      }

      function pump() {
        while (!done && idle.length && queue.length) {
          const length = queue.length
          const batch = []
          const limit = Math.min(8, Math.ceil(length / (workers * 3)))
          while (queue.length && batch.length < limit) {
            const file = queue.shift()!
            if (assets.has(file)) {
              batch.push({ file, assets: asset(file) })
              continue
            }
            if (file.startsWith(virtualRoot) && !virtual.has(file))
              throw Error('Missing generated worklet ' + file)
            if (cache && !virtual.has(file)) {
              const stat = fs.statSync(file, { bigint: true })
              const stamp = [stat.ino, stat.ctimeNs, stat.mtimeNs, stat.size].join('/')
              const previous = cache.packets.get(file)
              if (previous?.stamp === stamp) {
                collect({ ...previous.packet, read: 0, ms: 0, timing: undefined }, true)
                continue
              }
              cache.packets.delete(file)
              stamps.set(file, stamp)
            }
            batch.push({ file, virtual: virtual.get(file) })
          }
          // Queue a second batch while the first is running to hide IPC
          // round trips. Leave short queues available for idle workers.
          if (batch.length) {
            const w = idle.pop()!
            w.postMessage(batch)
            if (++w.load === 1 && length > workers * 12) idle.unshift(w)
          }
        }
        if (!queue.length && pending.size === modules.size) {
          done = true
          resolve()
        }
      }

      const poolSize = reusing ? Math.min(workers, 2) : workers
      for (let i = 0; i < poolSize; i++) {
        const worker = new Worker(require.resolve('./worker'), {
          workerData: {
            root,
            aliasRoot,
            platform,
            refresh,
            minify,
            bundle: true,
            bytes: !opts.onGraph,
            audit: !!(opts.audit || opts.snapshot),
            expo,
            reactCompiler,
            legacyViews: project.legacyViews,
            transformer: project.transformer,
            worklets,
            routerRoot,
            publicEnv,
            ...(expensify
              ? {
                  app: 'expensify',
                  importForwarding: {
                    moduleNames: ['expensify-common', 'expensify-common/utils', 'html-entities'],
                    relativePaths: ['@expensify/react-native-live-markdown'],
                  },
                }
              : {}),
          },
        }) as PoolWorker
        worker.load = 0
        pool.push(worker)
        idle.push(worker)
        worker.on('error', stop)
        worker.on('exit', (code) => {
          if (!done || code > 1) stop(Error('Worker exited early ' + code))
        })
        worker.on('message', (batch) => {
          try {
            if (--worker.load === 1 || !idle.includes(worker)) idle.push(worker)
            for (const m of batch) collect(m)
            pump()
          } catch (e) {
            stop(e)
          }
        })
      }
      pump()
    })
  } finally {
    done = true
    termination = Promise.all(pool.map((w) => w.terminate()))
    if (pending.size !== modules.size) await termination
  }

  // Sharing a hash must also preserve the meaning of forwarded imports.
  for (const [id, owners] of checkOrigins) {
    const m = modules.get(id)
    if (!m) continue
    for (const owner of owners) {
      for (const [i, spec] of m.deps.entries()) {
        if (find(owner, spec, m.esm?.[i], m.optional?.[i]) !== (m.targets ?? edges.get(id)!)[i])
          throw Error('Ambiguous forwarded import ' + spec + ' in ' + id)
      }
    }
  }
  if (cache)
    for (const file of cache.packets.keys()) if (!modules.has(file)) cache.packets.delete(file)
  profile.graphMs = performance.now() - start
  const files = native.order(edges, entryFile)
  let next = 0

  function assign(file: string) {
    if (!opts.stableIds) return next++
    if (!opts.stableIds.has(file)) opts.stableIds.set(file, opts.stableIds.size)
    return opts.stableIds.get(file)!
  }

  const names = new Map(
    files.map((file) => [
      file,
      file.startsWith(virtualRoot)
        ? Number(path.parse(file).name)
        : /\/react-native-worklets\/(?:src|lib\/module)\/index\.[jt]s$/.test(file)
          ? -2
          : assign(file),
    ]),
  )
  if (new Set(names.values()).size !== names.size) throw Error('Duplicate module identifier')

  const ordered = files.map((file) => {
    const mod = modules.get(file) as Linked
    mod.id = names.get(file)!
    mod.targets ??= edges.get(file)!
    mod.table = mod.targets.map((target, i) => {
      if (!target) return null
      const id = names.get(target)
      if (id === undefined && !mod.weak?.[i]) throw Error('Missing strong dependency ' + target)
      return id ?? null
    })
    return mod
  })

  profile.worklets = files.filter((f) => f.startsWith(virtualRoot)).length
  const inputs = [...packages]
    .filter(([, v]) => v)
    .map(([k]) => k)
    .concat([...assets.values()].flat())
  await termination
  profile.orderAndCleanupMs = performance.now() - start - profile.graphMs
  return { ordered, profile, inputs, assets }
}

export { build }
