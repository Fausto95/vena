import { preprocess } from './native'

function codegen(file: string, source: string, legacyViews = false) {
  const result = preprocess(file, source, 19, legacyViews)
  if (!result) throw Error('Unsupported native view declaration in ' + file)
  return result
}

export { codegen }
