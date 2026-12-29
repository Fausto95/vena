import native = require('./native')
import type { SourceMapData } from './types'

const remap = require('@jridgewell/remapping')

// Work from the oldest transform outward. A single-source pair can
// be traced directly in Blood. Preserve multi-source mappings in the general path.
function compose(chain: SourceMapData[], filename: string, source: string) {
  let result: SourceMapData = chain[chain.length - 1]
  if (!result) throw Error('Missing transform map')
  for (let i = chain.length - 2; i >= 0; i--) {
    const next = chain[i]
    if (next.sources?.length === 1 && result.sources?.length === 1) {
      const mappings = native.compose(result.mappings, next.mappings, result.names?.length || 0)
      if (mappings != null) {
        result = {
          version: 3,
          sources: [filename],
          names: (result.names || []).concat(next.names || []),
          mappings,
        }
        continue
      }
    }
    result = remap([next, result], () => null)
  }
  if (result.sources.length === 1) {
    result.sources = [filename]
    result.sourcesContent = [source]
  }
  return result
}

export { compose }
