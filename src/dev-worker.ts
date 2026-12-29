import path = require('node:path')

import { link } from './native'

// Pass inverse dependencies to the Metro runtime's __accept hook. Keep stable
// numeric IDs across edits even if discovery order changes.

type Graph = Map<number, import('./types').Linked>

type Update = { module: [number, string]; sourceURL: string; sourceMappingURL: string }

function delta(previous: Graph, current: Graph, root: string, revisionId: string) {
  const parents = new Map<number, number[]>()
  for (const m of current.values()) {
    for (const id of m.table) {
      if (id == null) continue
      if (!parents.has(id)) parents.set(id, [])
      parents.get(id)!.push(m.id)
    }
  }
  const added: Update[] = [],
    modified: Update[] = [],
    deleted = []
  for (const m of previous.values()) if (!current.has(m.id)) deleted.push(m.id)
  for (const m of current.values()) {
    const old = previous.get(m.id)
    if (old?.code === m.code && JSON.stringify(old.table) === JSON.stringify(m.table)) continue
    const inverse: Record<number, number[]> = {},
      todo = [m.id]
    while (todo.length) {
      const id = todo.pop()!
      if (Object.hasOwn(inverse, id)) continue
      inverse[id] = parents.get(id) ?? []
      for (const parent of inverse[id]) todo.push(parent)
    }
    const name = path.relative(root, m.file)
    const sourceURL = 'vena:///' + encodeURI(name)
    const code =
      link([m], true).slice(0, -3) +
      ',' +
      JSON.stringify(name) +
      ',' +
      JSON.stringify(inverse) +
      ');\n'
    ;(old ? modified : added).push({
      module: [m.id, code],
      sourceURL,
      sourceMappingURL: sourceURL + '.map',
    })
  }
  return { isInitialUpdate: false, revisionId, added, modified, deleted }
}

export { delta }
