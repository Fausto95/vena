// Worklets performs extraction before JSX and module lowering. A corpus
// runner may supply an isolated, lockfile-pinned native plugin directory.
import { createRequire } from 'node:module'
import path = require('node:path')

import type { Stage, EmittedFile, Options } from './types'

interface Plugin {
  transform(
    code: string,
    filename: string,
    options: {
      envName: string
      disableSourceMaps: boolean
      importForwarding?: Options['importForwarding']
    },
  ): Stage & { changed: boolean; files: EmittedFile[] }
}

const workletPlugins = new Map<string, Plugin>()

function extractWorklets(
  code: string,
  filename: string,
  opts: Options,
  root: string,
  refresh: boolean,
  maps: boolean,
) {
  const pluginRoot = opts.workletsRoot ?? root
  if (!workletPlugins.has(pluginRoot))
    workletPlugins.set(
      pluginRoot,
      createRequire(path.join(pluginRoot, 'package.json'))('react-native-worklets/plugin-oxc'),
    )
  return workletPlugins.get(pluginRoot)!.transform(code, filename, {
    importForwarding: opts.importForwarding,
    envName: refresh ? 'development' : 'production',
    disableSourceMaps: !maps,
  })
}

export { extractWorklets }
