'use strict'
// Use the pinned app's actual dispatcher and renderer. Exercise updates
// with and without the optimizer in independent component instances.
const assert = require('node:assert/strict')
const path = require('node:path')
const { createRequire } = require('node:module')
const app = createRequire(path.resolve(__dirname, '../.bench/bluesky/package.json'))
const React = app('react')
const renderer = app('react-test-renderer')
const { transform } = require('../build/src/compiler')
const { compileFunction } = require('node:vm')
globalThis.IS_REACT_ACT_ENVIRONMENT = true
async function exercise(disable) {
  const source = [
    "import {useState} from 'react'",
    'export function Counter({label,hidden}) {',
    disable ? '"use no memo";' : '',
    'const [value,setValue] = useState(1)',
    'if(hidden)return null',
    'return <button onClick={()=>setValue(value+1)} label={label}>{value}</button>',
    '}',
  ].join('\n')
  const out = transform(source, '/probe/counter.tsx', { bundle: true, expo: true })
  assert.equal(out.deps.includes('react/compiler-runtime'), !disable)
  const exports = {}
  compileFunction(out.code, ['require', 'exports', '_vDeps'])(app, exports, out.deps)
  const el = (label, hidden = false) => React.createElement(exports.Counter, { label, hidden })
  const values = []
  let root
  await React.act(async () => {
    root = renderer.create(el('A'))
  })
  const read = () => {
    const value = root.toJSON()
    values.push(value ? [value.type, value.props.label, value.children[0]] : null)
    return value?.props.onClick
  }
  const first = read()
  await React.act(async () => root.update(el('A')))
  const second = read()
  assert.equal(first === second, !disable)
  await React.act(async () => second())
  const third = read()
  assert.notEqual(third, first)
  await React.act(async () => root.update(el('B', true)))
  read()
  await React.act(async () => root.update(el('B')))
  const fourth = read()
  await React.act(async () => fourth())
  read()
  await React.act(async () => root.unmount())
  return values
}
// Exercise projection, dispatch and list invalidation with the real dispatcher.
// Compare values across control and optimized trees and identities within each.
async function exerciseList(disable) {
  const source = [
    "import {useReducer} from 'react'",
    'function add(n, step) {return n + step}',
    'export function List(props) {',
    disable ? '"use no memo";' : '',
    'const [count, dispatch] = useReducer(add, 0)',
    'const {items} = props',
    'const rows = items.map(item => <entry key={item} value={item}/>)',
    'return <panel title={props.title} count={count} onClick={()=>dispatch(props.step)}>{rows}</panel>',
    '}',
  ].join('\n')
  const out = transform(source, '/probe/list.tsx', { bundle: true, expo: true })
  assert.equal(out.deps.includes('react/compiler-runtime'), !disable)
  const exports = {}
  compileFunction(out.code, ['require', 'exports', '_vDeps'])(app, exports, out.deps)
  const values = []
  let root
  const items = ['one', 'two']
  const el = (title, step, rows = items) =>
    React.createElement(exports.List, { title, step, items: rows })
  const read = () => {
    const props = root.root.findByType('panel').props
    values.push([props.title, props.count, props.children.map((child) => child.props.value)])
    return props
  }
  await React.act(async () => {
    root = renderer.create(el('A', 1))
  })
  const first = read()
  await React.act(async () => root.update(el('B', 1)))
  const renamed = read()
  assert.equal(first.children === renamed.children, !disable)
  assert.equal(first.onClick === renamed.onClick, !disable)
  await React.act(async () => renamed.onClick())
  const clicked = read()
  assert.equal(clicked.onClick === first.onClick, !disable)
  await React.act(async () => root.update(el('B', 3)))
  const changed = read()
  assert.notEqual(changed.onClick, clicked.onClick)
  await React.act(async () => changed.onClick())
  read()
  await React.act(async () => root.update(el('B', 3, ['three'])))
  const replaced = read()
  assert.notEqual(replaced.children, first.children)
  await React.act(async () => root.unmount())
  return values
}

async function exerciseMemo(disable) {
  const source = [
    "import {useMemo,useCallback,useEffect} from 'react'",
    'export function Card({n,title}) {',
    disable ? '"use no memo";' : '',
    'const item = useMemo(()=>({value:n}),[n])',
    'const read = useCallback(()=>item,[item])',
    'useEffect(()=>{track(n)},[n])',
    'return <panel read={read} title={title}/>',
    '}',
  ].join('\n')
  const out = transform(source, '/probe/card.tsx', { bundle: true, expo: true })
  assert.equal(out.deps.includes('react/compiler-runtime'), !disable)
  if (!disable) assert.doesNotMatch(out.code, /\["use(?:Memo|Callback)"\]/)
  const exports = {}
  const effects = []
  compileFunction(out.code, ['require', 'exports', '_vDeps', 'track'])(
    app,
    exports,
    out.deps,
    (n) => effects.push(n),
  )
  const el = (n, title) => React.createElement(exports.Card, { n, title })
  let root
  const values = []
  const read = () => {
    const props = root.root.findByType('panel').props
    values.push([props.title, props.read().value])
    return props.read
  }
  await React.act(async () => {
    root = renderer.create(el(1, 'A'))
  })
  const first = read()
  await React.act(async () => root.update(el(1, 'B')))
  assert.equal(read(), first)
  await React.act(async () => root.update(el(2, 'B')))
  assert.notEqual(read(), first)
  assert.deepEqual(effects, [1, 2])
  await React.act(async () => root.unmount())
  return values
}

async function run() {
  const control = await exercise(true)
  const optimized = await exercise(false)
  assert.deepEqual(optimized, control)
  assert.deepEqual(optimized.at(-1), ['button', 'B', '3'])
  const list = await exerciseList(false)
  assert.deepEqual(list, await exerciseList(true))
  assert.deepEqual(list.at(-1), ['B', 4, ['three']])
  const memo = await exerciseMemo(false)
  assert.deepEqual(memo, await exerciseMemo(true))
  assert.deepEqual(memo.at(-1), ['B', 2])
  console.log(
    JSON.stringify(
      {
        react: React.version,
        renderer: renderer.version,
        renders: optimized.length + list.length + memo.length,
        matchingEffects: true,
        stableList: true,
        matchingUpdates: true,
        stableCallback: true,
      },
      null,
      2,
    ),
  )
}
run().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
