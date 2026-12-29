import fs = require('node:fs')
import path = require('node:path')

import type { Project } from './project'

interface Asset {
  httpServerLocation: string
  name: string
  type: string
}

interface AndroidResources {
  getAndroidResourceFolderName(asset: Asset, scale: number): string
  getAndroidResourceIdentifier(asset: Asset): string
}

// Keep the same URL base used by the registry. Never derive an arbitrary
// filesystem read from a development server request.
export function resources(root: string, assets: ReadonlyMap<string, string[]>) {
  const files = new Map<string, string>()
  for (const [file, variants] of assets) {
    const dir = path.relative(root, path.dirname(file)).split(path.sep).join('/')
    const base = path.parse(file).name.replace(/@[\d.]+x$/, '')
    const ext = path.extname(file)
    for (const source of variants) {
      const scale = source.match(/@([\d.]+)x(?:\.(?:ios|android))?\.\w+$/)?.[1]
      const name = base + (scale && Number(scale) !== 1 ? '@' + scale + 'x' : '') + ext
      const url = '/assets/' + (dir ? dir + '/' : '') + name
      files.set(url, source)
    }
  }
  return files
}

export function copyResources(
  project: Project,
  platform: string,
  files: ReadonlyMap<string, string>,
  dir: string,
) {
  let android: AndroidResources | undefined
  if (platform === 'android') {
    const utils = project.dependency('@react-native/asset-utils')
    if (utils) android = project.app(utils)
    else {
      const file = project.runtimeFile(
        '@react-native/community-cli-plugin/dist/commands/bundle/assetPathUtils.js',
      )
      if (!file) throw Error('Android asset export requires the app’s React Native asset utilities')
      const legacy = project.app(file).default
      android = {
        getAndroidResourceFolderName: legacy.getAndroidResourceFolderName,
        getAndroidResourceIdentifier: legacy.getResourceIdentifier,
      }
    }
  }

  const destinations = new Map<string, string>()
  for (const [url, source] of files) {
    let target = url.slice(1).replace(/\.\.\//g, '_')
    if (android) {
      const parsed = path.posix.parse(url)
      const scale = Number(parsed.name.match(/@([\d.]+)x$/)?.[1] ?? 1)
      const asset = {
        httpServerLocation: parsed.dir,
        name: parsed.name.replace(/@[\d.]+x$/, ''),
        type: parsed.ext.slice(1),
      }
      target = path.join(
        android.getAndroidResourceFolderName(asset, scale),
        android.getAndroidResourceIdentifier(asset) + parsed.ext,
      )
    }

    const dest = path.resolve(dir, target)
    if (!dest.startsWith(path.resolve(dir) + path.sep))
      throw Error('Unsafe resource path ' + target)
    const previous = destinations.get(dest)
    if (previous && previous !== source) throw Error('Conflicting resources for ' + target)
    destinations.set(dest, source)
  }

  for (const [file, source] of destinations) {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.copyFileSync(source, file)
  }
  return destinations.size
}
