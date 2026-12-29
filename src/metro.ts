import path = require('node:path')
import type { Project } from './project'

interface Resolution {
  type: 'sourceFile' | 'assetFiles' | 'empty'
  filePath?: string
  filePaths?: string[]
}

export type ResolveRequest = (
  context: Record<string, unknown> & { originModulePath: string; resolveRequest: ResolveRequest },
  request: string,
  platform: string,
) => Resolution

export interface MetroSettings {
  sourceExts?: string[]
  assetExts?: string[]
  extraNodeModules?: Record<string, string>
  nodeModulesPaths?: string[]
  resolverMainFields?: string[]
  disableHierarchicalLookup?: boolean
  unstable_enablePackageExports?: boolean
  unstable_conditionNames?: string[]
  unstable_conditionsByPlatform?: Record<string, string[]>
  resolveRequest?: ResolveRequest
}

// Loading executable project configuration is explicit. A config can import
// its own Metro defaults. Keep its resolver on the host, outside the workers.
export async function configure(project: Project, file?: string) {
  const name = file ?? project.settings.metroConfig
  if (!name) return
  const filename = project.app.resolve(path.resolve(project.root, name))
  delete require.cache[filename]
  const mod = project.app(filename)
  const exported = mod.default ?? mod
  const config = await (typeof exported === 'function'
    ? exported({ projectRoot: project.root })
    : exported)
  const resolver: MetroSettings = config.resolver ?? {}
  project.metro = resolver
  if (resolver.sourceExts) {
    project.sourceExts = [
      ...new Set([...(project.settings.sourceExts ?? []), ...resolver.sourceExts]),
    ]
    project.extensions = project.sourceExts.flatMap((ext) => [
      '.' + project.platform + '.' + ext,
      '.native.' + ext,
      '.' + ext,
    ])
  }
  if (config.transformer?.venaTransformerPath)
    project.transformer = project.app.resolve(config.transformer.venaTransformerPath)
}
