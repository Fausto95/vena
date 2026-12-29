import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import fs = require('node:fs')
import http = require('node:http')
import os = require('node:os')
import path = require('node:path')
import { pipeline } from 'node:stream/promises'

import { WebSocket, WebSocketServer } from 'ws'

import { delta } from './dev-worker'
import { buildExpo } from './expo'
import { expoConfig, loadProject } from './project'
import type { Linked } from './types'

type Session = {
  clients: Set<WebSocket>
  schedule(update: boolean): Promise<{ output: string; revisionId: string; reused: number }>
}

class RequestError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message)
  }
}

// Check the authority before serving anything, including status and upgrades.
// The browser sets Host even for requests that carry no Origin header.
function allowed(req: http.IncomingMessage) {
  const { host, origin } = req.headersDistinct
  if (host?.length !== 1 || (origin && origin.length !== 1)) return false
  const match = /^(localhost|127\.0\.0\.1|\[::1\])(?::([1-9]\d{0,4}))?$/i.exec(host[0])
  if (!match || (match[2] && Number(match[2]) !== req.socket.localPort)) return false
  return !origin || /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(origin[0])
}

async function sendFile(res: http.ServerResponse, file: string) {
  // Open before committing headers. A missing output can still return a 500.
  const input = await fs.promises.open(file, 'r')
  try {
    await pipeline(input.createReadStream(), res)
  } finally {
    await input.close()
  }
}

// Only return the public subset of the local configuration. In particular,
// do not serve app.json, process.env or a host supplied by the request.
function manifest(root: string, platform: string, port: number) {
  if (!['ios', 'android'].includes(platform))
    throw new RequestError(400, 'Unsupported Expo platform')
  const config = expoConfig(root)
  const project = loadProject(root, platform)
  const installed = project.expoPackage && project.app(project.expoPackage).version
  const sdkVersion = config.sdkVersion ?? (installed && installed.split('.')[0] + '.0.0')
  if (!sdkVersion) throw Error('No Expo SDK version configured')

  const hostUri = '127.0.0.1:' + port
  const name = config.name ?? path.basename(root)
  const slug = config.slug ?? path.basename(root)
  const url =
    'http://' + hostUri + '/index.bundle?platform=' + platform + '&dev=true&hot=true&minify=false'

  return {
    id: randomUUID(),
    createdAt: new Date().toISOString(),
    runtimeVersion: 'exposdk:' + sdkVersion,
    launchAsset: { key: 'bundle', contentType: 'application/javascript', url },
    assets: [],
    metadata: {},
    extra: {
      expoClient: {
        name,
        slug,
        version: config.version ?? '1.0.0',
        sdkVersion,
        hostUri,
        platforms: ['ios', 'android'],
      },
      expoGo: {
        debuggerHost: hostUri,
        mainModuleName: 'index',
        developer: { tool: 'vena' },
        packagerOpts: { dev: true, minify: false },
      },
      scopeKey: '@anonymous/' + slug,
    },
  }
}

async function serve({
  root,
  port = 8081,
  workers,
  metroConfig,
}: {
  root: string
  port?: number
  workers?: number
  metroConfig?: string
}) {
  root = fs.realpathSync(root)
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vena-serve-'))
  const sessions = new Map<string, Session>()
  const resources = new Map<string, ReadonlyMap<string, string>>()

  function session(url: string) {
    const u = new URL(url, 'http://localhost')
    const platform = u.searchParams.get('platform') || 'ios'
    if (!['ios', 'android'].includes(platform) || !u.pathname.endsWith('.bundle'))
      throw new RequestError(400, 'Unknown bundle')
    const name = u.pathname.slice(1, -7)
    const automatic = name === 'index' || name === '.expo/.virtual-metro-entry'
    if (
      !automatic &&
      (!/^[\w.-]+(?:\/[\w.-]+)*$/.test(name) || name.split('/').some((s) => s.startsWith('.')))
    )
      throw new RequestError(400, 'Invalid entry')
    const key = platform + '/' + name
    if (sessions.has(key)) return sessions.get(key)!

    const output = path.join(tmp, randomUUID() + '.js')
    let graph = new Map<number, Linked>(),
      task: Promise<unknown> = Promise.resolve()
    const incremental = { key: '', packets: new Map() }
    const stableIds = new Map<string, number>(),
      clients = new Set<WebSocket>()
    const send = (type: string, body?: unknown) => {
      for (const socket of clients)
        if (socket.readyState === 1) socket.send(JSON.stringify({ type, body }))
    }

    function schedule(update: boolean) {
      const job = task
        .catch(() => {})
        .then(async () => {
          if (update) send('update-start', { isInitialUpdate: false })
          let next = new Map<number, Linked>()
          try {
            const stats = await buildExpo({
              root,
              entry: automatic ? '' : './' + name,
              localEntryOnly: !automatic,
              platform,
              workers,
              refresh: true,
              output,
              stableIds,
              metroConfig,
              incremental,
              onAssets: (files) => resources.set(key, files),
              onGraph: (ordered) => {
                next = new Map(ordered.map((m) => [m.id, m]))
              },
            })
            const revisionId = randomUUID()
            if (update) send('update', delta(graph, next, root, revisionId))
            graph = next
            return { output, revisionId, reused: stats.profile.reused ?? 0 }
          } catch (error) {
            if (update)
              send('error', {
                type: 'TransformError',
                message: error instanceof Error ? error.message : String(error),
                errors: [],
              })
            throw error
          } finally {
            if (update) send('update-done')
          }
        })
      task = job
      return job
    }
    const state = { clients, schedule }
    sessions.set(key, state)
    return state
  }
  const server = http.createServer(async (req, res) => {
    try {
      if (!allowed(req)) throw new RequestError(403, 'Loopback only')
      if (!req.url?.startsWith('/') || req.url.startsWith('//') || req.url.includes('\\'))
        throw new RequestError(400, 'Invalid URL')
      if (req.url === '/status') return res.end('packager-status:running')
      const request = new URL(req.url, 'http://localhost')
      if (request.pathname === '/' || request.pathname === '/index.exp') {
        const platform = String(
          req.headers['expo-platform'] ?? request.searchParams.get('platform') ?? 'ios',
        )
        const address = server.address()
        if (!address || typeof address === 'string') throw Error('No development port')
        const body = JSON.stringify(manifest(root, platform, address.port))
        res.writeHead(200, {
          'Content-Type': 'application/expo+json',
          'Expo-Protocol-Version': '0',
          'Expo-SFV-Version': '0',
          'Cache-Control': 'no-store',
        })
        return res.end(body)
      }
      if (req.url.startsWith('/assets/')) {
        const asset = new URL(req.url, 'http://localhost')
        const platform = asset.searchParams.get('platform') || 'ios'
        let pathname: string
        try {
          pathname = decodeURIComponent(asset.pathname)
        } catch {
          throw new RequestError(400, 'Invalid asset URL')
        }
        for (const [key, files] of resources) {
          if (!key.startsWith(platform + '/')) continue
          const source = files.get(pathname)
          if (!source) continue
          await sendFile(res, source)
          return
        }
        res.writeHead(404)
        return res.end('Unknown asset')
      }

      const map = req.url.split('?')[0].endsWith('.map')
      const state = session(req.url.replace(/\.map(?=\?|$)/, '.bundle'))
      const { output, revisionId, reused } = await state.schedule(false)
      res.setHeader('Content-Type', map ? 'application/json' : 'application/javascript')
      res.setHeader('X-Metro-Delta-ID', revisionId)
      res.setHeader('X-Vena-Reused', String(reused))
      await sendFile(res, output + (map ? '.map' : ''))
    } catch (error) {
      if (res.destroyed) return
      if (res.headersSent) return res.destroy()
      res.removeHeader('X-Metro-Delta-ID')
      res.removeHeader('X-Vena-Reused')
      const message = error instanceof Error ? error.message : String(error)
      if (error instanceof RequestError) {
        res.writeHead(error.status, { 'Content-Type': 'text/plain' })
        return res.end(message)
      }
      res.writeHead(500, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ type: 'TransformError', message, errors: [] }))
    }
  })
  const wss = new WebSocketServer({
    server,
    path: '/hot',
    verifyClient: (
      info: { req: http.IncomingMessage },
      accept: (ok: boolean, status?: number) => void,
    ) => accept(allowed(info.req), 403),
  })
  wss.on('connection', (socket) => {
    socket.on('message', (raw) => {
      try {
        const message = JSON.parse(raw.toString())
        if (message.type !== 'register-entrypoints') return
        for (const entry of message.entryPoints) session(entry).clients.add(socket)
        socket.send(JSON.stringify({ type: 'bundle-registered' }))
      } catch (error) {
        socket.send(
          JSON.stringify({
            type: 'error',
            body: { message: error instanceof Error ? error.message : String(error) },
          }),
        )
      }
    })
    socket.on('close', () => {
      for (const s of sessions.values()) s.clients.delete(socket)
    })
  })
  let timer: NodeJS.Timeout | undefined
  const watcher = fs.watch(root, { recursive: true }, (_, file) => {
    if (!file || /^(?:node_modules|\.git|\.vena|dist)\//.test(file)) return
    clearTimeout(timer)
    timer = setTimeout(() => {
      for (const s of sessions.values()) if (s.clients.size) s.schedule(true).catch(() => {})
    }, 60)
  })
  server.on('close', () => {
    clearTimeout(timer)
    watcher.close()
    wss.close()
    fs.rmSync(tmp, { recursive: true, force: true })
  })
  server.listen(port, '127.0.0.1')
  await once(server, 'listening')
  return server
}

export { serve }
