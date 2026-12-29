import fs = require('node:fs')
import { createRequire } from 'node:module'
import path = require('node:path')
import { parseEnv } from 'node:util'
import type { MetroSettings } from './metro'

interface Settings {
  entry?: string
  expo?: boolean
  reactCompiler?: boolean
  aliases?: Record<string, string>
  sourceExts?: string[]
  assetExts?: string[]
  routerRoot?: string
  metroConfig?: string
  transformer?: string
}

const isFile = (file: string) => fs.statSync(file, { throwIfNoEntry: false })?.isFile()

function resolveFrom(app: NodeJS.Require, spec: string) {
  try {
    return app.resolve(spec)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code !== 'MODULE_NOT_FOUND' && code !== 'ERR_PACKAGE_PATH_NOT_EXPORTED') throw error
  }
}

interface ExpoConfig {
  name?: string
  slug?: string
  sdkVersion?: string
  version?: string
  experiments?: { reactCompiler?: boolean }
  plugins?: (string | [string, { root?: string }])[]
}

function expoConfig(root: string): ExpoConfig {
  for (const name of ['app.config.json', 'app.json']) {
    const file = path.join(root, name)
    if (!isFile(file)) continue
    const config = JSON.parse(fs.readFileSync(file, 'utf8'))
    return config.expo ?? config
  }
  return {}
}

// Only expose public client values to the compiler. Keep configuration local
// to this build, including when a dev session reloads an edited env file.
function publicEnvironment(root: string, refresh: boolean, env = process.env) {
  const values: Record<string, string> = {}
  if (env.EXPO_NO_CLIENT_ENV_VARS === '1') return values

  function collect(source: NodeJS.ProcessEnv) {
    for (const [key, value] of Object.entries(source)) {
      if (value !== undefined && /^EXPO_PUBLIC_[A-Za-z0-9_]+$/.test(key)) values[key] = value
    }
  }

  if (env.EXPO_NO_DOTENV !== '1') {
    const mode = refresh ? 'development' : 'production'
    for (const name of ['.env', '.env.' + mode, '.env.local', '.env.' + mode + '.local']) {
      const file = path.join(root, name)
      if (isFile(file)) collect(parseEnv(fs.readFileSync(file, 'utf8')))
    }
  }
  collect(env)
  return values
}

function loadProject(root: string, platform: string) {
  const manifest = path.join(root, 'package.json')
  const app = createRequire(manifest)
  const pkg = JSON.parse(fs.readFileSync(manifest, 'utf8'))
  const config = path.join(root, 'vena.config.json')
  const settings: Settings = isFile(config) ? JSON.parse(fs.readFileSync(config, 'utf8')) : {}
  const installed = (name: string) => resolveFrom(app, name + '/package.json')
  const rn = installed('react-native')
  const expoPackage = installed('expo')
  const expensify =
    pkg.name === 'new.expensify' && isFile(path.join(root, 'config/repack/expoVirtualEnv.ts'))
  const bluesky = pkg.name === 'bsky.app' && isFile(path.join(root, 'src/platform/crypto.ts'))

  const expo =
    settings.expo ??
    !!(
      expoPackage &&
      (pkg.dependencies?.expo ||
        pkg.devDependencies?.expo ||
        pkg.main?.startsWith('expo') ||
        bluesky ||
        expensify)
    )
  const configExpo = expo ? expoConfig(root) : {}
  const router = configExpo.plugins?.find(
    (plugin) => Array.isArray(plugin) && plugin[0] === 'expo-router',
  )
  const routeFolder = Array.isArray(router) ? router[1]?.root : undefined
  const compiler = !!resolveFrom(app, 'react/compiler-runtime')
  const requestedCompiler = settings.reactCompiler ?? configExpo.experiments?.reactCompiler
  if (requestedCompiler && !compiler)
    throw Error('React Compiler requires react/compiler-runtime in ' + root)
  const reactCompiler = requestedCompiler ?? compiler
  const worklets = !!resolveFrom(app, 'react-native-worklets/plugin-oxc')
  const sourceExts = [
    ...new Set([
      ...(settings.sourceExts ?? []),
      'ts',
      'tsx',
      'mjs',
      'js',
      'jsx',
      'json',
      'cjs',
      'scss',
      'sass',
      'css',
    ]),
  ]
  const extensions = sourceExts.flatMap((ext) => [
    '.' + platform + '.' + ext,
    '.native.' + ext,
    '.' + ext,
  ])
  const routerRoot = path.resolve(
    root,
    settings.routerRoot ??
      routeFolder ??
      (fs.existsSync(path.join(root, 'src/app')) ? 'src/app' : 'app'),
  )
  const tsconfig = ['tsconfig.json', 'jsconfig.json'].map((f) => path.join(root, f)).find(isFile)

  // Look beside the app first. Strict and hoisted installs can put Metro
  // under the framework or its CLI instead of the application's node_modules.
  const providers = [app]

  function lookup(spec: string) {
    for (const provider of providers) {
      const file = resolveFrom(provider, spec)
      if (file) return file
    }
  }
  let extended = false

  function dependency(spec: string) {
    const direct = lookup(spec)
    if (direct || extended) return direct
    extended = true
    for (const file of [rn, expoPackage]) if (file) providers.push(createRequire(file))
    for (const pkg of ['@react-native/metro-config', '@expo/metro-config', 'metro']) {
      const file = lookup(pkg + '/package.json')
      if (file) providers.push(createRequire(file))
    }
    return lookup(spec)
  }

  function runtimeFile(name: string) {
    const local = path.join(root, 'node_modules', name)
    if (isFile(local)) return local
    const parts = name.split('/')
    const prefix = parts.splice(0, name.startsWith('@') ? 2 : 1).join('/')
    const manifest = dependency(prefix + '/package.json')
    if (!manifest) return
    const file = path.join(path.dirname(manifest), ...parts)
    if (isFile(file)) return file
  }

  function entry(override?: string): string {
    const { extensions } = project
    const requested = override || settings.entry || pkg.main
    const name = requested || 'index'
    const file = path.resolve(root, name)
    const candidates = [
      file,
      ...extensions.map((ext) => file + ext),
      ...extensions.map((ext) => path.join(file, 'index' + ext)),
    ]
    const found = candidates.find(isFile)
    if (found) return fs.realpathSync(found)
    if (requested) {
      const target =
        resolveFrom(app, name) ??
        (name.startsWith('node_modules/') ? resolveFrom(app, name.slice(13)) : undefined)
      if (target && path.isAbsolute(target)) return target
    } else if (expo && expoPackage) {
      const expoEntry = path.join(path.dirname(expoPackage), 'AppEntry.js')
      if (isFile(expoEntry) && extensions.some((ext) => isFile(path.join(root, 'App' + ext))))
        return expoEntry
    }
    throw Error(
      'Cannot find entry ' +
        name +
        ' in ' +
        root +
        '. Pass a file, set package.json main, or configure vena.config.json.',
    )
  }

  const project = {
    app,
    root,
    platform,
    metro: undefined as MetroSettings | undefined,
    transformer: settings.transformer ? app.resolve(settings.transformer) : undefined,
    entry,
    settings,
    runtimeFile,
    dependency,
    expo,
    expoPackage,
    worklets,
    legacyViews: !!rn && !resolveFrom(app, 'react-native/unstable-internals-do-not-use'),
    assetRegistry: resolveFrom(app, 'react-native/asset-registry')
      ? undefined
      : dependency('@react-native/assets-registry/registry'),
    reactCompiler,
    sourceExts,
    extensions,
    routerRoot,
    tsconfig,
    expensify,
    bluesky,
  }
  return project
}

export type Project = ReturnType<typeof loadProject>
export { expoConfig, loadProject, publicEnvironment }
