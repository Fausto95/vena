import { hash } from 'node:crypto'
import fs = require('node:fs')
import path = require('node:path')

// A context is a virtual CommonJS factory. Each case uses a static loader,
// so traversal, weak references and platform resolution stay in the graph.
export function contextModule(
  owner: string,
  spec: string,
  root: string,
  routerRoot: string,
  platform: string,
) {
  const [folder, recursive, pattern, mode]: [string, boolean, string, string] = JSON.parse(
    spec.slice('vena:context:'.length),
  )
  const directory = path.resolve(path.dirname(owner), folder)
  const relative = path.relative(root, directory)
  if (relative === '..' || relative.startsWith('..' + path.sep))
    throw Error('Context outside app root: ' + directory)

  const split = pattern.lastIndexOf('/')
  const regex = new RegExp(pattern.slice(1, split), pattern.slice(split + 1))
  const asyncMode = mode === 'lazy' || mode === 'lazy-once'
  if (!['sync', 'eager', 'lazy', 'lazy-once'].includes(mode))
    throw Error('Unsupported require.context mode ' + mode)

  const keys: string[] = []

  function visit(dir: string) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue
      const file = path.join(dir, entry.name)
      if (entry.isDirectory() && recursive) visit(file)
      if (!entry.isFile()) continue
      const key = './' + path.relative(directory, file).split(path.sep).join('/')
      regex.lastIndex = 0
      if (!regex.test(key)) continue
      const variant = /\.(android|ios|web)\.[jt]sx?$/.exec(key)
      if (directory === routerRoot && variant && variant[1] !== platform) continue
      keys.push(key)
    }
  }

  visit(directory)
  keys.sort()
  const cases = keys.map((key) => {
    const load =
      (asyncMode ? 'import(' : 'require(') + JSON.stringify(path.join(directory, key)) + ')'
    return (
      'case ' +
      JSON.stringify(key) +
      ':return ' +
      (mode === 'eager' ? 'Promise.resolve().then(()=>' + load + ')' : load) +
      ';'
    )
  })
  const code =
    'function context(key){switch(key){' +
    cases.join('\n') +
    'default:throw Error("Unknown context key "+key)}}\n' +
    'context.keys=()=>' +
    JSON.stringify(keys) +
    ';module.exports=context;'
  const id = hash('sha256', owner + '\0' + spec)
  return { file: path.join(root, '.vena-context-' + id + '.js'), code }
}
