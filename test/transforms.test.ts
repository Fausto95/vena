import assert = require('node:assert/strict')
import { test } from 'node:test'
import vm = require('node:vm')

import { AnyMap, originalPositionFor } from '@jridgewell/trace-mapping'

import { transform } from '../src/compiler'
import { expand } from '../src/lingui'
import { modulePass } from '../src/modules'
import native = require('../src/native')

function run(sources: Record<string, string>) {
  const modules = Object.entries(sources).map(([name, code], id) => ({
    id,
    name,
    ...modulePass(name + '.js', code, { bundle: true, maps: false }),
  }))
  const factories = new Map(),
    cache = new Map()
  const code = native.link(
    modules.map((m) => ({
      ...m,
      table: m.deps.map((d) => modules.find((x) => x.name === d)?.id ?? null),
    })),
    true,
  )
  vm.runInNewContext(code, {
    __d: (factory: Function, id: number, table: (number | null)[]) =>
      factories.set(id, { factory, table }),
  })

  function load(id: number): Record<string, any> {
    if (cache.has(id)) return cache.get(id).exports
    const { factory, table } = factories.get(id)
    const m = { exports: {} }
    cache.set(id, m)
    factory(
      {},
      load,
      (d: number) => (load(d).__esModule ? load(d).default : load(d)),
      load,
      m,
      m.exports,
      table,
    )
    return m.exports
  }
  return load(0)
}

test('Blood lowers cyclic imports, live bindings, shorthand and shadowed names', () => {
  const app = run({
    app: "import {counter,update} from 'store'; export const initial=counter; export const view=()=>({counter}); export function double(counter){return counter*2} export {update}",
    store:
      "import {initial} from 'app'; export let counter=3;export function update(){counter+=initial}",
  })
  assert.equal(app.initial, 3)
  app.update()
  assert.equal(app.view().counter, 6)
  assert.equal(app.double(4), 8)
})

test('default, namespace, re-export, dynamic imports and side effects', async () => {
  const app = run({
    app: "import 'init'; import fn from 'util'; import * as ns from 'library'; export * from 'library'; export {x as other} from 'library'; export default fn(ns.x); export function read(){return import('library')}",
    init: "require('library').add()",
    library: 'export let x=1; export function add(){x++}',
    util: 'module.exports=x=>x+5',
  })
  assert.equal(app.default, 7)
  assert.equal(app.other, 2)
  assert.equal((await app.read()).x, 2)
})

test('optional dependency slots do not hide mandatory dependencies', () => {
  const m = modulePass(
    'a.js',
    "try{require('maybe');require('required')}catch{};require('required');function f(require){return require('local')}",
    { bundle: true },
  )
  assert.deepEqual(m.deps, ['maybe', 'required'])
  assert.deepEqual(m.optional, [true, false])
})

test('JSX source map survives TypeScript, Oxc and module lowering', () => {
  const text = "import {x} from 'n'\nexport const View = () => <i title={x}>Hello</i>"
  const result = transform(text, '/src/View.tsx', { maps: true })
  const lines = result.code.split('\n'),
    line = lines.findIndex((x) => x.includes('Hello'))
  const original = originalPositionFor(AnyMap(result.map!), {
    line: line + 1,
    column: lines[line].indexOf('Hello'),
  })
  assert.equal(original.line, 2)
  assert.equal(original.source, '/src/View.tsx')
})

test('Flow components and hooks lower props, defaults and ref', () => {
  const src =
    "// @flow\nhook useTitle(name: string) {return name}\nexport component Label(ref: mixed, title: string = 'test') {return useTitle(title)}"
  const { code } = transform(src, '/src/Label.js')
  const exports: Record<string, any> = {}
  vm.runInNewContext(code, { exports })
  assert.equal(exports.Label({ ref: null }), 'test')
})

test('native view registration preserves events and color processors', () => {
  const src =
    "import {codegenNativeComponent} from 'react-native';interface Props extends ViewProps{label:string;color?:ColorValue;onTap?:DirectEventHandler<Event>;onEdit?:BubblingEventHandler<Event>} export default codegenNativeComponent<Props>('Label')"
  const result = transform(src, '/test/LabelNativeComponent.ts')
  const exports: Record<string, any> = {}
  vm.runInNewContext(result.code, {
    exports,
    require: (spec: string) =>
      spec === 'react-native'
        ? { NativeComponentRegistry: { get: (name: string, f: () => unknown) => f() } }
        : { colorAttribute: 'color', ConditionallyIgnoredEventHandlers: (x: unknown) => x },
  })
  const view = exports.default
  assert.equal(view.uiViewClassName, 'Label')
  assert.equal(view, exports.__INTERNAL_VIEW_CONFIG)
  assert.equal(view.validAttributes.onTap, true)
  assert.equal(view.validAttributes.color, 'color')
  assert.equal(view.validAttributes.label, true)
  assert.equal(view.directEventTypes.topTap.registrationName, 'onTap')
  assert.equal(view.bubblingEventTypes.topEdit.phasedRegistrationNames.captured, 'onEditCapture')
})

test('Lingui macros support hook aliases, nested plurals, contexts and JSX slots', () => {
  const src =
    "import {useLingui,Trans,Plural} from '@lingui/react/macro';import {msg} from '@lingui/core/macro'; const {t:l}=useLingui();const label=l`Hi ${name}`;const view=<Trans><Link title={msg({message:'Hint',context:'tip'})}>Hello</Link> <Plural value={count} one='one' other='many'/></Trans>"
  const { code, ids } = expand('v.tsx', src, 'tsx')
  assert.equal(ids.length, 3)
  assert.match(code, /Hi \{name\}/)
  assert.match(code, /<0>Hello<\/0> \{count, plural, one \{one\} other \{many\}\}/)
  assert.ok(!code.includes('/macro'))
  assert.ok(!code.includes('msg('))
})

test('Blood rejects invalid lowering records and truncated factory packets', () => {
  const run = require('../vena.node')
  assert.equal(run(10, Buffer.from('[{}]'), Buffer.alloc(64)), 0)
  assert.equal(run(11, Buffer.from([1, 0, 0, 0]), Buffer.alloc(64)), 0)
})

test('native VLQ composition traces edits across empty lines, unmapped spans and UTF-16 columns', () => {
  const { encode } = require('@jridgewell/sourcemap-codec')
  const remap = require('@jridgewell/remapping')
  const raw = (rows: number[][][]) => ({
    version: 3 as const,
    names: [],
    sources: ['a.ts'],
    mappings: encode(rows),
  })
  const inner = raw([
    [[0, 0, 1, 1], [5, 0, 1, 4], [12], [15, 0, 2, 9]],
    [],
    [
      [0, 0, 4, 0],
      [1, 0, 4, 2],
    ],
  ])
  const outer = raw([
    [],
    [
      [2, 0, 0, 0],
      [5, 0, 0, 6],
      [9, 0, 0, 13],
      [15, 0, 0, 17],
    ],
    [
      [0, 0, 1, 0],
      [2, 0, 2, 1],
      [4, 0, 0, 1],
    ],
  ])
  const expected = AnyMap(remap([outer, inner], () => null))
  const actual = AnyMap({ ...inner, mappings: native.compose(inner.mappings, outer.mappings)! })
  for (let line = 1; line <= 4; line++)
    for (let column = 0; column < 20; column++) {
      assert.deepEqual(
        originalPositionFor(actual, { line, column }),
        originalPositionFor(expected, { line, column }),
      )
    }
  assert.equal(native.compose('!!!', 'AAAA'), null)
})

test('platform specialization only folds reads of the actual platform import', () => {
  const { inlinePlatform } = require('../src/platform')
  const code =
    "import {Platform} from 'react-native'; export const native=Platform.OS; function f(Platform){return Platform.OS}"
  const result = inlinePlatform('/app.js', code, 'android')
  assert.match(result.code, /native="android"/)
  assert.match(result.code, /return Platform\.OS/)
})

test('nested template text participates in the Lingui message identifier', () => {
  const src =
    "import {Trans} from '@lingui/react/macro'; const label=<Trans>Starter Pack by {`@${creator.handle}`}</Trans>"
  const { code, ids } = expand('v.tsx', src, 'tsx')
  assert.deepEqual(ids, ['nT+DQQ'])
  assert.match(code, /Starter Pack by @\{0\}/)
})

test('renamed and defaulted destructured exports keep their local names', () => {
  const app = run({ app: 'export const {a: local=11, ...rest} = {b:2}; export const [value=3]=[]' })
  assert.equal(app.local, 11)
  assert.equal(app.rest.b, 2)
  assert.equal(app.value, 3)
})

test('Flow match expressions and statement arms run without modifying string literals', () => {
  const source =
    "// @flow\nexport const label='component Mark() {}'; export function allowed(name:string){return match (name) { | 'a' | 'b' => true, _ => false, };} export function choose(name: string){let v = 0;match(name){'ok' => {v=1;} _ => {v=2;}}return v;}"
  const { code } = transform(source, '/mod.js')
  const exports: Record<string, any> = {}
  vm.runInNewContext(code, { exports })
  assert.equal(exports.label, 'component Mark() {}')
  assert.equal(exports.allowed('b'), true)
  assert.equal(exports.allowed('other'), false)
  assert.equal(exports.choose('ok'), 1)
  assert.equal(exports.choose('other'), 2)
})

test('platform selection removes unreachable requires and respects native fallback', () => {
  const { inlinePlatform } = require('../src/platform')
  const code =
    "import {Platform} from 'react-native'; export const native=Platform.select({ios:require('ios'),native:require('native'),default:require('web')})"
  const result = inlinePlatform('/app.js', code, 'android')
  assert.deepEqual(modulePass('/app.js', result.code, { bundle: true }).deps, [
    'react-native',
    'native',
  ])
})

test('module lowering and platform specialization load no JS parser or scope analyzer', () => {
  const { execFileSync } = require('node:child_process')
  execFileSync(
    process.execPath,
    [
      '-e',
      `
    require('node:module').registerHooks({resolve(id,ctx,next){
      if(['eslint-scope','oxc-parser','magic-string'].includes(id))throw Error(id)
      return next(id,ctx)
    }})
    let code=\"import {Platform as P} from 'react-native';export const os=P.OS\"
    const inline=require('./src/platform').inlinePlatform('app.js',code,'ios')
    const result=require('./src/modules').modulePass('app.js',inline.code,{bundle:true})
    if(result.deps[0]!=='react-native'||!result.code.includes('ios'))throw Error(result.code)
  `,
    ],
    { cwd: require('node:path').resolve(__dirname, '..') },
  )
})

test('shadowed require cannot intercept live import reads or dynamic imports', async () => {
  const app = run({
    app: "import {value} from 'm'; export function read(require){return require('local')+value} export const load=require=>import('m')",
    m: 'export let value=3',
  })
  assert.equal(
    app.read(() => 5),
    8,
  )
  assert.equal((await app.load(() => null)).value, 3)
})

test('nested scopes distinguish keys, computed names, parameters, catch and hoisting', () => {
  const app = run({
    app: "import {x} from 'm';export const obj={x,[x]:x, xMethod(x){return x}};export function f({y:x=8}){return [x,[1].map(x=>x+1)[0]]} export function g(){try{throw 5}catch(x){return x}} export function h(){return x;var x=2} export const arrow=({x},other=x)=>other; export const live=x;",
    m: 'export const x=4',
  })
  assert.deepEqual([...app.f({})], [8, 2])
  assert.equal(app.obj.x, 4)
  assert.equal(app.obj[4], 4)
  assert.equal(app.obj.xMethod(9), 9)
  assert.equal(app.g(), 5)
  assert.equal(app.h(), undefined)
  assert.equal(app.arrow({ x: 7 }), 7)
  assert.equal(app.live, 4)
})

test('templates, comments and regex literals cannot introduce dependencies', () => {
  const r = modulePass(
    '/app.js',
    "/* require('no') */ const s = /require\\('no'\\)/; export const t = `a${require('yes')}`; try{require('x')}catch(e){require('fallback')}finally{require('done')}",
    { bundle: true },
  )
  assert.deepEqual(r.deps, ['yes', 'x', 'fallback', 'done'])
  assert.deepEqual(r.optional, [false, true, true, true])
  assert.throws(() => modulePass('/a.js', 'require(name)', { bundle: true }), /non-static/)
  assert.throws(() => modulePass('/a.js', "import('a'+name)", { bundle: true }), /non-static/)
  assert.equal(require('../vena.node')(13, Buffer.from('bad'), Buffer.alloc(64)), 0)
})

test('Blood composes named map segments, relocated export mappings and UTF-16 columns', () => {
  const { compose } = require('../src/maps')
  const { encode } = require('@jridgewell/sourcemap-codec')
  const named = (name: string, rows: number[][][]) => ({
    version: 3,
    names: [name],
    sources: ['a.ts'],
    mappings: encode(rows),
  })
  const inner = named('original', [
    [
      [0, 0, 0, 2, 0],
      [4, 0, 0, 6],
    ],
  ])
  const outer = named('new', [
    [
      [0, 0, 0, 0, 0],
      [9, 0, 0, 4, 0],
    ],
  ])
  const result = AnyMap(compose([outer, inner], 'a.ts', '  foo bar'))
  assert.equal(originalPositionFor(result, { line: 1, column: 0 }).name, 'original')
  assert.equal(originalPositionFor(result, { line: 1, column: 9 }).name, 'new')
  const code = "const t='🌱'; export {x} from 'm';"
  const mod = modulePass('a.js', code, { bundle: true })
  const at = mod.code.indexOf('Object.defineProperty(exports,"x"')
  assert.equal(
    originalPositionFor(AnyMap(mod.map!), { line: 1, column: at }).column,
    code.indexOf('export'),
  )
})

test('Sentry debug conditions preserve aliases, shadowing and re-exports', () => {
  const { inlinePlatform } = require('../src/platform')
  const r = inlinePlatform(
    '/app/node_modules/@sentry/core/lib.js',
    "import {DEBUG_BUILD as debug} from './debug-build.js'; export {debug}; if(debug)log();function f(debug){return debug}",
    'ios',
  )
  assert.match(r.code, /if\(false\)/)
  assert.match(r.code, /export \{debug\}/)
  assert.match(r.code, /return debug/)
})

test('React compilation preserves initialization for hooks erased from TS', () => {
  const original = "import {useMemo} from 'react';export function useX(){return useMemo(()=>1,[])}"
  const result = modulePass('/a.ts', 'export function useX(){return 1}', { bundle: true, original })
  assert.deepEqual(result.deps, ['react'])
  assert.match(result.code, /require\(_vDeps\[0\]\)/)
})

test('Flow mixed imports and multiline arrow annotations use one source tree', () => {
  const src =
    "// @flow\nimport add, {type T} from 'fn';export const inc=(x: number): Readonly<{\nvalue:number\n}> => ({value:add(x,1)})"
  const { code } = transform(src, '/a.js')
  const exports: Record<string, any> = {}
  vm.runInNewContext(code, { exports, require: () => (a: number, b: number) => a + b })
  assert.equal(exports.inc(8).value, 9)
})

test('generated views support nonstandard file names and mixed SVG colors', () => {
  const src =
    "import {codegenNativeComponent} from 'react-native';interface NativeProps extends ViewProps{fill?:UnsafeMixed<ColorValue | string>;color?:ColorValue} export default codegenNativeComponent<NativeProps>('Svg')"
  const r = transform(src, '/app/NativeSvg.ts')
  const exports: Record<string, any> = {}
  vm.runInNewContext(r.code, {
    exports,
    require: () => ({
      NativeComponentRegistry: { get: (name: string, f: () => unknown) => f() },
      colorAttribute: 'processor',
    }),
  })
  assert.equal(exports.default.validAttributes.fill, true)
  assert.equal(exports.default.validAttributes.color, 'processor')
})

test('side effects, dead lazy loads and live reads stay distinct after DCE', () => {
  const before =
    "require('init');const f=require('live').default;const dev=require('debug');if(__DEV__)dev();f()"
  for (const dead of ["require('debug');", "const dev=require('debug');"]) {
    const { code, deps } = modulePass(
      '/pkg.js',
      "require('init');const f=require('live').default;" + dead + 'f();',
      { bundle: true, lazySource: before },
    )
    assert.deepEqual(deps, ['init', 'live'])
    const calls: string[] = []
    vm.runInNewContext(code, {
      _vDeps: deps,
      require(name: string) {
        calls.push(name)
        return {
          default() {
            calls.push('called')
          },
        }
      },
    })
    assert.deepEqual(calls, ['init', 'live', 'called'])
  }
})

test('weak and async references have their own slots and respect shadowing', () => {
  const mod = modulePass(
    '/pkg.js',
    "import 'pkg';const lazy=()=>import('pkg');const id=require.resolveWeak('pkg');function local(require){return require.resolveWeak('other')} module.exports={id,local}",
    { bundle: true, expo: true },
  )
  assert.deepEqual(mod.deps, ['pkg', 'pkg', 'expo/internal/async-require-module', 'pkg'])
  assert.deepEqual(mod.weak, [false, false, false, true])
  const module = {} as { exports: Record<string, any> },
    calls: number[] = []
  vm.runInNewContext(mod.code, {
    module,
    exports: {},
    _vDeps: [41, 41, 12, 41],
    require: (id: number) => calls.push(id),
  })
  assert.equal(module.exports.id, 41)
  assert.deepEqual(calls, [41])
  assert.equal(module.exports.local({ resolveWeak: (x: string) => x }), 'other')
})

test('project aliases and relative imports share a slot only inside the alias root', () => {
  const result = modulePass(
    '/app/src/navigation/ui.ts',
    "import {v} from '#/lib/v';import {w} from '../lib/v';import '../../outside';export const x=v+w",
    { aliasPaths: [{ root: '/app/src/', prefix: '#/' }], bundle: true, expo: true },
  )
  assert.deepEqual(result.deps, ['../../outside', '#/lib/v'])
  assert.equal(result.code.match(/_vDeps\[1\]/g)?.length, 2)
})

test('native view metadata retains value imports mixed with type-only specifiers', () => {
  const result = transform(
    "import {type ColorValue,codegenNativeComponent} from 'react-native';interface Base {color:ColorValue} interface Props extends Base {label?:string} export default codegenNativeComponent<Props>('Title')",
    '/pkg.ts',
    { bundle: true, expo: true },
  )
  const slots = result.deps.flatMap((s, i) => (s === 'react-native' ? [result.esm![i]] : []))
  assert.deepEqual(slots, [true, false])
  assert.match(result.code, /colorAttribute/)
  assert.match(result.code, /label/)
})

test('Blood erases Flow classes, type re-exports, predicates and generics with no JS parser', () => {
  const source =
    "// @flow\nexport type {Lost} from 'type-only'; class Box<T> { #n: T; constructor(v: T){this.#n=v;} get(): T{return this.#n;} } function number(x:mixed):x is number {return typeof x==='number'} export const n=new Box<number>(9).get();export const good=number(n)"
  const result = transform(source, '/app/box.js')
  assert.deepEqual(result.deps, [])
  const exports: Record<string, any> = {}
  vm.runInNewContext(result.code, { exports })
  assert.equal(exports.n, 9)
  assert.equal(exports.good, true)
})

test('Expo separates alias copies from direct imports only when both survive', () => {
  const lower = (code: string) => transform(code, '/app/test.js', { bundle: true, expo: true })
  const both = lower(
    "import {foo,bar} from 'store'; export const alias=foo; export function read(){return bar()}",
  )
  assert.deepEqual(both.deps, ['store', 'store'])
  assert.deepEqual(both.esm, [false, true])
  const exports: Record<string, any> = {}
  vm.runInNewContext(both.code, {
    exports,
    _vDeps: ['cjs', 'esm'],
    require: (mode: string) => ({ foo: mode, bar: () => mode }),
  })
  assert.equal(exports.alias, 'cjs')
  assert.equal(exports.read(), 'esm')
  for (const code of [
    "import {foo} from 'store'; const a=foo; export default a",
    "import {foo,bar} from 'store'; export function read(){const a=foo; return bar(a)}",
    "import {foo,bar} from 'store'; export let a=foo; a=bar()",
  ])
    assert.deepEqual(lower(code).deps, ['store'])
})

test('Lifted messages require a use before reassignment or a factory boundary', () => {
  const { liftedMessages } = require('../../bench/compare')
  const known = new Set(['abcdef'])
  const find = (s: string) => liftedMessages('t3 = "abcdef";' + s, known)
  assert.deepEqual(find(' f({id: t3})'), ['abcdef'])
  assert.deepEqual(find(' $[9] = t3; } else { t3 = $[9]; } f({id: t3})'), ['abcdef'])
  assert.deepEqual(find(' t3 = $[2]; f({id: t3})'), [])
  assert.deepEqual(find(' t3 = unknown; f({id: t3})'), [])
  assert.deepEqual(find('\n__d(function(){ f({id: t3}) })'), [])
})

test('Lingui expands nested hooks, quoted JSX text, explicit ids and colliding local names', () => {
  const src =
    "import {useLingui,Trans} from '@lingui/react/macro';const _useLingui=0,_VTrans=1;function Label(){const {t}=useLingui();return <Trans id='title'>Can't open \"{name}\" <Link title={t`help`}>link</Link></Trans>}"
  const r = expand('/x.tsx', src, 'tsx')
  assert.equal(r.ids.length, 2)
  assert.equal(r.ids[1], 'title')
  assert.match(r.code, /useLingui as _useLingui_/)
  assert.match(r.code, /Trans as _VTrans_/)
  assert.match(r.code, /\{_:t\}=_useLingui_\(\)/)
  assert.match(r.code, /Can't open/)
  assert.match(r.code, /message:"help"/)
})

test('Flow preserves this casts while removing explicit receiver parameters', () => {
  const result = transform(
    `// @flow
    function read(this: Object): Object { return ((this: any): Object); }
    function add(this: Object, n: number) { return (this: any).value + n; }
    const box = {value: 7, read, add};
    const x = (box && box.read().value: any);
    const y = (box?.value ?? box.value: ?number);
    const z = (box ? box.value : x);
    export const ok = box.read() === box && box.add(2) === 9 && x === y && y === z;`,
    '/project/a.js',
  )
  const exports: Record<string, unknown> = {}
  vm.runInNewContext(result.code, { exports })
  assert.equal(exports.ok, true)
})

test('Flow accepts multiline type declarations and casts in class heritage', () => {
  const result = transform(
    `// @flow
    type Flags = {ready: boolean}
    const make = () => class {};
    class Reader extends (make(): any) { value: number = 4; }
    export const value = new Reader().value;`,
    '/project/a.js',
  )
  const exports: Record<string, unknown> = {}
  vm.runInNewContext(result.code, { exports })
  assert.equal(exports.value, 4)
})

test('Flow accepts exact read-only props and distinguishes call casts from ternaries', () => {
  const result = transform(
    '// @flow\nconst out=[]; for (const type of [1,2]) out.push(type); function get(){return 3};export const x=(get(): ?number);export const y=(false ? get() : out.length)',
    '/project/a.js',
  )
  const exports: Record<string, unknown> = {}
  vm.runInNewContext(result.code, { exports })
  assert.equal(exports.x, 3)
  assert.equal(exports.y, 2)

  const config = transform(
    "// @flow\nimport codegenNativeComponent from 'react-native/Libraries/Utilities/codegenNativeComponent';type Props=$ReadOnly<{|label: string,|}>;export default (codegenNativeComponent<Props>('Label'): ComponentType)",
    '/project/view.js',
  )
  assert.match(config.code, /validAttributes:.*label/s)
})

test('Expo slots follow export getters, eager imports and the first deferred read', () => {
  const source = [
    "import {last} from 'late'",
    "import 'init'",
    "import {first} from 'early'",
    "export {x} from 'store'",
    "export const order=[first,last,'_vDeps[0]']",
  ].join(';')
  const result = modulePass('/app/index.js', source, { bundle: true, expo: true })
  assert.deepEqual(result.deps, ['store', 'init', 'early', 'late'])
  const exports: Record<string, unknown> = {}
  const calls: string[] = []
  vm.runInNewContext(result.code, {
    exports,
    _vDeps: result.deps,
    require: (key: string) => {
      calls.push(key)
      return { first: key, last: key, x: key }
    },
  })
  assert.deepEqual(calls, ['init', 'early', 'late'])
  assert.deepEqual(Array.from(exports.order as string[]), ['early', 'late', '_vDeps[0]'])
  assert.equal(exports.x, 'store')
})

test('Generated view registration loads the registry before attribute helpers', () => {
  const result = transform(
    "import codegenNativeComponent from 'react-native/Libraries/Utilities/codegenNativeComponent'; interface Props extends ViewProps{color?:ColorValue} export default codegenNativeComponent<Props>('Badge')",
    '/app/BadgeNativeComponent.ts',
    { bundle: true, expo: true },
  )
  assert.deepEqual(result.deps, [
    'react-native/Libraries/Utilities/codegenNativeComponent',
    'react-native',
    'react-native/unstable-internals-do-not-use',
  ])
})

test('React hook option dependencies precede the hook slot', () => {
  const result = transform(
    "import {useQuery} from 'store';import {load} from 'data';export function useList(id){return useQuery({run:()=>load(id)})}",
    '/app/queries.ts',
    { bundle: true, expo: true },
  )
  assert.deepEqual(result.deps, ['react/compiler-runtime', 'data', 'store'])
})

test('context discovery ignores shadowed loaders and preserves static arguments', () => {
  const source =
    "const routes=require.context('./pages',true,/\\.tsx?$/i,'sync');function f(require){return require.context(dynamic)}"
  const mod = modulePass('/app/index.js', source, { bundle: true, expo: true })
  assert.equal(mod.deps.length, 1)
  assert.deepEqual(JSON.parse(mod.deps[0].slice('vena:context:'.length)), [
    './pages',
    true,
    '/\\.tsx?$/i',
    'sync',
  ])
  assert.match(mod.code, /require\.context\(dynamic\)/)
})

test('Imports left without a read initialize once in their original position', () => {
  const result = modulePass(
    '/app/index.js',
    [
      "import {later} from 'lazy'",
      "import {moved} from 'plugin'",
      "import {alsoMoved} from 'plugin'",
      "import 'after'",
      'export const value = later',
    ].join(';'),
    { bundle: true, expo: true },
  )

  assert.deepEqual(result.deps, ['plugin', 'after', 'lazy'])
  const calls: string[] = []
  vm.runInNewContext(result.code, {
    exports: {},
    _vDeps: result.deps,
    require: (key: string) => {
      calls.push(key)
      return { later: 1 }
    },
  })
  assert.deepEqual(calls, ['plugin', 'after', 'lazy'])
})

test('Conditional and deferred JSX maintain local dependency order', () => {
  for (const expression of [
    'ok && <Panel color={color()}/>',
    'ok ? <Panel color={color()}/> : null',
    'items.map(()=><Panel color={color()}/>)',
  ]) {
    const out = transform(
      "import {Panel} from 'ui';import {color} from 'theme';export function Page({ok,items}){return " +
        expression +
        '}',
      '/app/index.tsx',
      { bundle: true, expo: true },
    )
    assert.ok(out.deps.indexOf('ui') >= 0 && out.deps.indexOf('ui') < out.deps.indexOf('theme'))
  }
})

test('The compiler runtime precedes default parameter reads only in compiled scopes', () => {
  const result = transform(
    "import {fallback} from 'values';export function View({x=fallback}){return <i value={x}/>}",
    '/app/index.tsx',
    { bundle: true, expo: true },
  )
  assert.ok(result.deps.indexOf('react/compiler-runtime') < result.deps.indexOf('values'))
  const disabled = transform(
    "import {useData} from 'service';import {load} from 'query';export function useList(id){'use no memo';return useData({fetch:()=>load(id)})}",
    '/app/data.ts',
    { bundle: true, expo: true },
  )
  assert.deepEqual(disabled.deps, ['service', 'query'])
})

test('Re-export getters precede namespace initialization', () => {
  const mod = modulePass(
    '/app/index.js',
    "import * as Items from 'all';export {Items};export {named} from 'store'",
    { bundle: true, expo: true },
  )
  assert.deepEqual(mod.deps, ['store', 'all'])
})

test('A single options object stays in source order before its consumer', () => {
  const mod = transform(
    "import {limit} from 'limits';import {useQuery} from 'service';import {load} from 'query';export function useList(id){return useQuery({limit, run:()=>load(id)})}",
    '/app/index.ts',
    { bundle: true, expo: true },
  )
  assert.deepEqual(mod.deps, ['react/compiler-runtime', 'limits', 'query', 'service'])
})

test('Independent callback dependencies precede plain options and their consumer', () => {
  const mod = transform(
    "import {limit} from 'limits';import {useQuery} from 'service';import {load} from 'query';export function useList(id,page){return useQuery({limit, page, run:()=>load(id)})}",
    '/app/index.ts',
    { bundle: true, expo: true },
  )
  assert.deepEqual(mod.deps, ['react/compiler-runtime', 'query', 'limits', 'service'])
})

test('Static keys and nested projections preserve the earlier options receiver', () => {
  for (const key of ['["items"]', 'make({id:props.id})', 'make()']) {
    const mod = transform(
      'import {useSearch} from "lib";import {timeout} from "configs";import {load} from "network";export function useResults(props={}){return useSearch({delay:timeout.ms, key:' +
        key +
        ', load:async ()=>load(props.id)})}',
      '/app/index.ts',
      { bundle: true, expo: true },
    )
    assert.deepEqual(mod.deps, ['react/compiler-runtime', 'configs', 'network', 'lib'])
  }
})

test('A module-level list projection keeps static props ahead of its children', () => {
  const mod = transform(
    'import {Panel} from "ui"; import {style} from "theme";import {Text} from "text"; const names=["A"];export function Items(){return <Panel style={style.box}><Text/>{names.map(n=><li>{n}</li>)}</Panel>}',
    '/app/index.tsx',
    { bundle: true, expo: true },
  )
  assert.deepEqual(mod.deps, ['react/jsx-runtime', 'react/compiler-runtime', 'ui', 'theme', 'text'])
})

test('Flow default imports used only as types do not force eager initialization', () => {
  const result = transform(
    "// @flow\nimport Model, {build} from './factory';import Widget from './widget'; export function display(x:Model){return new Widget(build(x))}",
    '/app/node_modules/lib/index.js',
    { bundle: true, expo: true },
  )
  assert.deepEqual(result.deps, ['./widget', './factory'])
})
