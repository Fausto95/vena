import assert = require('node:assert/strict')
import { test } from 'node:test'
import vm = require('node:vm')

import { TraceMap, originalPositionFor } from '@jridgewell/trace-mapping'

import { transform } from '../src/compiler'
import { modulePass } from '../src/modules'

function compile(source: string) {
  return transform(source, '/app/test.tsx', { bundle: true, expo: true })
}

function render(source: string, context: Record<string, unknown> = {}) {
  const result = compile(source)
  assert.ok(result.deps.includes('react/compiler-runtime'))
  const exports: Record<string, (...args: any[]) => any> = {},
    cache: unknown[] = [],
    sizes: number[] = []
  const modules: Record<string, unknown> = {
    'react/compiler-runtime': {
      c(size: number) {
        sizes.push(size)
        if (!cache.length) cache.push(...Array(size).fill(Symbol.for('react.memo_cache_sentinel')))
        assert.equal(cache.length, size)
        return cache
      },
    },
    'react/jsx-runtime': { jsx: (type: unknown, props: unknown) => ({ type, props }) },
  }
  vm.runInNewContext(result.code, {
    _vDeps: result.deps,
    exports,
    require: (s: string) => modules[s],
    ...context,
  })
  return Object.assign(exports, { sizes, result })
}

test('A top-level cache hook runs on every render, including early exits', () => {
  const { View, sizes, result } = render(
    'export function View({show,x}:{show:boolean,x:number}){\nif(!show)return null;\nreturn <span onClick={()=>x}>{x}</span>\n}',
  )
  const a = View({ show: true, x: 1 })
  assert.equal(View({ show: false, x: 2 }), null)
  assert.equal(a, View({ show: true, x: 1 }))
  const b = View({ show: true, x: 2 })
  assert.notEqual(a, b)
  assert.equal(a.props.onClick(), 1)
  assert.equal(b.props.onClick(), 2)
  assert.equal(sizes.length, 4)
  const lines = result.code.split('\n'),
    line = lines.findIndex((l) => l.includes('onClick'))
  assert.equal(
    originalPositionFor(new TraceMap(result.map!), {
      line: line + 1,
      column: lines[line].indexOf('onClick'),
    }).line,
    3,
  )
})

test('Cache entries survive throws and distinguish signed zeros and uninitialized symbols', () => {
  const { View } = render('export const View=({item})=><span x={item.value}/>')
  let calls = 0
  const item = {
    get value() {
      if (!calls++) throw Error('suspend')
      return 5
    },
  }
  assert.throws(() => View({ item }), /suspend/)
  const a = View({ item })
  assert.equal(a.props.x, 5)
  assert.equal(View({ item }), a)
  assert.equal(calls, 2)
  const { Label } = render('export const Label=({v})=><span>{v}</span>')
  const marker = Symbol.for('react.memo_cache_sentinel')
  assert.equal(Label({ v: marker }).props.children, marker)
  assert.notEqual(Label({ v: 0 }), Label({ v: -0 }))
  assert.equal(Label({ v: NaN }), Label({ v: NaN }))
})

test('Callback inputs invalidate independently and hooks stay outside cache hits', () => {
  let calls = 0
  const { useData } = render('export function useData(a,b){const x=useFetch({a});return {x,b}}', {
    useFetch: (x: unknown) => {
      calls++
      return x
    },
  })
  const a = useData(1, 1),
    b = useData(1, 2)
  assert.equal(calls, 2)
  assert.equal(a.x, b.x)
  assert.notEqual(a, b)
  assert.equal(useData(1, 2), b)
  assert.notEqual(useData(2, 2).x, b.x)
})

test('A cached symbol result is distinct from the React initialization marker', () => {
  let calls = 0
  const { useToken } = render('export function useToken(x){return useSelector()(x)}', {
    useSelector: () => select,
  })
  function select() {
    calls++
    return Symbol('token')
  }

  assert.equal(useToken(1), useToken(1))
  assert.equal(calls, 1)
  assert.notEqual(useToken(1), useToken(2))
})

test('Curried selectors depend on both hook result and arguments', () => {
  let called = 0,
    hookCalls = 0
  let selector = (x: number) => ({ x, n: ++called })
  const { useValue } = render('export function useValue(x){return useSelector()(x)}', {
    useSelector() {
      hookCalls++
      return selector
    },
  })
  const a = useValue(1)
  assert.equal(useValue(1), a)
  selector = (x) => ({ x, n: ++called })
  assert.notEqual(useValue(1), a)
  assert.equal(useValue(2).x, 2)
  assert.equal(hookCalls, 4)
  assert.equal(called, 3)
})

test('Memoization respects directives, refs, hook identities and nested exceptions', () => {
  for (const source of [
    'export function X(){ "use no memo"; return <span/> }',
    'export function X(){ "use no forget"; return <span/> }',
    'export function x(){return <span/>}',
    'export function X(){const r=useRef();return <span>{r.current}</span>}',
    'export function X(){const cb=()=>{try{return foo?.x}catch{return 0}};return <span onPress={cb}/>}',
    'export function X(){const run=useCallback(()=>run(),[]);return <span onClick={run}/>}',
    'export function X(){const useHook = a.b.useThing(); return <span/>}',
    'export function X(){const x = useA(); return useB(x)}',
  ])
    assert.ok(!compile(source).deps.includes('react/compiler-runtime'), source)
  const input =
    "import {useCallback} from 'react';function useA(x){return useCallback(require('react-native-worklets/.worklets/3.js').default([x]),[x])} function other(useCallback){return useCallback(require('react-native-worklets/.worklets/4.js').default([x]),[x])}"
  const out = modulePass('/app/x.js', input, { bundle: true, expo: true, react: true })
  assert.match(out.code, /function other\(useCallback\)\{return useCallback\(require/)
  assert.deepEqual(
    out.deps.filter((x) => x.endsWith('.js')),
    ['react-native-worklets/.worklets/3.js', 'react-native-worklets/.worklets/4.js'],
  )
})

test('Switch blocks and async destructuring stay intact and factory loader shadows are safe', async () => {
  const { View } = render(
    'export function View({kind,require}){switch(kind){case 1:{return <span value={require} onClick={async ({value})=>value+kind}/>} default:{return null}}}',
  )
  const result = View({ kind: 1, require: 'local' })
  assert.equal(result.props.value, 'local')
  assert.equal(await result.props.onClick({ value: 2 }), 3)
  assert.equal(View({ kind: 0 }), null)
})

test('No React transform dependency or Babel adapter is available to workers', () => {
  assert.throws(() => require('oxc-transform-react'), /Unexpected JS preprocessing/)
  assert.throws(() => require('babel-plugin-react-compiler'), /Babel request/)
})

test('Local shadows do not leak into cache reads before initialization or outside a block', () => {
  const { List } = render(
    'export function List({values}){ const items = useMemo(()=>{const items=values.slice();return items},[values]); for(const item of items){const w=item} const read=(item,w)=>item+w;const first=read(items[0],items.length);return <span>{first}</span> }',
    { useMemo: (f: () => unknown) => f() },
  )
  assert.equal(List({ values: [5] }).props.children, 6)
})

test('Nested elements and callbacks retain identity when an unrelated prop changes', () => {
  const { View, sizes } = render(
    'export const View=({id,label})=><section label={label} action={()=>id}><span id={id}/></section>',
  )
  const first = View({ id: 1, label: 'one' })
  const next = View({ id: 1, label: 'two' })
  assert.notEqual(first, next)
  assert.equal(first.props.children, next.props.children)
  assert.equal(first.props.action, next.props.action)
  const last = View({ id: 2, label: 'two' })
  assert.notEqual(last.props.children, next.props.children)
  assert.equal(last.props.action(), 2)
  assert.deepEqual(sizes, [7, 7, 7])
})

test('Local props can be reused without caching mutable scratch arrays', () => {
  const { View } = render(
    'export function View({id,label}){const data={id};const rows=[];rows.push(label);return <i rows={rows} data={data}/>}',
  )
  const a = View({ id: 1, label: 'a' }),
    b = View({ id: 1, label: 'b' })
  assert.equal(a.props.data, b.props.data)
  assert.deepEqual(Array.from(b.props.rows), ['b'])
})

test('Nested constant props survive a changing label and array contents', () => {
  const { View } = render(
    'export const View=({value})=><button value={value} action={()=>42} style={[{opacity:1},{left:value}]}/>',
  )
  const a = View({ value: 2 }).props
  const b = View({ value: 3 }).props
  assert.equal(a.action, b.action)
  assert.equal(a.style[0], b.style[0])
  assert.notEqual(a.style[1], b.style[1])
  assert.equal(b.style[1].left, 3)
})

test('React tracks independent fields on fresh component props', () => {
  const { Card, sizes } = render(
    'export function Card(props){return <div title={props.title} onPress={()=>props.id}/>}',
  )
  const original = Card({ id: 1, title: 'a' })
  assert.equal(Card({ id: 1, title: 'a', ignored: 2 }), original)
  const renamed = Card({ id: 1, title: 'b' })
  assert.notEqual(renamed, original)
  assert.equal(renamed.props.onPress, original.props.onPress)
  assert.equal(Card({ id: 2, title: 'b' }).props.onPress(), 2)
  assert.equal(sizes[0], 5)
})

test('React keeps method receivers and never hoists a nullable hook input read', () => {
  const { Card } = render('export function Card(props){return <div action={()=>props.get()}/>}')
  function get(this: { id: number }) {
    return this.id
  }
  assert.equal(Card({ get, id: 1 }).props.action(), 1)
  assert.equal(Card({ get, id: 2 }).props.action(), 2)

  const { useOptional } = render(
    'export function useOptional(props){const x=useData();return {x,label:props && props.title}}',
    { useData: () => true },
  )
  assert.equal(useOptional(null).label, null)
})

test('An immutable array projection is reused across unrelated updates', () => {
  const { List } = render(
    'export function List({items,title}){const rows=items.map(x=><i value={x}/>);return <div title={title}>{rows}</div>}',
  )
  const items = ['one']
  const first = List({ items, title: 'a' })
  const next = List({ items, title: 'b' })
  assert.equal(first.props.children, next.props.children)
  assert.equal(List({ items: ['two'], title: 'b' }).props.children[0].props.value, 'two')
})

test('React compilation modes respect directives and preserve the directive prologue', () => {
  const { asValue, result } = render(
    'export function asValue(x){"use strict";"use memo";return {x}}',
  )
  const value = asValue(1)
  assert.equal(asValue(1), value)
  assert.notEqual(asValue(2), value)
  assert.match(result.code, /"use strict";\s*"use memo";\s*const _vM/)

  const source =
    'export function Card(props){"use strict";"use no memo";return <i title={props.title}/>}'
  assert.ok(!compile(source).deps.includes('react/compiler-runtime'))
  const check = (code: string, compilationMode: 'annotation' | 'all' | 'infer') =>
    transform(code, '/app/test.tsx', { bundle: true, expo: true, compilationMode }).deps.includes(
      'react/compiler-runtime',
    )

  assert.equal(check(source, 'all'), false)
  assert.equal(check('export const Card=()=> <div/>', 'annotation'), false)
  assert.equal(check('export const Card=()=> {"use memo";return <div/>}', 'annotation'), true)
  assert.equal(check('export function f(x){return {x}}', 'infer'), false)
  assert.equal(check('export function f(x){return {x}}', 'all'), true)
})

test('The compiler leaves labels and nested assignment targets intact', () => {
  for (const body of [
    'label: if(a) {break label} return a',
    'let x; for ([x] of a) {} return {x}',
    'let x; [{a:{x}}] = a; return {x}',
    'let x; a ? ({x} = {x: 1}, [x] = [2]) : null; return {x}',
  ]) {
    const { code } = transform('export function f(a){' + body + '}', '/app/test.tsx', {
      bundle: true,
      expo: true,
      compilationMode: 'all',
    })
    assert.doesNotThrow(() => new vm.Script(code))
  }
})

test('An effect callback and its matching dependency list share input slots', () => {
  const values: [() => number, number[]][] = []
  const { useSum, sizes } = render('export function useSum(a,b){useEffect(()=>a+b,[b,a])}', {
    useEffect: (fn: () => number, deps: number[]) => values.push([fn, deps]),
  })
  useSum(1, 2)
  useSum(1, 2)
  useSum(2, 2)
  assert.deepEqual(sizes, [4, 4, 4])
  assert.equal(values[0][0], values[1][0])
  assert.equal(values[0][1], values[1][1])
  assert.notEqual(values[0][0], values[2][0])
  assert.notEqual(values[0][1], values[2][1])
  assert.equal(values[0][0](), 3)
  assert.equal(values[2][0](), 4)
  assert.deepEqual(Array.from(values[0][1]), [2, 1])
})

test('An effect keeps the original dependency list when the callback reads extra inputs', () => {
  const values: [() => number, number[]][] = []
  const { useSum } = render('export function useSum(a,b){useLayoutEffect(()=>a+b,[a])}', {
    useLayoutEffect: (fn: () => number, deps: number[]) => values.push([fn, deps]),
  })
  useSum(1, 2)
  useSum(1, 3)
  assert.equal(values[1][0](), 4)
  assert.equal(values[0][1], values[1][1])
})

test('A matching React ref is stable but its contents stay live inside the callback', () => {
  const ref = { current: 1 }
  const { useRead, sizes } = render(
    "import {useRef} from 'react';export function useRead(value){const box=useRef(null);return ()=>box.current+value}",
    {
      require: (id: string) =>
        id === 'react'
          ? { useRef: () => ref }
          : {
              c: (size: number) => {
                sizes.push(size)
                return cache
              },
            },
    },
  )
  const cache = Array(2).fill(Symbol.for('react.memo_cache_sentinel'))
  const read = useRead(2)
  ref.current = 4
  assert.equal(useRead(2), read)
  assert.equal(read(), 6)
  assert.deepEqual(sizes, [2, 2])
})

test('Blood lowers manual React memo hooks with equal input sets and retries failed calculations', () => {
  let calls = 0
  const { useBoth, result } = render(
    "import {useMemo,useCallback} from 'react';export function useBoth(n){const data=useMemo(()=>calculate(n),[n]);const get=useCallback(()=>data,[data]);return get}",
    {
      calculate(n: number) {
        calls++
        if (n === 0) throw Error('retry')
        return { n }
      },
    },
  )
  assert.doesNotMatch(result.code, /\["use(?:Memo|Callback)"\]/)
  const first = useBoth(1)
  assert.equal(first().n, 1)
  assert.equal(first, useBoth(1))
  assert.equal(calls, 1)
  assert.throws(() => useBoth(0), /retry/)
  assert.equal(first, useBoth(1))
  assert.equal(useBoth(3)().n, 3)
  assert.equal(calls, 3)
})

test('Unmatched dependencies, computed elements and unrelated hook implementations stay intact', () => {
  for (const [module, deps] of [
    ['react', '[a]'],
    ['react', '[a,b()]'],
    ['other', '[a,b]'],
  ]) {
    const out = compile(
      "import {useMemo} from '" +
        module +
        "';export function useValue(a,b){return useMemo(()=>a+b," +
        deps +
        ')}',
    )
    assert.match(out.code, /\["useMemo"\]/)
  }
})
