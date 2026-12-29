'use strict'
// Inspect just the __d registration portion. The checks intentionally never
// run native initialization or invoke application module factories.
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
function inspect(file) {
  const script = fs.readFileSync(file, 'utf8')
  const start = script.indexOf('\n__d(')
  const end = script.lastIndexOf('\n__d(')
  const launch = script.indexOf('\n__r(', end)
  assert.ok(start > 0 && end > start && launch > end)
  const registrations = new Map()
  const register = (factory, id, dependencies = []) => {
    assert.equal(typeof factory, 'function')
    assert.equal(registrations.has(id), false, 'duplicate module ' + id)
    assert.ok(Array.isArray(dependencies))
    registrations.set(id, dependencies)
  }
  vm.runInNewContext(
    script.slice(start, launch),
    { __d: register },
    { filename: file, timeout: 10000, contextCodeGeneration: { strings: false, wasm: false } },
  )
  let targets = 0
  for (const [id, deps] of registrations) {
    for (const child of deps)
      if (child != null) {
        assert.ok(registrations.has(child), 'missing target ' + child + ' from ' + id)
        targets++
      }
  }
  const startup = Array.from(script.slice(launch).matchAll(/__r\((\d+)\)/g), (m) => Number(m[1]))
  assert.ok(startup.length > 0 && startup.every((id) => registrations.has(id)))
  return {
    factories: registrations.size,
    targets,
    startup,
    tableHash: createHash('sha256')
      .update(JSON.stringify([...registrations]))
      .digest('hex'),
  }
}
if (require.main === module)
  for (const file of process.argv.slice(2)) console.log(path.basename(file), inspect(file))
module.exports = { inspect }
