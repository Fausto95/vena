'use strict'
// Extra checks outside the timers. Never execute arbitrary application code.
// Only evaluate parser-confirmed literal data modules and explicit examples.
const { transform } = require('../build/src/compiler')
const { compile } = require('../build/src/native')
const assert = require('node:assert/strict')
const path = require('node:path')
const fs = require('node:fs')
const vm = require('node:vm')
const root = path.resolve(__dirname, '../.bench/bluesky')
const report = {
  parsed: 0,
  exportChecks: 0,
  calls: 0,
  dependenciesChecked: 0,
  dependencyDifferences: [],
}
const corpus = require('./results/corpus.json')
const { createRequire } = require('node:module')
const app = createRequire(path.join(root, 'package.json'))
const babel = app('@babel/core')
const checks = new Map([
  ['src/lib/numbers.ts', ['clamp', [-3, 0, 9], [7, 2, 10], [99, -1, 1]]],
  ['src/lib/strings/capitalize.ts', ['capitalize', ['hello'], [''], ['été']]],
  ['src/lib/strings/topics.ts', ['topicKey', ['Hello'], ['e\u0301'], ['É']]],
  ['src/components/LockScroll/index.tsx', ['LockScroll', []]],
  ['src/view/com/testing/TestCtrls.tsx', ['TestCtrls', []]],
])
function evaluate(code) {
  const module = { exports: {} }
  vm.runInNewContext(
    code,
    { module, exports: module.exports },
    { timeout: 2000, contextCodeGeneration: { strings: false, wasm: false } },
  )
  return module.exports
}
for (const name of corpus) {
  const file = path.join(root, name)
  const src = fs.readFileSync(file, 'utf8')
  const opts = { root, platform: 'ios', maps: false, emitOnly: true }
  const parsed = compile(src, file, { maps: false })
  if (!parsed) continue
  const vena = transform(src, file, opts)
  if (vena.backend !== 'blood') continue
  new vm.Script(vena.code, { filename: name })
  report.parsed++
  const stock = require('./reference').reference(src, file, opts)
  const deps = new Set()
  const ast = babel.parseSync(stock.code, { babelrc: false, configFile: false })
  babel.traverse(ast, {
    CallExpression(p) {
      if (p.node.callee.name === 'require' && p.node.arguments[0]?.type === 'StringLiteral')
        deps.add(p.node.arguments[0].value)
    },
  })
  report.dependenciesChecked++
  const expected = [...deps].sort()
  const actual = [...parsed.deps].sort()
  if (JSON.stringify(expected) !== JSON.stringify(actual))
    report.dependencyDifferences.push({ name, expected, actual })
  if (compile(src, file, { dataOnly: true, maps: false })) {
    const left = evaluate(vena.code),
      right = evaluate(stock.code)
    // Own exported JSON values, excluding ESM marker and descriptors.
    assert.deepEqual(JSON.parse(JSON.stringify(left)), JSON.parse(JSON.stringify(right)), name)
    report.exportChecks++
  } else if (checks.has(name)) {
    const [key, ...cases] = checks.get(name)
    const left = evaluate(vena.code),
      right = evaluate(stock.code)
    for (const args of cases) {
      assert.deepEqual(left[key](...args), right[key](...args), name)
      report.calls++
    }
  }
}
fs.writeFileSync(
  path.join(__dirname, 'results/verify.json'),
  JSON.stringify(report, null, 2) + '\n',
)
console.log({ ...report, dependencyDifferences: report.dependencyDifferences.length })
