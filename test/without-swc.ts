// Use with NODE_OPTIONS="--require=/absolute/path/to/build/test/without-swc.js".
// Inherit the guard in the app's Node workers too, including ESM loaders.
import { registerHooks } from 'node:module'

const swc = /(?:^|\/)(?:@swc\/[^/]+|swc|swc-loader)(?:\/|$)/

registerHooks({
  resolve(specifier, context, next) {
    if (swc.test(specifier)) throw Error('SWC request during validation: ' + specifier)
    const result = next(specifier, context)
    if (swc.test(result.url)) throw Error('SWC load during validation: ' + result.url)
    return result
  },
})
