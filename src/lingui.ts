import { preprocess } from './native'

function expand(file: string, source: string, lang: string, hoist = false) {
  const result = preprocess(file, source, 16, hoist)
  if (!result) throw Error('Unsupported Lingui or worklet syntax in ' + file)
  return result
}

export { expand }
