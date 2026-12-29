import { registerHooks } from 'node:module'

import './without-swc'

const banned = /(?:^|\/)(?:@babel\/|babel(?:\/|-)|react-refresh\/babel)/

registerHooks({
  resolve(id, context, next) {
    if (
      id.includes('oxc-transform-react') ||
      ['magic-string', 'oxc-parser', 'flow-parser', 'eslint-scope'].includes(id)
    )
      throw Error('Unexpected JS preprocessing dependency: ' + id)
    if (banned.test(id)) throw Error('Babel request: ' + id)
    const result = next(id, context)
    if (banned.test(result.url)) throw Error('Babel load: ' + result.url)
    return result
  },
})
