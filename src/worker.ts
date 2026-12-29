import { hash } from 'node:crypto'
import fs = require('node:fs')
import { parentPort, workerData } from 'node:worker_threads'

import { buildAsset } from './asset'
import { transform } from './compiler'
import { compose } from './maps'
import type { Artifact, Job, Packet, SourceMapData, WorkerOptions } from './types'

if (!parentPort) throw Error('Worker port unavailable')

const port = parentPort
const options: WorkerOptions = workerData

interface Adapter {
  transform(input: { src: string; filename: string; options: WorkerOptions }): {
    code: string
    map?: SourceMapData
  }
}
const adapter: Adapter | undefined = options.transformer ? require(options.transformer) : undefined

function compileFile(source: string, file: string, virtual: boolean) {
  if (!adapter || virtual) return transform(source, file, options)
  const input = adapter.transform({ src: source, filename: file, options })
  if (typeof input?.code !== 'string')
    throw Error('Vena transformers must return synchronous JavaScript or TypeScript source in code')
  const result = transform(input.code, file, options)
  if (input.map && result.map) result.map = compose([result.map, input.map], file, source)
  return result
}

function processJob({ file, virtual, assets }: Job, transfer: ArrayBuffer[]): Packet {
  const start = performance.now()
  const source = assets ? '' : (virtual ?? fs.readFileSync(file, 'utf8'))
  const read = performance.now()

  const result: Artifact = assets
    ? buildAsset(options.root, file, assets)
    : compileFile(source, file, virtual !== undefined)

  const map = result.map ? JSON.stringify(result.map) : ''
  const codeLength = options.bytes ? Buffer.byteLength(result.code) : 0
  const lines = result.code.match(/\r\n?|\n|\u2028|\u2029/g)?.length ?? 0

  // Keep the map and code on one transferable allocation, outside Node's buffer pool.
  const buffer = Buffer.allocUnsafeSlow(codeLength + Buffer.byteLength(map))
  if (map) buffer.write(map, codeLength)
  if (options.bytes) buffer.write(result.code, 0, codeLength)
  transfer.push(buffer.buffer)

  const code = options.bytes ? buffer.subarray(0, codeLength) : result.code
  const digest = options.audit ? hash('sha256', code) : undefined

  return {
    backend: result.backend,
    deps: result.deps,
    esm: result.esm,
    optional: result.optional,
    weak: result.weak,
    timing: result.timing,
    rc: result.rc,
    files: result.files?.length ? result.files : undefined,
    file,
    code,
    lines,
    digest,
    map: map ? buffer.subarray(codeLength) : undefined,
    read: read - start,
    ms: performance.now() - read,
  }
}

port.on('message', (batch: Job[]) => {
  const values: Packet[] = []
  const transfer: ArrayBuffer[] = []

  for (const job of batch) {
    try {
      values.push(processJob(job, transfer))
    } catch (error) {
      const message = error instanceof Error ? (error.stack ?? error.message) : String(error)
      port.postMessage([{ file: job.file, error: message }])
      return
    }
  }

  port.postMessage(values, transfer)
})
