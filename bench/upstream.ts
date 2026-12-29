// Compare the allocation sizes recorded upstream, without running any fixture
// in the benchmark process. The renderer suite exercises behavior separately.
import assert = require('node:assert/strict')
import { execFileSync } from 'node:child_process'
import fs = require('node:fs')
import path = require('node:path')
import { compileFunction } from 'node:vm'
import { transform } from '../src/compiler'

const root = path.resolve(__dirname, '../..')
const source = path.join(root, '.bench/react-compiler')
const snapshots = path.join(source, 'crates/oxc_react_compiler/tests/snapshots')
const revision = execFileSync('git', ['rev-parse', 'HEAD'], {
  cwd: source,
  encoding: 'utf8',
}).trim()
const usePragmas = process.argv.includes('--fixture-modes')
const totals = {
  revision,
  mode: usePragmas ? 'fixture' : 'infer',
  fixtures: 0,
  withUpstreamCache: 0,
  sameCacheSizes: 0,
  differentCacheSizes: 0,
  missed: 0,
  upstreamUncached: 0,
  additional: 0,
  unsupported: 0,
  invalidOutput: 0,
}
const differences: object[] = []
for (const name of fs.readdirSync(snapshots).sort()) {
  if (!name.endsWith('.snap')) continue
  const snapshot = fs.readFileSync(path.join(snapshots, name), 'utf8')
  const file = /^input_file: (crates\/oxc_react_compiler\/fixtures\/[^\n]+)$/m.exec(snapshot)?.[1]
  assert.ok(file && !file.includes('..'), name)
  const expected = Array.from(snapshot.matchAll(/\b_c\d*\((\d+)\)/g), (m) => Number(m[1]))
  totals.fixtures++
  if (expected.length) totals.withUpstreamCache++
  else totals.upstreamUncached++

  const input = fs.readFileSync(path.join(source, file), 'utf8')
  const pragma = /@compilationMode:\s*["']?(infer|annotation|all)\b/.exec(
    input.split('\n', 1)[0],
  )?.[1]
  const compilationMode =
    !usePragmas || pragma === 'infer' ? 'infer' : pragma === 'annotation' ? 'annotation' : 'all'
  let code: string
  try {
    code = transform(input, '/' + file, {
      bundle: true,
      reactCompiler: true,
      compilationMode,
      expo: true,
      maps: false,
      worklets: false,
    }).code
  } catch {
    totals.unsupported++
    differences.push({ name, expected, issue: 'unsupported' })
    continue
  }
  try {
    compileFunction(code, [
      'global',
      'require',
      '_vDefault',
      '_vAll',
      'module',
      'exports',
      '_vDeps',
    ])
  } catch {
    totals.invalidOutput++
    differences.push({ name, expected, issue: 'invalid output' })
    continue
  }
  const actual = Array.from(code.matchAll(/\bconst _vM_*\d+=\(0,[^;\n]+?\.c\)\((\d+)\)/g), (m) =>
    Number(m[1]),
  )
  if (expected.join() === actual.join()) {
    if (expected.length) totals.sameCacheSizes++
    continue
  }
  if (!expected.length) totals.additional++
  else if (!actual.length) totals.missed++
  else totals.differentCacheSizes++
  differences.push({ name, expected, actual })
}

assert.ok(totals.withUpstreamCache > 0)
fs.writeFileSync(
  path.join(
    root,
    usePragmas ? '.bench/react-fixture-differences.json' : '.bench/react-differences.json',
  ),
  JSON.stringify(differences, null, 2),
)
console.log(JSON.stringify(totals, null, 2))
assert.equal(totals.invalidOutput, 0, 'Generated invalid JavaScript. See the differences report.')
