import { createHash } from 'node:crypto'
import fs = require('node:fs')
import { createRequire } from 'node:module'
import path = require('node:path')

let dimensionsOf:
  ((ext: string, data: Buffer, file: string) => { width: number; height: number }) | undefined

function buildAsset(root: string, file: string, files: string[]) {
  const hash = createHash('md5'),
    fileHashes = []
  const scales = files.map((f) =>
    Number(f.match(/@([\d.]+)x(?:\.(?:ios|android))?\.\w+$/)?.[1] || 1),
  )
  let dimensions = {}
  for (const f of files) {
    const buf = fs.readFileSync(f)
    if (files.length > 1) hash.update(buf)
    fileHashes.push(createHash('md5').update(buf).digest('hex'))
    if (f === files[0] && /\.(png|jpe?g|bmp|gif|webp|svg|psd|avif|heic|heif)$/i.test(f)) {
      if (!dimensionsOf) {
        const app = createRequire(path.join(root, 'package.json'))
        try {
          dimensionsOf = app('metro/private/lib/imageSize').getImageDimensions
        } catch (e) {
          if (
            !['MODULE_NOT_FOUND', 'ERR_PACKAGE_PATH_NOT_EXPORTED'].includes(
              (e as NodeJS.ErrnoException).code ?? '',
            )
          )
            throw e
        }
      }
      const { width, height } = dimensionsOf
        ? dimensionsOf(path.extname(f).slice(1), buf, f)
        : require('image-size').imageSize(buf)
      dimensions = { width: width / scales[0], height: height / scales[0] }
    }
  }
  const info = {
    __packager_asset: true,
    httpServerLocation: [
      '/assets',
      path.relative(root, path.dirname(file)).split(path.sep).join('/'),
    ]
      .filter(Boolean)
      .join('/'),
    ...dimensions,
    scales,
    hash: files.length === 1 ? fileHashes[0] : hash.digest('hex'),
    name: path.parse(file).name.replace(/@[\d.]+x$/, ''),
    type: path.extname(file).slice(1),
    fileHashes,
  }
  return {
    code: 'module.exports=require(_vDeps[0]).registerAsset(' + JSON.stringify(info) + ');',
    deps: ['react-native/asset-registry'],
    backend: 'asset' as const,
    map: null,
  }
}

export { buildAsset }
