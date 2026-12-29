import { stripFlow } from './native'

function lowerFlow(file: string, source: string, legacyViews = false) {
  const result = stripFlow(file, source, legacyViews)
  if (!result) throw Error('Unsupported Flow syntax in ' + file)
  return result
}

export { lowerFlow }
