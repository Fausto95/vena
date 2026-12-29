'use strict'
// Inspect the actual emitted factories, separate from timed builds. Use
// the app's TypeScript checker as an independent lexical binding oracle.
const path = require('node:path')
const fs = require('node:fs')
const assert = require('node:assert/strict')
const ts = require('node:module').createRequire(
  path.resolve(__dirname, '../.bench/bluesky/package.json'),
)('typescript')
function verify(filename) {
  const factories = fs
    .readFileSync(filename, 'utf8')
    .split('\n__d(function(global,require,_vDefault,_vAll,module,exports,_vDeps){\n')
  const sources = new Map()
  const options = { allowJs: true, noResolve: true, noLib: true, target: ts.ScriptTarget.ESNext }
  const host = ts.createCompilerHost(options)
  host.getSourceFile = (name, lang) => sources.get(name)
  host.fileExists = (name) => sources.has(name)
  for (const [id, factory] of factories.entries()) {
    if (!id || !factory.includes('.c)(')) continue
    const name = path.resolve('factory-' + id + '.js')
    const text =
      '(function(global,require,_vDefault,_vAll,module,exports,_vDeps){\n' +
      factory.slice(0, factory.lastIndexOf('\n},')) +
      '\n})'
    sources.set(name, ts.createSourceFile(name, text, options.target, true, ts.ScriptKind.JS))
  }
  const program = ts.createProgram([...sources.keys()], options, host)
  const checker = program.getTypeChecker()
  let reads = 0,
    functions = 0
  const errors = []
  const visit = (node) => {
    if (
      ts.isCallExpression(node) &&
      node.expression.getText().startsWith('(0,') &&
      node.expression.getText().endsWith('.c)') &&
      ts.isNumericLiteral(node.arguments[0] ?? node)
    )
      functions++
    if (
      ts.isCallExpression(node) &&
      node.expression.getText() === 'Object.is' &&
      /^_vM_*\d+\[/.test(node.arguments[0]?.getText() ?? '')
    ) {
      reads++
      let id = node.arguments[1]
      while (ts.isPropertyAccessExpression(id)) id = id.expression
      const binding = checker.getSymbolAtLocation(id)?.valueDeclaration
      if (
        !binding ||
        // Function declarations are initialized on entry to their scope.
        (binding.getStart() > id.getStart() && !ts.isFunctionDeclaration(binding)) ||
        (ts.isVariableDeclaration(binding) && binding.end > id.getStart()) ||
        (ts.isBindingElement(binding) &&
          ts.findAncestor(binding, (n) => ts.isParameter(n) || ts.isVariableDeclaration(n))?.end >
            id.getStart())
      ) {
        errors.push({
          factory: path.basename(node.getSourceFile().fileName),
          line: node.getSourceFile().getLineAndCharacterOfPosition(node.getStart()).line + 1,
          name: id.getText(),
        })
      }
    }
    ts.forEachChild(node, visit)
  }
  for (const source of program.getSourceFiles()) visit(source)
  assert.ok(reads > 0)
  return { reads, functions, errors }
}
const result = {}
const input = process.argv[2]
for (const platform of input ? [path.basename(input)] : ['ios', 'android']) {
  const stats = verify(input || path.resolve(__dirname, '../dist/' + platform + '.js'))
  result[platform] = stats
  console.log(platform, { ...stats, errors: stats.errors.length }, stats.errors.slice(0, 4))
  if (stats.errors.length) process.exitCode = 1
}
if (!process.argv[2])
  fs.writeFileSync(
    path.join(__dirname, 'results/scopes.json'),
    JSON.stringify(result, null, 2) + '\n',
  )
