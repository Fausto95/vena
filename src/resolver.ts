import fs = require('node:fs')
import path = require('node:path')

import type { Project } from './project'

type Lookup = { exists: boolean; type?: 'f' | 'd'; realPath?: string }

type Package = Record<string, unknown>

type Owner = { rootPath: string; packageJson: Package }

type Entries = Map<string, fs.Dirent>

function resolver(
  root: string,
  platform: string,
  project: Project,
  refresh = false,
  trackPackages = true,
) {
  const { app, tsconfig, settings, metro: custom } = project
  const metro = project.dependency('metro-resolver')
  const resolve = metro ? app(metro).resolve : null
  function empty() {
    const file = project.runtimeFile('metro-runtime/src/modules/empty-module.js')
    if (!file) throw Error('Cannot resolve the empty module. Install metro-runtime in the app.')
    return file
  }
  const lookups = new Map<string, Lookup>(),
    packages = new Map<string, Package | null>(),
    owners = new Map<string, Owner | null>(),
    cache = new Map<string, string>(),
    assets = new Map<string, string[]>()
  const assetExts = new Set(
    custom?.assetExts ??
      'png jpg jpeg bmp gif webp psd svg avif heic heif xml mp4 mov m4v mpeg mpg webm aac aiff caf m4a mp3 wav html pdf yaml yml otf ttf woff woff2 zip db lottie riv'.split(
        ' ',
      ),
  )
  for (const ext of settings.assetExts ?? []) assetExts.add(ext)
  const virtualRoot = path.join(root, 'node_modules/react-native-worklets/.worklets/')
  const ignored = (settings.emptyModules ?? []).map(({ from, request }) => ({
    from: from && new RegExp(from),
    request: new RegExp(request),
  }))
  const aliases = Object.entries(settings.aliases ?? {}).sort(([a], [b]) => b.length - a.length)

  function fileSystemLookup(file: string): Lookup {
    if (lookups.has(file)) return lookups.get(file)!
    const stat = fs.lstatSync(file, { throwIfNoEntry: false })
    let value: Lookup = { exists: false }
    if (stat?.isSymbolicLink()) {
      if (fs.existsSync(file)) value = fileSystemLookup(fs.realpathSync(file))
    } else if (stat) value = { exists: true, type: stat.isDirectory() ? 'd' : 'f', realPath: file }
    lookups.set(file, value)
    return value
  }

  function getPackage(file: string) {
    if (!packages.has(file))
      packages.set(
        file,
        fileSystemLookup(file).type === 'f' ? JSON.parse(fs.readFileSync(file, 'utf8')) : null,
      )
    return packages.get(file)
  }

  function owner(dir: string): Owner | null {
    if (owners.has(dir)) return owners.get(dir)!
    const pkg = getPackage(path.join(dir, 'package.json'))
    const parent = path.dirname(dir)
    const value = pkg
      ? { rootPath: dir, packageJson: pkg }
      : parent !== dir && path.basename(dir) !== 'node_modules'
        ? owner(parent)
        : null
    owners.set(dir, value)
    return value
  }

  // Assets commonly share a directory and rarely have all six scales.
  // Read its entries once rather than probing every missing variant.
  const neighbors = new Map<string, Set<string> | null>()

  function assetFile(file: string) {
    const dir = path.dirname(file)
    if (!neighbors.has(dir)) {
      try {
        neighbors.set(dir, new Set(fs.readdirSync(dir)))
      } catch {
        neighbors.set(dir, null)
      }
    }
    const names = neighbors.get(dir)
    return (!names || names.has(path.basename(file))) && fileSystemLookup(file).type === 'f'
  }
  const context = {
    allowHaste: false,
    assetExts,
    customResolverOptions: {},
    disableHierarchicalLookup: custom?.disableHierarchicalLookup ?? false,
    extraNodeModules: custom?.extraNodeModules,
    doesFileExist: (file: string) => fileSystemLookup(file).type === 'f',
    unstable_getRealPath: (file: string) => fileSystemLookup(file).realPath ?? null,
    dev: refresh,
    getPackage,
    getPackageForModule(file: string) {
      const result = owner(fileSystemLookup(file).type === 'd' ? file : path.dirname(file))
      return result && { ...result, packageRelativePath: path.relative(result.rootPath, file) }
    },
    fileSystemLookup,
    mainFields: custom?.resolverMainFields ?? ['react-native', 'browser', 'main'],
    nodeModulesPaths: custom?.nodeModulesPaths ?? [],
    preferNativePlatform: true,
    resolveAsset(dir: string, name: string, ext: string) {
      const files = ['', '@1x', '@1.5x', '@2x', '@3x', '@4x']
        .map((scale) => path.join(dir, name + scale + ext))
        .filter(assetFile)
      return files.length ? files : null
    },
    sourceExts: project.sourceExts,
    unstable_conditionNames: custom?.unstable_conditionNames ?? [],
    unstable_conditionsByPlatform: custom?.unstable_conditionsByPlatform ?? {
      ios: ['react-native'],
      android: ['react-native'],
    },
    unstable_enablePackageExports: custom?.unstable_enablePackageExports ?? true,
    unstable_logWarning() {},
  }
  const { ResolverFactory }: typeof import('oxc-resolver') = require('oxc-resolver')
  const options = {
    extensions: project.extensions,
    mainFields: context.mainFields,
    aliasFields: ['react-native', 'browser'],
    conditionNames: ['react-native', 'import'],
  }
  const imports = new ResolverFactory(options)
  const requires = imports.cloneWithOptions({
    ...options,
    conditionNames: ['react-native', 'require'],
  })
  const paths = tsconfig
    ? new ResolverFactory({ ...options, tsconfig: { configFile: tsconfig, references: 'auto' } })
    : null
  // Oxc expands paths inherited through tsconfig extends. Only coalesce
  // simple, single-target directory mappings, never fallback lists.
  const config = paths?.findTsconfigSync(path.join(root, 'index.ts'))?.tsconfig.compilerOptions
  const mappings = config?.paths ?? {}
  const wildcards = Object.entries(mappings)
    .filter(([name]) => name.includes('*'))
    .map(([name, values]) => {
      const [before, after] = name.split('*')
      return { before, after, values }
    })
    .sort((a, b) => b.before.length - a.before.length)
  type MappedPath = { absolute: string; resolved?: string }
  const mappedPaths = new Map<string, MappedPath | null>()

  // TypeScript's moduleSuffixes list may contain *both* platforms. Let
  // the platform resolver choose the file after expanding path patterns.
  function mappedPath(spec: string, esm: boolean) {
    const key = (esm ? 'i' : 'r') + spec
    const cached = mappedPaths.get(key)
    if (cached !== undefined) return cached
    let values = Object.hasOwn(mappings, spec) ? mappings[spec] : undefined
    if (!values) {
      for (const { before, after, values: targets } of wildcards) {
        if (
          !spec.startsWith(before) ||
          !spec.endsWith(after) ||
          spec.length < before.length + after.length
        )
          continue
        const part = spec.slice(before.length, spec.length - after.length)
        values = targets.map((target) => target.replace('*', () => part))
        break
      }
    }
    const candidates = values ? [...values] : []
    if (config?.baseUrl) candidates.push(path.resolve(root, config.baseUrl, spec))
    for (const target of candidates) {
      if (/\.d\.[cm]?ts$/.test(target)) continue
      const absolute = path.isAbsolute(target) ? target : path.resolve(root, target)
      const local = sourceFile(root, absolute)
      const candidate = local ? undefined : (esm ? imports : requires).sync(root, absolute)
      const found = local || candidate?.path
      if (found && !/\.d\.[cm]?ts$/.test(found)) {
        // Cache the actual file by specifier so repeat hits can return before
        // building an absolute-path cache key or scanning the directory again.
        const mapping: MappedPath = { absolute }
        if (!custom && !verify && !assetExts.has(path.extname(absolute).slice(1))) {
          mapping.resolved = found
          if (trackPackages && candidate?.packageJsonPath) getPackage(candidate.packageJsonPath)
        }
        mappedPaths.set(key, mapping)
        return mapping
      }
    }
    mappedPaths.set(key, null)
    return null
  }
  // Rewriting ./child as prefix/child is only safe if a more specific
  // rule cannot redirect the relative import to a different file.
  const aliasPaths = aliases
    .filter(
      ([name, value]) =>
        value.startsWith('.') && !aliases.some(([other]) => other.startsWith(name + '/')),
    )
    .map(([name, value]) => ({
      prefix: name + '/',
      root: path.resolve(root, value) + path.sep,
    }))
  for (const [key, values] of Object.entries(mappings ?? {})) {
    if (!key.endsWith('/*') || values.length !== 1 || !values[0].endsWith('/*')) continue
    const prefix = key.slice(0, -1)
    if (aliases.some(([name]) => prefix.startsWith(name + '/') || name.startsWith(prefix))) continue
    if (Object.keys(mappings).some((other) => other !== key && other.startsWith(prefix))) continue
    const folder = values[0].slice(0, -1)
    if (!folder.includes('/node_modules/') && path.isAbsolute(folder))
      aliasPaths.push({ prefix, root: folder })
  }
  aliasPaths.sort((a, b) => b.root.length - a.root.length)

  const canonicalDirs = new Map<string, string>()

  function canonical(file: string) {
    const d = path.dirname(file)
    if (!canonicalDirs.has(d)) canonicalDirs.set(d, fs.realpathSync.native(d))
    const dir = canonicalDirs.get(d)!
    return dir === d ? file : path.join(dir, path.basename(file))
  }

  // Fast path for siblings in a package with no object redirects. A
  // directory listing answers the ordered extension probes in one read.
  // Stop at symlinks, package boundaries and directory entry points.
  const dirs = new Map<string, { boundary: string; entries: Entries }>()

  function sourceDir(dir: string, boundary: string): Entries | undefined {
    if (dirs.has(dir)) {
      const cached = dirs.get(dir)!
      return cached.boundary === boundary ? cached.entries : undefined
    }
    if (dir !== boundary) {
      if (!dir.startsWith(boundary + path.sep)) return
      const parent = sourceDir(path.dirname(dir), boundary)
      if (!parent?.get(path.basename(dir))?.isDirectory()) return
    }
    const items = fs.readdirSync(dir, { withFileTypes: true })
    const entries = new Map(items.map((x) => [x.name, x]))
    if (dir !== boundary && entries.has('package.json')) return
    dirs.set(dir, { boundary, entries })
    return entries
  }

  function sourceFile(dir: string, spec: string) {
    const absolute = path.isAbsolute(spec)
    const base = absolute ? root : dir
    if (!absolute && !spec.startsWith('./') && !spec.startsWith('../')) return
    if (spec.endsWith('/') || spec === '.' || spec === '..') return
    const pkg = owner(base)
    if (
      !pkg ||
      typeof pkg.packageJson.browser === 'object' ||
      typeof pkg.packageJson['react-native'] === 'object'
    )
      return
    spec = path.resolve(dir, spec)
    if (
      !spec.startsWith(pkg.rootPath + path.sep) ||
      spec.slice(pkg.rootPath.length).includes('/node_modules/')
    )
      return
    const entries = sourceDir(path.dirname(spec), pkg.rootPath)
    if (!entries) return
    const name = path.basename(spec)
    if (entries.get(name)?.isFile()) return spec
    if (entries.has(name)) return
    for (const ext of options.extensions) {
      const entry = entries.get(name + ext)
      if (entry) return entry.isFile() ? spec + ext : undefined
    }
  }

  const verify = process.env.VENA_VERIFY_RESOLVER

  function find(file: string, spec: string, esm?: boolean, optional?: boolean): string | null {
    if (spec.startsWith('@oxc-project/runtime/helpers/')) return require.resolve(spec)
    // Older React Native releases expose the registry through a separate package.
    if (spec === 'react-native/asset-registry' && project.assetRegistry)
      return project.assetRegistry
    if (/^react-native-worklets\/\.worklets\/\d+\.js$/.test(spec))
      return virtualRoot + path.basename(spec)
    for (const rule of ignored)
      if (rule.request.test(spec) && (!rule.from || rule.from.test(file))) return empty()

    if (!spec.startsWith('.') && !path.isAbsolute(spec)) {
      const alias = aliases.find(([key]) => spec === key || spec.startsWith(key + '/'))
      if (alias) {
        const value = alias[1] + spec.slice(alias[0].length)
        spec = value.startsWith('.') ? path.resolve(root, value) : value
      } else if (paths && !file.includes('/node_modules/')) {
        const mapping = mappedPath(spec, !!esm)
        if (mapping?.resolved) return mapping.resolved
        if (mapping) spec = mapping.absolute
      }
    }
    if (file.endsWith('/expo/AppEntry.js') && spec === '../../App') spec = path.join(root, 'App')

    const dir = path.dirname(file)
    // Aliases expanded to absolute paths are independent of importer directory.
    const key = (custom ? file : path.isAbsolute(spec) ? '' : dir) + '\0' + spec + '\0' + esm
    const cached = cache.get(key)
    if (cached !== undefined) return cached
    const assetRequest = assetExts.has(path.extname(spec).slice(1))
    const local =
      !custom &&
      !assetRequest &&
      (path.isAbsolute(spec) || spec.startsWith('.')) &&
      sourceFile(dir, spec)
    const candidate = local
      ? { path: local }
      : (!custom || !resolve) && !assetRequest
        ? (esm ? imports : requires).sync(dir, spec)
        : undefined
    if (candidate?.path && !verify) {
      cache.set(key, candidate.path)
      if (trackPackages && candidate.packageJsonPath && !packages.has(candidate.packageJsonPath))
        getPackage(candidate.packageJsonPath)
      return candidate.path
    }
    let r
    try {
      if (custom?.resolveRequest) {
        if (!resolve) throw Error('A custom resolver requires metro-resolver in the app')
        r = custom.resolveRequest(
          { ...context, originModulePath: file, isESMImport: !!esm, resolveRequest: resolve },
          spec,
          platform,
        )
      } else if (!resolve) {
        if (!assetRequest) {
          if (optional) return null
          throw Error('No matching source. Install metro-resolver for Metro fallback resolution.')
        }
        const { dir: folder, name, ext } = path.parse(path.resolve(dir, spec))
        const files = context.resolveAsset(folder, name, ext)
        if (!files) throw Error('Missing asset')
        r = { type: 'assetFiles', filePaths: files }
      } else r = resolve({ ...context, originModulePath: file, isESMImport: !!esm }, spec, platform)
    } catch (error) {
      if (!(error instanceof Error)) throw error
      if (optional && /FailedToResolve|InvalidPackage/.test(error.constructor.name)) return null
      throw Error('Cannot resolve ' + spec + ' from ' + file + '\n' + error.message.slice(0, 400))
    }
    let target = r.filePath
    if (r.type === 'empty') target = empty()
    if (r.type === 'assetFiles') {
      if (!r.filePaths?.length) throw Error('Empty asset resolution for ' + spec)
      target = r.filePaths[0]
      assets.set(target, r.filePaths)
    }
    if (target && fileSystemLookup(target).type === 'f') target = canonical(target)
    if (!target) throw Error('Unsupported resolution ' + r.type + ' for ' + spec)
    if (candidate?.path && candidate.path !== target)
      throw Error(`Resolver mismatch for ${spec} from ${file}: ${candidate.path} vs ${target}`)
    cache.set(key, target)
    return target
  }

  function asset(file: string) {
    const base = assets.get(file)!
    const variants = ['', '@1x', '@1.5x', '@2x', '@3x', '@4x']
      .map((s) =>
        path.join(
          path.dirname(file),
          path.parse(file).name.replace(/@[\d.]+x$/, '') + s + '.' + platform + path.extname(file),
        ),
      )
      .filter(assetFile)
    const files = variants.length ? variants : base
    assets.set(file, files)
    return files
  }
  return {
    find,
    asset,
    assets,
    virtualRoot,
    packages,
    aliasPaths,
  }
}

export { resolver }
