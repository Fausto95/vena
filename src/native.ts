import type { Options, Rewritten, Factory, SourceMapData } from './types'

type ModuleOptions = Options & {
  mapped?: boolean
  react?: boolean
  original?: string | null
  lazySource?: string | null
}

type RecordInfo = { spec: string; esm: boolean; optional: boolean; weak: boolean }

type Item = { key: string; value: string }

type Lowering = { op: string; name: string; arg: string; items: Item[] }

const run: (op: number, input: Buffer, out: Buffer) => number = require('../vena.node')

function call(op: number, input: Buffer, extra = 128) {
  let out = Buffer.allocUnsafe(Math.max(256, input.length + extra))
  let size = run(op, input, out)
  if (size === 0) return null
  if (size > out.length) {
    out = Buffer.allocUnsafe(size)
    if (run(op, input, out) !== size) throw Error('Inconsistent native output length')
  }
  return out.subarray(0, size)
}

// Blood reports byte offsets. Source maps use UTF-16 code units, including
// surrogate pairs, and treat CRLF as a single newline.
function positions(bytes: Buffer) {
  let offset = 0,
    line = 1,
    col = 0
  return (next: number) => {
    const lines = bytes.toString('utf8', offset, next).split(/\r\n?|\n|\u2028|\u2029/)
    offset = next
    line += lines.length - 1
    col = lines.length === 1 ? col + lines[0].length : lines.at(-1)!.length
    return [line, col]
  }
}

function compile(
  source: string | Buffer,
  filename: string,
  { dataOnly = false, prefix = '', suffix = '', maps = true } = {},
) {
  const input = Buffer.isBuffer(source) ? source : Buffer.from(source)
  const flags =
    Number(/\.[cm]?tsx?$/.test(filename)) | (/x$|\.js$/.test(filename) ? 2 : 0) | (dataOnly ? 4 : 0)
  const buf = call(flags, input)
  if (!buf) return null
  const head =
    prefix +
    (buf.readUInt32LE(0)
      ? '"use strict";Object.defineProperty(exports,"__esModule",{value:true});'
      : '')
  const end = 8 + buf.readUInt32LE(4)
  const count = buf.readUInt32LE(end)
  let cursor = end + 4
  const deps = new Set<string>()
  for (let i = 0; i < count; i++) {
    const len = buf.readUInt32LE(cursor)
    cursor += 4
    deps.add(buf.toString('utf8', cursor, cursor + len))
    cursor += len
  }
  const code = head + buf.toString('utf8', cursor) + suffix
  const map = []
  if (maps) {
    const original = positions(input),
      generated = positions(Buffer.from(code))
    const offset = Buffer.byteLength(head)
    for (let i = 8; i < end; i += 8) {
      map.push([...generated(offset + buf.readUInt32LE(i)), ...original(buf.readUInt32LE(i + 4))])
    }
  }
  return { code, deps: [...deps], map }
}

function order<T extends string | number>(
  graph: ReadonlyMap<T, readonly (T | null)[]>,
  entry: T,
): T[] {
  const files = [entry, ...Array.from(graph.keys()).filter((p) => p !== entry)]
  const ids = new Map(files.map((file, i) => [file, i]))
  const words = [files.length]
  for (const file of files) {
    const mark = words.push(0) - 1
    for (const target of graph.get(file)!) {
      if (target !== null && ids.has(target)) words.push(ids.get(target)!)
    }
    words[mark] = words.length - mark - 1
  }
  const buf = Buffer.allocUnsafe(words.length * 4)
  words.forEach((v, i) => buf.writeUInt32LE(v, i * 4))
  const output = call(8, buf)
  if (!output) throw Error('Invalid graph')
  const result: T[] = []
  for (let i = 0; i < output.length; i += 4) result.push(files[output.readUInt32LE(i)])
  return result
}

function link(
  modules: Factory[],
  metro?: boolean,
  asBytes?: false,
  prefix?: string,
  suffix?: string,
): string

function link(
  modules: Factory[],
  metro: boolean,
  asBytes: true,
  prefix?: string,
  suffix?: string,
): Buffer

function link(
  modules: Factory[],
  metro = false,
  asBytes = false,
  prefix = '',
  suffix = '',
): string | Buffer {
  // Bundle workers already transfer UTF-8 bytes. Allocate the frame once
  // and write ASCII tables directly, without thousands of tiny buffers.
  // A Buffer crossing a worker port arrives as a plain Uint8Array.
  if (metro && asBytes && modules.every((m) => m.code instanceof Uint8Array)) {
    let size = 4
    const tables = modules.map((m) => {
      const table = m.id + ',' + JSON.stringify(m.table)
      size += 8 + m.code.length + Buffer.byteLength(table)
      return table
    })
    const frame = Buffer.allocUnsafe(size)
    let pos = frame.writeUInt32LE(modules.length, 0)
    for (let i = 0; i < modules.length; i++) {
      const code = modules[i].code as Uint8Array
      pos = frame.writeUInt32LE(code.length, pos)
      frame.set(code, pos)
      pos += code.length
      const n = frame.write(tables[i], pos + 4)
      frame.writeUInt32LE(n, pos)
      pos += n + 4
    }
    return linkFrame(frame, modules.length, metro, asBytes, prefix, suffix)
  }
  const parts: Uint8Array[] = []

  function word(value: number) {
    const buf = Buffer.allocUnsafe(4)
    buf.writeUInt32LE(value)
    parts.push(buf)
  }
  word(modules.length)
  for (const mod of modules) {
    for (const field of [mod.code, (metro ? mod.id + ',' : '') + JSON.stringify(mod.table)]) {
      const buf = typeof field === 'string' ? Buffer.from(field) : field
      word(buf.length)
      parts.push(buf)
    }
  }
  return linkFrame(Buffer.concat(parts), modules.length, metro, asBytes, prefix, suffix)
}

function linkFrame(
  input: Buffer,
  count: number,
  metro: boolean,
  asBytes: boolean,
  prefix: string,
  suffix: string,
) {
  if (prefix || suffix) {
    const op = metro ? 11 : 9
    const start = Buffer.byteLength(prefix)
    const cap = input.length + count * 80
    const buf = Buffer.allocUnsafe(start + cap + Buffer.byteLength(suffix))
    buf.write(prefix)
    const n = run(op, input, buf.subarray(start, start + cap))
    if (!n || n > cap) throw Error('Invalid link frame')
    const end = start + n + buf.write(suffix, start + n)
    return asBytes ? buf.subarray(0, end) : buf.toString('utf8', 0, end)
  }
  const output = call(metro ? 11 : 9, input, count * 80)
  if (!output) throw Error('Invalid native link output')
  return asBytes ? output : output.toString()
}

function lower(records: Lowering[]): string[] {
  const output = call(10, Buffer.from(JSON.stringify(records)))
  if (!output) throw Error('Invalid lowering input')
  return JSON.parse(output.toString())
}

function emit(op: string, name = '', arg = '', items: Item[] = []) {
  return lower([{ op, name, arg, items }])[0]
}

function compose(inner: string, outer: string, nameCount = 0) {
  const input = Buffer.from('\0\0\0\0' + inner + '\n' + outer, 'ascii')
  input.writeUInt32LE(nameCount)
  const result = call(14, input)
  return result?.toString('utf8', 1) ?? null
}

function rewrite(file: string, code: string, options: ModuleOptions): Rewritten

function rewrite(
  file: string,
  code: string,
  options: ModuleOptions,
  platform: string,
): Rewritten | null

function rewrite(
  file: string,
  code: string,
  options: ModuleOptions,
  platform?: string,
): Rewritten | null {
  const { bundle, expo, maps = true, workletDir = '', mapped = false } = options

  // Syntax lowering already supplied the map. A script without any loader,
  // export or factory parameter token has no module edits or dependencies.
  if (
    mapped &&
    bundle &&
    !platform &&
    !options.original &&
    !options.lazySource &&
    !/\b(?:require|module|exports?|import|global)\b|\\u/.test(code)
  ) {
    return { code, deps: [], esm: [], optional: [], map: null }
  }
  const hooks =
    options.original &&
    !code.includes('"react"') &&
    /\buse(?:Memo|Callback)\b/.test(options.original)
  const flags =
    (bundle ? 1 : 0) |
    (expo ? 2 : 0) |
    (maps ? 4 : 0) |
    (file.includes('/node_modules/') ? 8 : 0) |
    (platform === 'ios' ? 16 : platform === 'android' ? 32 : 0) |
    (mapped ? 64 : 0) |
    (hooks ? 128 : 0)
  const alias = options.lazySource
    ? undefined
    : options.aliasPaths?.find(({ root, prefix }) => file.startsWith(root) && code.includes(prefix))
  const input = Buffer.from(
    '\0' +
      file +
      '\0' +
      workletDir +
      '\0' +
      (alias ? alias.prefix + '\0' + file.slice(alias.root.length) + '\0' : '') +
      (options.lazySource ? options.lazySource + '\0' : hooks ? options.original + '\0' : '') +
      code,
  )
  input[0] = flags
  const op = options.lazySource ? 18 : options.react && bundle ? (alias ? 22 : 21) : alias ? 20 : 13
  // Keep the low byte for the existing module opcode, including alias handling.
  const mode = options.compilationMode
  const modifier =
    op === 21 || op === 22 ? (mode === 'all' ? 256 : mode === 'annotation' ? 512 : 0) : 0
  const buf = call(op + modifier, input, 2 * input.length + 2048)
  if (!buf) throw Error('Unsupported module or non-static dependency in ' + file)
  const unchanged = buf[0] === 78
  if (unchanged && platform) return null
  const end = unchanged ? buf.length : 5 + buf.readUInt32LE(1)
  const records: RecordInfo[] = JSON.parse(buf.toString('utf8', unchanged ? 1 : 5, end))
  const start = unchanged ? end : end + 4 + buf.readUInt32LE(end)
  return {
    code: unchanged ? code : buf.toString('utf8', start),
    deps: records.map((d) => d.spec),
    esm: records.map((d) => d.esm),
    optional: records.map((d) => d.optional),
    weak: records.some((d) => d.weak) ? records.map((d) => d.weak) : undefined,
    map:
      maps && !unchanged
        ? { version: 3, sources: [file], names: [], mappings: buf.toString('utf8', end + 4, start) }
        : null,
  }
}

function preprocess(file: string, code: string, op: number, flag = false) {
  const input = Buffer.from('\0' + code)
  input[0] = Number(flag)
  return decode(file, code, call(op, input, input.length * 2 + 512))
}

function decode(
  file: string,
  code: string,
  buf: Buffer | null,
): { code: string; ids: string[]; map?: SourceMapData } | null {
  if (!buf) return null
  if (buf[0] === 78) return { code, ids: [] }
  const end = 5 + buf.readUInt32LE(1)
  const start = end + 4 + buf.readUInt32LE(end)
  return {
    ids: JSON.parse(buf.toString('utf8', 5, end)),
    code: buf.toString('utf8', start),
    map: { version: 3, sources: [file], names: [], mappings: buf.toString('utf8', end + 4, start) },
  }
}

function stripFlow(file: string, code: string, legacyViews = false) {
  const buf = call(legacyViews ? 23 : 17, Buffer.from(code), Buffer.byteLength(code) + 1024)
  return buf?.[0] === 70 ? { code: buf.toString('utf8', 1) } : decode(file, code, buf)
}

export { stripFlow, preprocess, rewrite, compile, order, link, lower, emit, compose }
