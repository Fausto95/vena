import { rewrite } from './native'

function inlinePlatform(file: string, code: string, platform: string) {
  return rewrite(file, code, {}, platform)
}

export { inlinePlatform }
