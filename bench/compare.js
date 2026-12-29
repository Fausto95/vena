'use strict'
const fs = require('node:fs')
const read = (file) => JSON.parse(fs.readFileSync(file, 'utf8'))
const worklet = (file) => file?.includes('/.worklets/')
// React may lift the literal out of a Trans props object. Count a
// temporary only when it flows into id in the same factory before it
// is reassigned. Apply the same rule to both bundles.
function liftedMessages(script, known) {
  const ids = []
  for (const match of script.matchAll(/\b(t\d+)\s*=\s*["']([\w+/]{6})["']/g)) {
    const [, name, id] = match
    if (!known.has(id)) continue
    const ref = new RegExp(
      String.raw`(\bid:\s*MARK\b)|\bMARK\s*=(?!=)|\n__d\(`.replaceAll('MARK', name),
      'g',
    )
    ref.lastIndex = match.index + match[0].length
    let use = ref.exec(script)
    // A compiler-generated cache hit restores the same value as
    // the assignment in the other arm of this conditional.
    if (use && !use[1] && !use[0].includes('__d')) {
      const hit = /^\s*(\$\[\d+\]);/.exec(script.slice(ref.lastIndex, ref.lastIndex + 40))
      if (hit && script.slice(match.index, use.index).includes(hit[1] + ' = ' + name + ';'))
        use = ref.exec(script)
    }
    if (use?.[1]) ids.push(id)
  }
  return ids
}
function compare(ref, test) {
  const a = read(ref + '.audit'),
    b = read(test + '.audit')
  const lookup = new Map(b.map((row) => [row[0], row]))
  const onlyStock = [],
    onlyVena = [],
    workletDeltas = []
  let matchingEdges = 0,
    matchingTargets = 0,
    sharedFiles = 0,
    commonSource = 0,
    workletOwners = 0
  const count = (edges) => edges.filter((e) => worklet(e[1])).length
  function children(rows) {
    const graph = new Map(
      rows.map(([file, , deps]) => [file, deps.map((d) => d[1]).filter(worklet)]),
    )
    return (file) => {
      const found = new Set(graph.get(file))
      for (const id of found) for (const child of graph.get(id) ?? []) found.add(child)
      return found.size
    }
  }
  const leftChildren = children(a),
    rightChildren = children(b),
    nestedDeltas = []
  const targetDifferences = [],
    slotDifferences = []
  const sourceTarget = (path) =>
    path && !worklet(path) && !/\/@(?:babel|oxc-project)\/runtime\//.test(path)
  function targetsFor(edges) {
    return new Set(edges.map(([, file]) => file).filter(sourceTarget))
  }
  const isApp = (file) =>
    !file.startsWith('../') && !file.includes('node_modules/') && /\.[jt]sx?$/.test(file)
  const appFiles = new Set(a.map((r) => r[0]).filter(isApp))
  const otherApp = new Set(b.map((r) => r[0]).filter(isApp))
  for (const [f, , edges] of a) {
    const row = lookup.get(f)
    if (!row) {
      if (!worklet(f)) onlyStock.push(f)
      continue
    }
    sharedFiles++
    lookup.delete(f)
    const other = row[2]
    const targets = new Map()
    for (const [, t] of other) if (t) targets.set(t, (targets.get(t) || 0) + 1)
    for (const [i, e] of edges.entries()) {
      if (JSON.stringify(e) === JSON.stringify(other[i])) matchingEdges++
      if (targets.get(e[1]) > 0) {
        matchingTargets++
        targets.set(e[1], targets.get(e[1]) - 1)
      }
    }
    if (!worklet(f)) {
      const expected = targetsFor(edges),
        actual = targetsFor(other)
      const missing = [...expected].filter((x) => !actual.has(x)),
        extra = [...actual].filter((x) => !expected.has(x))
      if (missing.length || extra.length) targetDifferences.push({ file: f, missing, extra })
      // A set comparison cannot see repeated slots, such as a sync
      // import plus an async import of the same target. Keep both audits.
      const counts = (rows) => {
        const slots = new Map()
        for (const [, path] of rows)
          if (sourceTarget(path)) slots.set(path, (slots.get(path) || 0) + 1)
        return slots
      }
      const stockSlots = counts(edges),
        venaSlots = counts(other)
      for (const target of new Set([...expected, ...actual])) {
        const stock = stockSlots.get(target) || 0,
          vena = venaSlots.get(target) || 0
        if (stock !== vena) slotDifferences.push({ file: f, target, stock, vena })
      }
      commonSource++
      const left = count(edges),
        right = count(other)
      if (left || right) workletOwners++
      if (left || right) {
        const stock = leftChildren(f),
          vena = rightChildren(f)
        if (stock !== vena) nestedDeltas.push({ file: f, stock, vena })
      }
      if (left !== right) workletDeltas.push({ file: f, stock: left, vena: right })
    }
  }
  for (const file of lookup.keys()) if (!worklet(file)) onlyVena.push(file)
  const left = read(ref + '.json'),
    right = read(test + '.json')
  const script = fs.readFileSync(test, 'utf8')
  function assets(code) {
    return new Map(
      Array.from(code.matchAll(/\{\s*"__packager_asset":[^{}]+\}/g), (m) => {
        const asset = JSON.parse(m[0])
        return [asset.httpServerLocation + '/' + asset.name + '.' + asset.type, asset]
      }),
    )
  }
  const stockScript = fs.readFileSync(ref, 'utf8')
  const refAssets = assets(stockScript),
    testAssets = assets(script)
  const matchingAssets = [...refAssets].filter(([key, a]) =>
    require('node:util').isDeepStrictEqual(a, testAssets.get(key)),
  ).length
  const catalog = fs.readFileSync(
    require('node:path').resolve(__dirname, '../.bench/bluesky/src/locale/locales/en/messages.ts'),
    'utf8',
  )
  const messages = Array.from(script.matchAll(/id:\s*"([\w+/]{6})",\s*message:\s*"/g), (m) => m[1])
  const known = new Set(Array.from(catalog.matchAll(/\\"([\w+/]{6})\\":/g), (m) => m[1]))
  const unrecognized = messages.filter((id) => !known.has(id))
  const stockIds = Array.from(
    stockScript.matchAll(/\bid:\s*["']([\w+/]{6})["']/g),
    (m) => m[1],
  ).filter((id) => known.has(id))
  const lifted = { stock: liftedMessages(stockScript, known), vena: liftedMessages(script, known) }
  stockIds.push(...lifted.stock)
  messages.push(...lifted.vena)
  const sameFrequencies = stockIds.sort().join(',') === messages.sort().join(',')
  const sourceOnly = (files, helper) => files.filter((f) => !f.includes(helper))
  return {
    nativeViews: require('./views').compareViews(stockScript, script),
    sourceOnlyStock: sourceOnly(onlyStock, '/@babel/runtime/'),
    sourceOnlyVena: sourceOnly(onlyVena, '/@oxc-project/runtime/'),
    assets: { stock: refAssets.size, vena: testAssets.size, identical: matchingAssets },
    app: {
      stock: appFiles.size,
      vena: otherApp.size,
      common: [...appFiles].filter((file) => otherApp.has(file)).length,
    },
    sameOrder: a.length === b.length && a.every((r, i) => r[0] === b[i][0]),
    sameBundle: left.sha256 === right.sha256,
    sameMap: left.map === right.map,
    sharedFiles,
    commonSource,
    targetDifferences,
    slotDifferences,
    matchingEdges,
    matchingTargets,
    onlyStock,
    onlyVena,
    worklets: {
      stock: a.filter((x) => worklet(x[0])).length,
      vena: b.filter((x) => worklet(x[0])).length,
      workletOwners,
      workletDeltas,
      nestedDeltas,
    },
    messages: {
      lifted,
      total: messages.length,
      stock: stockIds.length,
      sameFrequencies,
      unique: new Set(messages).size,
      unrecognized: [...new Set(unrecognized)],
    },
  }
}
module.exports = { compare, liftedMessages }
