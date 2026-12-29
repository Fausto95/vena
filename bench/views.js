'use strict'
// Inspect static native configs after the timer stops. Never invoke a
// factory. Normalize dependency slots, retaining the actual processor names.
const { parseSync } = require('oxc-parser')
const { isDeepStrictEqual } = require('node:util')
function configs(script) {
  const views = new Map()
  function value(n) {
    if (n.type === 'ObjectExpression') {
      const obj = {}
      for (const field of n.properties) {
        if (field.type === 'SpreadElement') {
          const call = field.argument
          obj['...' + value(call.callee)] = value(call.arguments[0])
        } else obj[field.key.name ?? field.key.value] = value(field.value)
      }
      return obj
    }
    if (n.type === 'MemberExpression') return 'processor:' + n.property.name
    if (n.type === 'Literal') return n.value
    throw Error('Unsupported view value ' + n.type)
  }
  for (const factory of script.split('\n__d(')) {
    if (!factory.includes('__INTERNAL_VIEW_CONFIG =')) continue
    // Recognize a destructured registry only if the same local actually
    // performs registration in this factory. Keep comparing every field.
    const alias = /\{\s*NativeComponentRegistry\s*:\s*([\w$]+)\s*\}\s*=\s*require\(/.exec(factory)
    if (
      !factory.includes('NativeComponentRegistry.get(') &&
      !(alias && factory.includes(alias[1] + '.get('))
    )
      continue
    const code = factory.slice(factory.indexOf('__INTERNAL_VIEW_CONFIG ='))
    const end = code.indexOf('};')
    const result = parseSync('view.js', 'const ' + code.slice(0, end + 2))
    if (result.errors.length) throw Error(result.errors[0].message)
    const obj = value(result.program.body[0].declarations[0].init)
    if (!obj.uiViewClassName || views.has(obj.uiViewClassName))
      throw Error('Missing or duplicate native view ' + obj.uiViewClassName)
    views.set(obj.uiViewClassName, obj)
  }
  return views
}
function compareViews(a, b) {
  const stock = configs(a),
    vena = configs(b)
  const mismatches = []
  for (const name of new Set([...stock.keys(), ...vena.keys()]))
    if (!isDeepStrictEqual(stock.get(name), vena.get(name))) mismatches.push(name)
  return { stock: stock.size, vena: vena.size, mismatches }
}
module.exports = { configs, compareViews }
