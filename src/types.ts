export interface Options {
  root?: string
  platform?: string
  maps?: boolean
  refresh?: boolean
  nativeOnly?: boolean
  minify?: boolean
  bundle?: boolean
  expo?: boolean
  workletDir?: string
  workletsRoot?: string
  worklets?: boolean
  legacyViews?: boolean
  transformer?: string
  reactCompiler?: boolean
  // 'all' is for React Compiler fixture suites. App builds infer React functions.
  compilationMode?: 'infer' | 'annotation' | 'all'
  routerRoot?: string
  publicEnv?: Record<string, string>
  aliasRoot?: string | null
  importForwarding?: { moduleNames?: string[]; relativePaths?: string[] }
  app?: 'expensify' | 'bluesky'
}

export interface BuildOptions extends Options {
  root: string
  platform: string
  entry: string
  output: string
  engine?: string
  metroConfig?: string
  localEntryOnly?: boolean
  mapOutput?: string
  incremental?: { key: string; packets: Map<string, { stamp: string; packet: Packet }> }
  workers?: number
  audit?: string
  assetsDest?: string
  onAssets?: (files: ReadonlyMap<string, string>) => void
  snapshot?: boolean
  cache?: boolean
  stableIds?: Map<string, number>
  onGraph?: (ordered: Linked[]) => void
}

export interface WorkerOptions extends Options {
  root: string
  platform: string
  bytes: boolean
  audit: boolean
}

export interface SourceMapData {
  version: 3
  mappings: string
  names: string[]
  sources: (string | null)[]
  sourcesContent?: (string | null)[]
  file?: string | null
  sourceRoot?: string
}

export interface Stage {
  code: string
  map?:
    | (Omit<SourceMapData, 'version' | 'sourceRoot'> & {
        version: number
        sourceRoot?: string | null
      })
    | string
    | null
  errors?: unknown[]
  fatal?: unknown
}

export interface Dependencies {
  deps: string[]
  esm?: boolean[]
  optional?: boolean[]
  weak?: boolean[]
}

export interface Rewritten extends Dependencies {
  code: string
  map: SourceMapData | null
}

export type Backend = 'json' | 'blood' | 'worklets' | 'refresh' | 'flow' | 'oxc' | 'asset'

export interface EmittedFile {
  path: string
  content: string
}

export interface Metadata extends Dependencies {
  backend: Backend
  files?: EmittedFile[]
  ids?: string[]
  timing?: Record<string, number>
  rc?: boolean
}

export interface Artifact extends Rewritten, Metadata {}

export interface Job {
  file: string
  virtual?: string
  assets?: string[]
}

export interface Packet extends Metadata {
  file: string
  code: string | Uint8Array
  map?: Uint8Array
  targets?: (string | null)[]
  lines: number
  read: number
  ms: number
  digest?: string
}

export interface Factory {
  id?: number
  code: string | Uint8Array
  table: (number | null)[] | Record<string, number>
}

export interface Linked extends Packet {
  id: number
  targets: (string | null)[]
  table: (number | null)[]
}

export interface Profile {
  stages: Record<string, number>
  resolveMs: number
  readWorkerMs: number
  transformWorkerMs: number
  byBackend: Partial<Record<Backend, { count: number; workerMs: number }>>
  reactCompiler: number
  memoizedModules: number
  reused?: number
  graphMs?: number
  worklets?: number
  orderAndCleanupMs?: number
  serializeMs?: number
  writeAndHashMs?: number
}

export interface Stats {
  modules: number
  edges: number
  bytes: number
  sha256: string
  map: string
  blood: number
  profile: Profile
  restored?: boolean
  snapshotSaved?: boolean
}

export type AuditRow = [string, string, (string | null)[][]]
