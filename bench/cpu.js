'use strict'
// V8 sampled self time by owning package. Use sample counts rather than
// summing inclusive flamegraph frames, which would double count callees.
const fs = require('node:fs')
const path = require('node:path')
function bucket(frame) {
  const u = frame.url || ''
  const name = u.split('/node_modules/').pop()
  if (u.includes('/node_modules/'))
    return name
      .split('/')
      .slice(0, name.startsWith('@') ? 2 : 1)
      .join('/')
  if (u.startsWith('node:')) return 'node'
  if (u.includes('/src/')) return 'Vena'
  return frame.functionName || 'native'
}
const result = { main: {}, workers: {} }
for (const filename of fs.readdirSync(process.argv[2]).filter((f) => f.endsWith('.cpuprofile'))) {
  const { nodes, samples } = JSON.parse(fs.readFileSync(path.join(process.argv[2], filename)))
  const types = new Map(nodes.map((n) => [n.id, bucket(n.callFrame)]))
  const table = filename.split('.').at(-3) === '0' ? result.main : result.workers
  for (const id of samples) {
    const k = types.get(id)
    table[k] = (table[k] || 0) + 1
  }
}
for (const [lane, table] of Object.entries(result)) {
  const all = Object.values(table).reduce((a, b) => a + b, 0)
  const busy = all - (table['(idle)'] || 0)
  result[lane] = {
    samples: all,
    nonIdle: busy,
    top: Object.fromEntries(
      Object.entries(table)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 30),
    ),
  }
}
console.log(JSON.stringify(result, null, 2))
