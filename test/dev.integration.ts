// Uses only a temporary application with the benchmark's installed packages.
import assert = require('node:assert/strict')
import { once } from 'node:events'
import fs = require('node:fs')
import http = require('node:http')
import os = require('node:os')
import path = require('node:path')
import { test } from 'node:test'

import WebSocket = require('ws')

import { transform } from '../src/compiler'
import { serve } from '../src/dev'

const modules = path.resolve(__dirname, '../../.bench/bluesky/node_modules')
const available = fs.existsSync(path.join(modules, 'react-native-worklets/plugin-oxc'))

test(
  'worklets compile with closure metadata and can run on a second JS context',
  { skip: !available },
  () => {
    const root = path.dirname(modules)
    const { code, backend, files } = transform(
      "const count = 4; export function compute(x: number) {'worklet'; return x+count}",
      path.join(root, 'demo.ts'),
      { root },
    )
    assert.equal(backend, 'worklets')
    assert.ok(files)
    const vm = require('node:vm')
    const generated = transform(files[0].content, path.join(root, 'node_modules', files[0].path), {
      root,
    })
    const make = () => {
      const exports: Record<string, any> = {}
      vm.runInNewContext(generated.code, { exports })
      return exports.default
    }
    const exports: Record<string, any> = {}
    vm.runInNewContext(code, {
      exports,
      require(spec: string) {
        assert.equal(spec, files[0].path)
        return { default: make() }
      },
    })
    const fn = exports.compute
    assert.equal(fn(2), 6)
    assert.ok(fn.__workletHash)
    assert.equal(fn.__closure[0] ?? fn.__closure.count, 4)
    const isolated = make()(fn.__closure)
    assert.equal(isolated(5), 9)
    assert.equal(isolated.__workletHash, fn.__workletHash)
  },
)

test(
  'native dev server sends a Refresh update for an edited component',
  { skip: !available, timeout: 60000 },
  async (t) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vena-reload-'))
    const prev = process.cwd()
    process.chdir(root)
    t.after(() => {
      process.chdir(prev)
      fs.rmSync(root, { recursive: true, force: true })
    })
    fs.symlinkSync(modules, path.join(root, 'node_modules'), 'dir')
    fs.writeFileSync(
      'package.json',
      JSON.stringify({ name: 'vena-demo', version: '1.0.0', main: 'index.js' }),
    )
    fs.writeFileSync('sound.mp3', 'registered-media')
    fs.writeFileSync(
      'index.js',
      "import './sound.mp3'; import {Note} from './Note'; global.note=Note;",
    )
    fs.writeFileSync('data.ts', 'export const answer: number = 42')
    const edit = (value: string) =>
      fs.writeFileSync(
        'Note.tsx',
        "import {answer} from './data'; export function Note(){return <view title='" +
          value +
          "' data={answer}/>}",
      )
    edit('before')
    const server = await serve({ root, port: 0, workers: 2 })
    t.after(() => server.close())
    const host = '127.0.0.1:' + (server.address() as import('node:net').AddressInfo).port
    const url = 'http://' + host + '/index.bundle?platform=ios&dev=true&minify=false&hot=true'
    fs.writeFileSync(
      'app.json',
      JSON.stringify({
        expo: {
          name: 'Vena',
          slug: 'vena',
          sdkVersion: '52.0.0',
          extra: { privateValue: 'test-only' },
        },
      }),
    )
    const manifest = await fetch('http://' + host + '/', {
      headers: { 'expo-platform': 'android' },
    })
    const update = (await manifest.json()) as {
      runtimeVersion: string
      launchAsset: { url: string }
    }
    assert.equal(update.runtimeVersion, 'exposdk:52.0.0')
    assert.ok(
      update.launchAsset.url.startsWith('http://' + host + '/index.bundle?platform=android&'),
    )
    assert.ok(!JSON.stringify(update).includes('test-only'))
    const status = (authority: string, route = '/status') =>
      new Promise<number | undefined>((resolve, reject) => {
        http
          .get('http://' + host + route, { headers: { Host: authority } }, (res) => {
            res.resume()
            resolve(res.statusCode)
          })
          .on('error', reject)
      })
    assert.equal(await status(host), 200)
    assert.equal(await status('localhost'), 200)
    assert.equal(await status('127.0.0.1:1'), 403)
    assert.equal(await status('localhost.invalid'), 403)
    assert.equal(await status('example.org', '/'), 403)
    assert.equal(await status('example.org', '/index.bundle'), 403)
    assert.equal(await status(host, '/index.bundle?platform=web'), 400)
    assert.equal(await status(host, '/assets/%ff'), 400)
    assert.equal((await fetch(url, { headers: { Origin: 'https://example.org' } })).status, 403)
    const blocked = new WebSocket('ws://' + host + '/hot', { headers: { Host: 'example.org' } })
    const [denied] = await once(blocked, 'error')
    assert.match(denied.message, /403/)

    fs.writeFileSync('fault.ts', 'export const invalid = ;')
    const failed = await fetch('http://' + host + '/fault.bundle')
    assert.equal(failed.status, 500)
    assert.equal(((await failed.json()) as { type: string }).type, 'TransformError')
    fs.writeFileSync('fault.ts', 'export const valid = 1')
    assert.equal(await status(host, '/fault.bundle'), 200)
    const response = await fetch(url)
    const js = await response.text()
    assert.equal(response.status, 200, js.slice(0, 800))
    assert.ok(js.includes('before'))
    assert.ok(js.includes('$RefreshReg$'))
    assert.ok(js.includes('const answer=42;exports.answer=answer;'))
    const asset = await fetch('http://' + host + '/assets/sound.mp3?platform=ios')
    assert.equal(await asset.text(), 'registered-media')
    fs.unlinkSync('sound.mp3')
    assert.equal((await fetch('http://' + host + '/assets/sound.mp3?platform=ios')).status, 500)
    // Opening a directory succeeds on Unix, but reading it fails inside
    // the same pipeline used for bundles and maps. The server must survive.
    fs.mkdirSync('sound.mp3')
    try {
      await assert.rejects(status(host, '/assets/sound.mp3?platform=ios'), { code: 'ECONNRESET' })
      assert.equal(await status(host), 200)
    } finally {
      fs.rmdirSync('sound.mp3')
    }
    fs.writeFileSync('sound.mp3', 'registered-media')
    const unknown = await fetch('http://' + host + '/assets/package.json')
    assert.equal(unknown.status, 404)

    const repeated = await fetch(url)
    assert.ok(Number(repeated.headers.get('x-vena-reused')) >= 3)
    assert.equal(await repeated.text(), js)

    const socket = new WebSocket('ws://' + host + '/hot')
    t.after(() => socket.terminate())
    await once(socket, 'open')
    const updated = new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => reject(Error('No module update received')), 18000)
      socket.on('message', (raw) => {
        const msg = JSON.parse(raw.toString())
        if (msg.type === 'error') {
          clearTimeout(timer)
          reject(Error(JSON.stringify(msg.body)))
        }
        if (msg.type === 'bundle-registered') edit('after')
        if (msg.type === 'update' && msg.body.modified.length) {
          clearTimeout(timer)
          resolve(JSON.stringify(msg.body.modified))
        }
      })
    })
    socket.send(JSON.stringify({ type: 'register-entrypoints', entryPoints: [url] }))
    const change = await updated
    assert.ok(change.includes('after'))
    assert.ok(change.includes('$RefreshReg$'))
    const [[id, code]] = JSON.parse(change).map((m: { module: [number, string] }) => m.module)
    let seen!: { moduleId: number; name: string; parents: Record<number, number[]> }
    require('node:vm').runInNewContext(code, {
      __d: (
        factory: unknown,
        moduleId: number,
        deps: number[],
        name: string,
        parents: Record<number, number[]>,
      ) => {
        seen = { moduleId, name, parents }
      },
    })
    assert.equal(seen.moduleId, id)
    assert.equal(seen.name, 'Note.tsx')
    assert.ok(seen.parents[id].includes(0))
  },
)
