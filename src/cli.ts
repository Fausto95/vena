#!/usr/bin/env node
import fs = require('node:fs')
import path = require('node:path')
import { parseArgs } from 'node:util'

const usage = `vena compile src/Card.tsx --out dist/Card.js [--native-only] [--refresh]
vena bundle [entry] --root APP --platform ios --out dist/main.js [--minify] [--snapshot]
vena bundle --entry-file index.js --bundle-output dist/main.js --assets-dest dist/res
vena portable index.ts --out dist/main.js [--watch] [--no-cache] [--native-only] [--no-map]
vena dev --root APP [--port 8081]

Entry files are relative to --root. Output paths are relative to the shell.
bundle and dev use the selected app’s React Native runtime and resolver.`

async function main() {
  // React Native build scripts spell booleans as "--dev false".
  const args: string[] = []
  const raw = process.argv.slice(2)
  if (raw[0] === 'export:embed') raw[0] = 'bundle'
  for (let i = 0; i < raw.length; i++) {
    const flag = raw[i]
    if ((flag === '--dev' || flag === '--minify') && ['true', 'false'].includes(raw[i + 1])) {
      if (raw[++i] === 'true') args.push(flag)
    } else args.push(flag)
  }

  const {
    values: v,
    positionals: [cmd, positional, ...rest],
  } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      root: { type: 'string', default: '.' },
      platform: { type: 'string', default: 'ios' },
      out: { type: 'string', short: 'o' },
      port: { type: 'string', default: '8081' },
      workers: { type: 'string' },
      config: { type: 'string' },
      verbose: { type: 'boolean' },
      // Native autolinking belongs to the surrounding Xcode/Gradle build.
      // Accept their metadata flags without executing shell commands.
      'config-cmd': { type: 'string' },
      'load-config': { type: 'string' },
      'entry-file': { type: 'string' },
      'bundle-output': { type: 'string' },
      'sourcemap-output': { type: 'string' },
      'assets-dest': { type: 'string' },
      'max-workers': { type: 'string' },
      'reset-cache': { type: 'boolean' },
      dev: { type: 'boolean' },
      watch: { type: 'boolean' },
      snapshot: { type: 'boolean' },
      'no-cache': { type: 'boolean' },
      'no-map': { type: 'boolean' },
      'native-only': { type: 'boolean' },
      refresh: { type: 'boolean' },
      minify: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  })
  if (v.help || !cmd) return console.log(usage)
  if (
    rest.length ||
    !['ios', 'android'].includes(v.platform) ||
    !['bundle', 'portable', 'dev', 'compile'].includes(cmd)
  )
    throw Error(usage)
  const entry = positional ?? v['entry-file']
  const out = v.out ?? v['bundle-output']
  const count = v.workers ?? v['max-workers']
  const root = fs.realpathSync(v.root),
    platform = v.platform
  const workers = count ? Number(count) : undefined
  if (workers != null && (!Number.isInteger(workers) || workers < 1))
    throw Error('Invalid worker count')
  const metroConfig = v.config && path.resolve(root, v.config)
  const mode = cmd === 'dev' || v.refresh || v.dev ? 'development' : 'production'
  process.env.NODE_ENV = mode
  if (cmd === 'dev') {
    process.chdir(root)
    const port = Number(v.port)
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('Invalid port')
    await require('./dev').serve({ root, port, workers, metroConfig })
    return console.log('Vena listening at http://127.0.0.1:' + port)
  }

  if (!out || (!entry && cmd !== 'bundle')) throw Error(usage)
  // Bundle entries may use extensions provided by an async Metro config.
  const input = entry ?? ''
  const output = path.resolve(out)
  const filename = path.resolve(root, input)
  if (cmd !== 'bundle' && output === filename) throw Error('Output must differ from the input')

  const opts = {
    root,
    entry: input,
    platform,
    output,
    workers,
    nativeOnly: !!v['native-only'],
    maps: !v['no-map'],
    cache: !v['no-cache'],
  }

  fs.mkdirSync(path.dirname(output), { recursive: true })
  if (cmd === 'bundle') {
    if (v['native-only'] || v['no-map'] || v.watch || v.refresh)
      throw Error('Use portable for standalone flags, or dev for Fast Refresh')
    const assetsDest = v['assets-dest'] ? path.resolve(v['assets-dest']) : undefined
    const mapOutput = v['sourcemap-output'] ? path.resolve(v['sourcemap-output']) : undefined
    if (mapOutput === output) throw Error('Source map must use a separate path')

    process.chdir(root)
    const stats = await require('./expo').buildExpo({
      ...opts,
      engine: 'vena',
      metroConfig,
      minify: !!v.minify,
      snapshot: !!v.snapshot && !v['reset-cache'],
      assetsDest,
      mapOutput,
      refresh: !!v.dev,
    })
    if (mapOutput && mapOutput !== output + '.map') {
      fs.mkdirSync(path.dirname(mapOutput), { recursive: true })
      fs.copyFileSync(output + '.map', mapOutput)
    }
    console.log(JSON.stringify(stats))
  } else if (cmd === 'portable') {
    const { buildPortable, watchPortable } = require('./portable')
    if (v.watch) watchPortable(opts)
    else console.log(JSON.stringify(buildPortable(opts)))
  } else {
    const { transform } = require('./compiler')
    const result = transform(fs.readFileSync(filename, 'utf8'), filename, {
      ...opts,
      refresh: v.refresh,
      workletDir: './' + path.basename(output) + '.worklets/',
    })
    for (const generated of result.files ?? []) {
      const dir = output + '.worklets'
      fs.mkdirSync(dir, { recursive: true })
      const worklet = transform(
        generated.content,
        path.join(root, 'node_modules', generated.path),
        { root, platform, maps: false, workletDir: './' },
      )
      fs.writeFileSync(path.join(dir, path.basename(generated.path)), worklet.code)
    }
    fs.writeFileSync(
      output,
      result.code +
        (opts.maps
          ? '\n//# sourceMappingURL=' + encodeURIComponent(path.basename(output)) + '.map\n'
          : '\n'),
    )
    if (opts.maps) fs.writeFileSync(output + '.map', JSON.stringify(result.map))
    console.log(
      JSON.stringify({
        backend: result.backend,
        dependencies: result.deps,
        bytes: Buffer.byteLength(result.code),
      }),
    )
  }
}
main().catch((e) => {
  console.error(e.stack || e)
  process.exitCode = 1
})
