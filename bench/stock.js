'use strict'
const { createRequire } = require('node:module')
const path = require('node:path')
const fs = require('node:fs')
const { createHash } = require('node:crypto')

function digest(value) {
  return createHash('sha256').update(value).digest('hex')
}

// Stock benchmark only. Use the application’s actual Metro, config, resolver, workers,
// Babel plugins, serializer and Hermes profile. No global Metro installation.
async function buildExpo(opts) {
  const { root, entry, platform, output, workers, engine, audit, minify = false } = opts
  const app = createRequire(path.join(root, 'package.json'))
  const metro = app('metro')
  const config = await metro.loadConfig({ cwd: root, maxWorkers: workers })
  config.resolver.useWatchman = false
  config.reporter = {
    update(event) {
      if (event.type === 'transformer_load_failed') console.error(event.error)
    },
  }
  const rel = (p) => p && path.relative(root, p)
  const records = []
  const hook = config.serializer.experimentalSerializerHook
  config.serializer.experimentalSerializerHook = (graph, delta) => {
    hook(graph, delta)
    for (const [file, mod] of graph.dependencies) {
      records.push([
        rel(file),
        digest(mod.output.map((o) => o.data.code).join('\n')),
        Array.from(mod.dependencies.values(), (d) => [d.data.name, rel(d.absolutePath) ?? null]),
      ])
    }
  }
  const server = await metro.runMetro(config, { watch: false })
  const stats = {}
  try {
    const options = {
      ...app('metro/private/Server').default.DEFAULT_BUNDLE_OPTIONS,
      dev: false,
      minify,
      entryFile: entry,
      platform,
      unstable_transformProfile: 'hermes-stable',
      customTransformOptions: { engine: 'hermes' },
    }
    const result = await server.build(options)
    fs.writeFileSync(output, result.code)
    fs.writeFileSync(output + '.map', result.map)
    if (audit) fs.writeFileSync(audit, JSON.stringify(records))
    const summary = {
      modules: records.length,
      edges: records.reduce((a, r) => a + r[2].length, 0),
      bytes: Buffer.byteLength(result.code),
      sha256: digest(result.code),
      map: digest(result.map),
      ...stats,
    }
    return summary
  } finally {
    await server.end()
  }
}
module.exports = { buildExpo }
