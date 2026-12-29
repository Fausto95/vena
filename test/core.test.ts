import assert = require('node:assert/strict')
import { execFileSync } from 'node:child_process'
import fs = require('node:fs')
import os = require('node:os')
import path = require('node:path')
import { test } from 'node:test'
import vm = require('node:vm')

import { AnyMap, originalPositionFor } from '@jridgewell/trace-mapping'

import { transform } from '../src/compiler'
import native = require('../src/native')
import { buildPortable } from '../src/portable'
import { loadProject, publicEnvironment } from '../src/project'
import { resolver } from '../src/resolver'

function fixture(t: import('node:test').TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vena-test-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const opts = { root, entry: 'index.ts', platform: 'ios', output: path.join(root, 'dist/out.js') }
  const write = (file: string, text: string) => fs.writeFileSync(path.join(root, file), text)
  const read = () => fs.readFileSync(opts.output, 'utf8')
  return {
    root,
    opts,
    write,
    read,
    run: () => vm.runInNewContext(read()),
    build: () => buildPortable(opts),
  }
}

function evaluate(code: string, modules: Record<string, unknown> = {}): Record<string, any> {
  const module = { exports: {} }
  vm.runInNewContext(code, {
    module,
    exports: module.exports,
    require: (id: string) => modules[id],
  })
  return module.exports
}

test('Expo inlines only public keys and respects local and process overrides', (t) => {
  const { root, write } = fixture(t)
  write('.env', 'PRIVATE_TOKEN=never-inline\nEXPO_PUBLIC_SITE=default\nEXPO_PUBLIC_MODE=common')
  write('.env.production', 'EXPO_PUBLIC_MODE=release')
  write('.env.local', 'EXPO_PUBLIC_SITE=local')
  write('.env.production.local', 'EXPO_PUBLIC_SITE=local-release')
  assert.deepEqual(publicEnvironment(root, false, {}), {
    EXPO_PUBLIC_SITE: 'local-release',
    EXPO_PUBLIC_MODE: 'release',
  })
  assert.deepEqual(publicEnvironment(root, true, { EXPO_PUBLIC_SITE: 'shell' }), {
    EXPO_PUBLIC_SITE: 'shell',
    EXPO_PUBLIC_MODE: 'common',
  })
  const defaults = {
    EXPO_PUBLIC_SITE: 'from-config',
    EXPO_PUBLIC_FETCH: '1',
    PRIVATE_TOKEN: 'never-inline',
  }
  assert.deepEqual(publicEnvironment(root, false, {}, defaults), {
    EXPO_PUBLIC_SITE: 'local-release',
    EXPO_PUBLIC_MODE: 'release',
    EXPO_PUBLIC_FETCH: '1',
  })
  assert.deepEqual(publicEnvironment(root, false, { EXPO_NO_CLIENT_ENV_VARS: '1' }, defaults), {})
  assert.deepEqual(publicEnvironment(root, false, { EXPO_NO_DOTENV: '1' }), {})
  assert.deepEqual(
    publicEnvironment(root, false, { EXPO_NO_CLIENT_ENV_VARS: '1', EXPO_PUBLIC_SITE: 'disabled' }),
    {},
  )
})

test('Blood erases TS, respects ASI and operator precedence', () => {
  const data = transform(
    'export function f(x: number): number { return x * 2 + 1 }\nexport const v = f(3)',
    '/v.ts',
    { nativeOnly: true },
  )
  assert.equal(evaluate(data.code).v, 7)
  assert.equal(data.backend, 'blood')
  assert.equal(data.code.includes(': number'), false)
})

test('simple JSX, nesting, props, dependencies and comments', () => {
  const input =
    "/*require('wrong')*/ import C from './card'; export function View(n: number) { return <C enabled size={n}><i>{n}</i></C> }"
  const { code, deps } = transform(input, '/v.tsx', { nativeOnly: true })
  assert.deepEqual(deps, ['./card', 'react'])
  const mod = evaluate(code, {
    './card': 'Card',
    react: { createElement: (...args: unknown[]) => args },
  })
  assert.deepEqual(JSON.parse(JSON.stringify(mod.View(7))), [
    'Card',
    { enabled: true, size: 7 },
    ['i', {}, 7],
  ])
})

test('native-only fails closed on plugins, regex, interpolated templates and unsupported TS', () => {
  for (const src of [
    "function f(){'worklet'; return x}",
    'export const f = /a/',
    'export const f = ' + String.fromCharCode(96) + 'hi $' + '{x}' + String.fromCharCode(96),
    'export enum A {B}',
    '/* unterminated',
  ]) {
    assert.throws(() => transform(src, '/f.ts', { nativeOnly: true }), /Unsupported Blood/)
  }
})

test('Flow and TSX transforms use native frontends', () => {
  const flow = transform('// @flow\nexport function f(v: {| n: number |}) {return v.n}', '/v.js')
  assert.equal(flow.backend, 'flow')
  assert.equal(evaluate(flow.code).f({ n: 4 }), 4)
  const ts = transform('export const Card = ({n}:{n:number}) => <i>{n}</i>', '/v.tsx')
  assert.ok(ts.deps.includes('react/jsx-runtime'))
  assert.ok(ts.map?.mappings)
})

test('AST dependency discovery ignores shadowed require calls', () => {
  const data = transform(
    "function f(require){ return require('skip') } const g=require('keep'); module.exports={g,f}",
    '/app.js',
  )
  assert.deepEqual(data.deps, ['keep'])
})

test('source columns use UTF-16 and original CRLF lines', () => {
  const src = "/* 🌟 */ export const icon = '🌟'\r\nexport const value = 4096"
  const { map, code } = transform(src, '/test.ts', { nativeOnly: true })
  const traced = originalPositionFor(AnyMap(map!), { line: 1, column: code.indexOf('4096') })
  assert.equal(traced.line, 2)
  assert.equal(traced.column, src.split('\n')[1].indexOf('4096'))
  const emoji = originalPositionFor(AnyMap(map!), { line: 1, column: code.indexOf("'🌟'") })
  assert.equal(emoji.column, src.indexOf("'🌟'"))
})

test('native graph cycles, shared leaves and unreachable files', () => {
  const graph = new Map([
    ['b', ['c']],
    ['c', ['a']],
    ['a', ['d', 'b']],
    ['d', ['c']],
    ['lost', []],
  ])
  assert.deepEqual(native.order(graph, 'a'), ['a', 'd', 'c', 'b'])
})

test('deep graphs use an iterative stack', () => {
  const graph = new Map()
  for (let i = 0; i < 20000; i++) graph.set(i, [i + 1])
  assert.equal(native.order(graph, 0).length, 20000)
})

test('platform-specific resolution survives a warm process restart', (t) => {
  const { opts, write, run } = fixture(t)
  write('index.ts', "import a from './x'; export const label = a")
  write('x.native.ts', "export default 'native'")
  const cli = () =>
    JSON.parse(
      execFileSync(
        process.execPath,
        [
          path.resolve(__dirname, '../src/cli.js'),
          'portable',
          opts.entry,
          '--root',
          opts.root,
          '-o',
          opts.output,
          '--native-only',
        ],
        { encoding: 'utf8' },
      ),
    )
  assert.equal(cli().hits, 0)
  assert.equal(cli().hits, 2)
  assert.equal(run().label, 'native')
  write('x.ios.ts', "export default 'ios'")
  assert.equal(cli().relinked, 1)
  assert.equal(run().label, 'ios')
})

test('graph invalidation detects equal-size edits, removes old branches and recovers after failure', (t) => {
  const { build, write, run, root } = fixture(t)
  write('index.ts', "module.exports=require('./a')")
  write('a.ts', 'module.exports=1')
  assert.equal(build().hits, 0)
  write('a.ts', 'module.exports=2')
  assert.equal(build().hits, 1)
  assert.equal(run(), 2)
  write('index.ts', "module.exports=require('./b')")
  assert.throws(build, /cannot resolve/)
  assert.equal(run(), 2)
  write('b.ts', 'module.exports=3')
  assert.equal(build().modules, 2)
  const manifest = JSON.parse(
    fs.readFileSync(path.join(root, '.vena', fs.readdirSync(path.join(root, '.vena'))[0]), 'utf8'),
  )
  assert.ok(!manifest.modules.some(([file]: [string]) => file.endsWith('/a.ts')))
  assert.equal(run(), 3)
})

test('portable module cycle observes partial exports and JSON', (t) => {
  const { build, write, run } = fixture(t)
  write('index.ts', "exports.name='a'; exports.b=require('./b').result")
  write('b.ts', "exports.result=require('./index').name+require('./val.json').v")
  write('val.json', '{"v":"b"}')
  assert.equal(build().json, 1)
  assert.equal(run().b, 'ab')
})

test('indexed map for second factory resolves the right file and column', (t) => {
  const { opts, build, write, read } = fixture(t)
  write('index.ts', "module.exports=require('./data')")
  write('data.ts', '// hello\nexport const count = 8899')
  build()
  const map = AnyMap(JSON.parse(fs.readFileSync(opts.output + '.map', 'utf8')))
  const lines = read().split('\n')
  const i = lines.findIndex((s) => s.includes('8899'))
  const pos = originalPositionFor(map, { line: i + 1, column: lines[i].indexOf('8899') })
  assert.equal(pos.line, 2)
  assert.ok(pos.source?.endsWith('data.ts'))
})

test('React Refresh transforms register a stable component family', () => {
  const runtime = require('react-refresh/runtime')
  let last!: () => number
  for (const value of [1, 2]) {
    const data = transform('export function Note(){return ' + value + '}', '/Note.tsx', {
      refresh: true,
    })
    vm.runInNewContext(data.code, {
      exports: {},
      $RefreshReg$: (type: () => number, name: string) => {
        last = type
        runtime.register(type, 'Note.tsx ' + name)
      },
    })
    assert.equal(last(), value)
    const update = runtime.performReactRefresh()
    if (value === 2) assert.equal(update.updatedFamilies.size, 1)
  }
  assert.equal(runtime.getFamilyByID('Note.tsx Note').current, last)
})

test('Vena lockfile excludes Babel and SWC', () => {
  const lock = require('../../package-lock.json')
  assert.deepEqual(
    Object.keys(lock.packages).filter((k) => /\/(?:@swc\/|@babel\/|babel-)/.test(k)),
    [],
  )
})

test('snapshot rejects changed input files, output pairs and new variants', (t) => {
  const { snapshot } = require('../src/snapshot')
  const { opts, root, write } = fixture(t)
  fs.mkdirSync(path.dirname(opts.output))
  write('index.ts', 'export const count=1')
  write('dist/out.js', 'bundle')
  write('dist/out.js.map', 'map')
  const save = () => snapshot(opts).save([['index.ts', 'hash', []]], { modules: 1 }, [])
  save()
  assert.equal(snapshot(opts).restore().restored, true)
  write('index.ts', 'export const count=23')
  assert.equal(snapshot(opts).restore(), null)
  save()
  write('index.ios.ts', 'export const count=2')
  assert.equal(snapshot(opts).restore(), null)
  save()
  fs.unlinkSync(path.join(root, 'dist/out.js.map'))
  assert.equal(snapshot(opts).restore(), null)
})

test('native imports, generic calls and export names survive TS erasure', () => {
  const text =
    "import {make as fn} from './factory'; import * as data from './data'; type K = typeof data; const item = fn<K>(()=>data.id); export {item as value}"
  const { code, deps } = transform(text, '/main.ts', { nativeOnly: true })
  const result = evaluate(code, {
    './factory': { make: (f: () => unknown) => f() },
    './data': { id: 17 },
  })
  assert.equal(result.value, 17)
  assert.deepEqual(deps, ['./factory', './data'])
})

test('native graph rejects a malformed packet', () => {
  const run = require('../vena.node')
  assert.equal(run(8, Buffer.from([1, 0, 0, 0]), Buffer.alloc(24)), 0)
  assert.equal(run(9, Buffer.from([1, 0, 0, 0, 255, 255, 255, 255]), Buffer.alloc(24)), 0)
})

test('same data decision in compact production output as in normal native compilation', () => {
  const text =
    'import type {Data} from \'types\'; export const strings=JSON.parse(\'{"line":"test"}\') as Data'
  const mod = native.compile(text, '/data.ts', { dataOnly: true })
  assert.ok(mod)
  assert.deepEqual(mod.deps, [])
  assert.equal(evaluate(mod.code).strings.line, 'test')
  assert.equal(native.compile('export const n = getValue()', '/input.ts', { dataOnly: true }), null)
})

test('The byte linker accepts typed arrays transferred by workers and preserves UTF-8', () => {
  const text = 'module.exports="🐦";'
  const code = new TextEncoder().encode(text)
  const table = [null, 12, -2]
  const bytes = native.link([{ id: 4, code, table }], true, true, 'head\n', 'tail')
  const expected = native.link([{ id: 4, code: text, table }], true, false, 'head\n', 'tail')
  assert.equal(bytes.toString('utf8'), expected)
})

test('Project names do not override configured aliases, TypeScript paths or platform order', (t) => {
  const { root: temp, write } = fixture(t)
  const root = fs.realpathSync(temp)
  for (const name of ['src/platform', 'config/repack', 'local', 'shared'])
    fs.mkdirSync(path.join(root, name), { recursive: true })
  write('src/platform/crypto.ts', '')
  write('config/repack/expoVirtualEnv.ts', '')
  write('local/crypto.ts', '')
  write('local/env.ts', '')
  write('shared/value.ios.ts', '')
  write('shared/value.android.ts', '')
  write('local/override.ts', '')
  write(
    'base.json',
    JSON.stringify({
      compilerOptions: {
        moduleSuffixes: ['.android', '.ios', '.native', ''],
        paths: {
          '#/*': ['./shared/*'],
          '@shared/*': ['./absent/*', './shared/*'],
          crypto: ['./src/platform/crypto.ts'],
        },
      },
    }),
  )
  write('tsconfig.json', JSON.stringify({ extends: './base.json' }))
  write(
    'vena.config.json',
    JSON.stringify({
      aliases: {
        crypto: './local/crypto',
        'expo/virtual/env': './local/env',
        '#/override': './local/override',
      },
    }),
  )
  for (const name of ['example', 'bsky.app', 'new.expensify']) {
    write('package.json', JSON.stringify({ name }))
    for (const platform of ['ios', 'android']) {
      const project = loadProject(root, platform)
      const { find } = resolver(root, platform, project)
      const entry = path.join(root, 'index.ts')
      assert.equal(find(entry, 'crypto'), path.join(root, 'local/crypto.ts'))
      assert.equal(find(entry, 'expo/virtual/env'), path.join(root, 'local/env.ts'))
      assert.equal(find(entry, '#/override'), path.join(root, 'local/override.ts'))
      for (const spec of ['#/value', '@shared/value']) {
        assert.equal(find(entry, spec), path.join(root, 'shared/value.' + platform + '.ts'))
      }
    }
  }
})

test('More specific path and alias rules cannot redirect relative imports', (t) => {
  const { root: temp, write } = fixture(t)
  const root = fs.realpathSync(temp)
  write('package.json', '{}')
  for (const dir of ['src', 'lib']) {
    fs.mkdirSync(path.join(root, dir))
    write(dir + '/sibling.ts', '')
    write(dir + '/other.ts', '')
  }
  write('override.ts', '')
  write(
    'tsconfig.json',
    JSON.stringify({
      compilerOptions: { paths: { '@src/*': ['./src/*'], '@src/sibling': ['./override'] } },
    }),
  )
  write(
    'vena.config.json',
    JSON.stringify({ aliases: { '@lib': './lib', '@lib/sibling': './override' } }),
  )
  const { find, aliasPaths } = resolver(root, 'ios', loadProject(root, 'ios'))
  for (const dir of ['src', 'lib']) {
    const file = path.join(root, dir, 'index.ts')
    const result = transform(
      "import './sibling'; import '@" + dir + "/other'; import '@" + dir + "/sibling'",
      file,
      { aliasPaths, bundle: true, expo: true },
    )
    assert.deepEqual(
      result.deps.map((d) => find(file, d)),
      [
        path.join(root, dir, 'sibling.ts'),
        path.join(root, dir, 'other.ts'),
        path.join(root, 'override.ts'),
      ],
    )
  }
})

test('An empty module rule is scoped to its requesting package', (t) => {
  const { root: temp, write } = fixture(t)
  const root = fs.realpathSync(temp)
  write('package.json', '{}')
  write('feature.ts', 'export const enabled=true')
  write(
    'vena.config.json',
    JSON.stringify({
      aliases: { feature: './feature' },
      emptyModules: [{ from: '/optional/', request: '^feature$' }],
    }),
  )
  const request = path.join(root, 'optional', 'index.ts')
  const project = loadProject(root, 'ios')
  const lookup = resolver(root, 'ios', project)
  assert.equal(lookup.find(path.join(root, 'index.ts'), 'feature'), path.join(root, 'feature.ts'))
  assert.throws(() => lookup.find(request, 'feature'), /empty module/)
  const empty = path.join(root, 'node_modules/metro-runtime/src/modules/empty-module.js')
  fs.mkdirSync(path.dirname(empty), { recursive: true })
  fs.writeFileSync(empty, '')
  assert.equal(lookup.find(request, 'feature'), empty)
})
