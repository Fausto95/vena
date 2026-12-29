import path = require('node:path')

import { codegen } from './codegen'
import { lowerFlow } from './flow'
import { expand } from './lingui'
import { compose } from './maps'
import { modulePass } from './modules'
import native = require('./native')
import { inlinePlatform } from './platform'
import { extractWorklets } from './source'
import type { Artifact, Options, SourceMapData, Stage, EmittedFile } from './types'

function mapFor(file: string, source: string, segments: number[][]): SourceMapData {
  const {
    GenMapping,
    addSegment,
    setSourceContent,
    toEncodedMap,
  } = require('@jridgewell/gen-mapping')
  const map = new GenMapping({ file: path.basename(file) })
  setSourceContent(map, file, source)
  for (const [gl, gc, sl, sc] of segments) addSegment(map, gl - 1, gc, file, sl - 1, sc)
  return toEncodedMap(map)
}

let oxc: typeof import('oxc-transform'), minifier: typeof import('oxc-minify')

function transform(source: string, filename: string, opts: Options = {}): Artifact {
  const {
    root = path.dirname(filename),
    refresh = false,
    maps = true,
    platform = 'ios',
    nativeOnly = false,
    bundle = false,
    minify = false,
  } = opts

  if (filename.endsWith('.json')) {
    JSON.parse(source)
    return {
      code: 'module.exports=JSON.parse(' + JSON.stringify(source) + ');',
      deps: [],
      map: maps ? mapFor(filename, source, [[1, 0, 1, 0]]) : null,
      backend: 'json',
    }
  }

  const generated = filename.includes('/.worklets/')
  const appFile = !filename.includes('/node_modules/')
  const worklet =
    opts.worklets !== false &&
    !generated &&
    (/['"]worklet['"]|react-native-(?:worklets|reanimated|gesture-handler)|\b(?:useAnimated\w+|useDerivedValue|runOnUI|withTiming|withSpring|useFrameCallback)\s*\(/.test(
      source,
    ) ||
      /node_modules\/react-native-(?:worklets|reanimated|gesture-handler)\//.test(filename))

  const data =
    (!refresh || bundle) &&
    !worklet &&
    (!bundle || appFile) &&
    native.compile(source, filename, { maps, dataOnly: bundle })
  if (data)
    return { ...data, map: maps ? mapFor(filename, source, data.map) : null, backend: 'blood' }
  if (nativeOnly) throw Error('Unsupported Blood syntax or plugin requirement in ' + filename)

  let time = performance.now()
  const timing: Record<string, number> = {}
  const tick = (name: string) => {
    const now = performance.now()
    timing[name] = now - time
    time = now
  }
  const chain: SourceMapData[] = []
  let code = source,
    files: EmittedFile[] = [],
    ids: string[] = []

  function step(result: Stage) {
    if (result.errors?.length || result.fatal)
      throw Error(filename + ' ' + JSON.stringify(result.errors?.[0] ?? result.fatal))
    code = result.code
    if (maps && result.map) {
      const map = typeof result.map === 'string' ? JSON.parse(result.map) : result.map
      if (map.version !== 3) throw Error('Unsupported map version in ' + filename)
      if (map.sourceRoot === null) delete map.sourceRoot
      chain.unshift(map)
    }
  }

  const lang: 'ts' | 'tsx' | 'jsx' = /\.[cm]?ts$/.test(filename)
    ? 'ts'
    : filename.endsWith('.tsx')
      ? 'tsx'
      : 'jsx'
  const hasFlow = lang === 'jsx' && /@flow\b/.test(source)
  const component = /\bcodegenNativeComponent\s*</.test(source)
  if (hasFlow) step(lowerFlow(filename, code, opts.legacyViews))
  else if (component) step(codegen(filename, code, opts.legacyViews))
  const hoist =
    bundle &&
    appFile &&
    !refresh &&
    worklet &&
    /\.map\(\s*\([^)]*\)\s*=>\s*\{\s*['"]worklet['"]/.test(code)
  if (hoist || (source.includes('@lingui/') && source.includes('/macro'))) {
    const expanded = expand(filename, code, lang, hoist)
    step(expanded)
    ids = expanded.ids
  }
  const lazySource =
    bundle &&
    !refresh &&
    filename.includes('/node_modules/react-native/') &&
    code.includes('require(') &&
    /__DEV__|Platform\.(?:OS|select)/.test(code)
      ? code
      : null
  tick('preprocess')

  const rc =
    bundle && opts.reactCompiler !== false && appFile && /\.[jt]sx?$/.test(filename) && !refresh
  const options: import('oxc-transform').TransformOptions = {
    lang,
    sourceType: 'unambiguous',
    jsx: { runtime: 'automatic', development: refresh, refresh },
    sourcemap: maps,
  }
  // Pre-Hermes V1 engines cannot parse class syntax or private fields.
  // Lower private fields before converting the remaining classes to ES5.
  if (opts.legacyViews && /\bclass\s/.test(code)) options.target = 'es2017'

  const define: Record<string, string> = {
    __DEV__: String(refresh),
    'process.env.NODE_ENV': JSON.stringify(refresh ? 'development' : 'production'),
    __SENTRY_DEBUG__: String(refresh),
    'Platform.OS': JSON.stringify(platform),
    'process.env.EXPO_OS': JSON.stringify(platform),
  }

  if (opts.expo && bundle && code.includes('process.env.')) {
    if (opts.routerRoot && code.includes('EXPO_ROUTER_')) {
      define['process.env.EXPO_ROUTER_APP_ROOT'] = JSON.stringify(
        path.relative(path.dirname(filename), opts.routerRoot) || '.',
      )
      define['process.env.EXPO_ROUTER_IMPORT_MODE'] = '"sync"'
    }
    for (const [key, value] of Object.entries(opts.publicEnv ?? {})) {
      define['process.env.' + key] = JSON.stringify(value)
    }
  }

  if (opts.app === 'expensify')
    define['process.env.EXPO_PUBLIC_USE_RN_FETCH'] = JSON.stringify(
      process.env.EXPO_PUBLIC_USE_RN_FETCH ?? '1',
    )

  // Worklets registers late-loaded bundles by an indirect function reference.
  // Leave the runtime dev guard in that package, as Metro retains the factory.
  if (
    filename.includes('/react-native-worklets/') &&
    /\b__workletsLazyBundleRegistrar\b/.test(code)
  )
    delete define.__DEV__
  if (worklet) {
    const result = extractWorklets(code, filename, opts, root, refresh, maps)
    if (result.changed) {
      step(result)
      files = result.files

      // The Worklets plugin has erased types. A second TS erasure would
      // remove imports that were moved into a generated factory.
      options.lang = 'jsx'
    }
  }
  tick('worklets')

  const constants = /__DEV__|process\.env\.|__SENTRY_DEBUG__|Platform\.OS/.test(code)
  if (!generated || constants) {
    step(
      (oxc ??= require('oxc-transform')).transformSync(filename, code, {
        ...options,
        define: bundle && (!rc || constants) ? define : undefined,
      }),
    )
  }

  const inline =
    bundle &&
    !refresh &&
    (/Platform\.(?:OS|select)/.test(code) ||
      (filename.includes('/node_modules/@sentry/') && code.includes('DEBUG_BUILD'))) &&
    inlinePlatform(filename, code, platform)
  if (inline) step(inline)

  // Keep platform-guarded JSX available to React inference unless the
  // platform choice can change graph edges or translation descriptors.
  const prune = inline && (!rc || ids.length || /\b(?:require|import)\s*\(/.test(code))
  if (bundle && !refresh && (prune || minify || /\bconsole\./.test(code))) {
    step(
      (minifier ??= require('oxc-minify')).minifySync(filename, code, {
        mangle: false,
        compress: { dropConsole: appFile, unused: !!inline, joinVars: false, sequences: false },
        codegen: { removeWhitespace: minify },
        sourcemap: maps,
      }),
    )
  }
  if (bundle && /\basync\s*(?:function\s*)?\*|\bfor\s+await\s*\(/.test(code)) {
    step(
      (oxc ??= require('oxc-transform')).transformSync(filename, code, {
        lang: 'js',
        sourceType: 'unambiguous',
        sourcemap: maps,
        target: 'es2017',
      }),
    )
  }

  if (opts.legacyViews && /\bclass\s/.test(code)) {
    const ts: typeof import('typescript') = require('typescript')
    const lowered = ts.transpileModule(code, {
      fileName: 'source.js',
      compilerOptions: {
        allowJs: true,
        target: ts.ScriptTarget.ES5,
        module: ts.ModuleKind.ESNext,
        downlevelIteration: true,
        sourceMap: maps,
      },
    })
    step({
      code: lowered.outputText.replace(/\/\/# sourceMappingURL=source\.js\.map\s*$/, ''),
      map: lowered.sourceMapText,
    })
  }

  tick('syntax')
  const result = modulePass(filename, code, {
    ...opts,
    mapped: chain.length > 0,
    react: rc,
    original: rc ? source : null,
    lazySource,
  })
  step(result)
  tick('modulesAndReact')
  if (maps) {
    result.map = compose(chain, filename, source)
  }
  tick('maps')

  return {
    ...result,
    timing,
    files,
    ids,
    rc,
    backend: files.length ? 'worklets' : refresh ? 'refresh' : hasFlow ? 'flow' : 'oxc',
  }
}

export { transform, mapFor }
