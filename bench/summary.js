'use strict'
const fs = require('node:fs')
const path = require('node:path')
function median(values) {
  const a = values.slice().sort((x, y) => x - y)
  if (!a.length) throw Error('No samples')
  const middle = Math.floor(a.length / 2)
  return (a[middle] + a[a.length - 1 - middle]) / 2
}
const load = (name) =>
  JSON.parse(fs.readFileSync(path.join(__dirname, 'results', name + '.json'), 'utf8'))
const expo = load(process.argv[2] || 'expo')
const summary = { seconds: {}, parity: {} }
for (const platform of ['ios', 'android']) {
  const samples = expo.samples.filter((s) => s.platform === platform)
  const time = (engine) => median(samples.filter((s) => s.engine === engine).map((s) => s.ms))
  const comparisons = expo.comparisons.filter((s) => s.platform === platform && s.engine === 'vena')
  if (comparisons.length !== expo.rounds) throw Error('Incomplete ' + platform + ' benchmark')
  const cold = samples.filter((s) => s.engine === 'vena').map((s) => +(s.ms / 1000).toFixed(5))
  if (cold.length !== expo.rounds) throw Error('Missing ' + platform + ' Vena timings')
  summary.seconds[platform] = {
    samples: cold,
    slowest: Math.max(...cold),
    underOneSecond: cold.filter((t) => t < 1).length,
    metro: time('metro') / 1000,
    vena: +(time('vena') / 1000).toFixed(5),
    deltaPct: +((time('vena') / time('metro') - 1) * 100).toFixed(2),
  }
  const stock = samples.find((row) => row.engine === 'metro')
  const vena = samples.find((row) => row.engine === 'vena')
  summary.parity[platform] = {
    modules: [stock.modules, vena.modules],
    dependencies: [stock.edges, vena.edges],
    commonSources: comparisons[0].commonSource,
    nativeViews: comparisons[0].nativeViews,
    onlyStock: comparisons[0].onlyStock,
    onlyVena: comparisons[0].onlyVena,
    app: comparisons[0].app,
    sharedTargets: comparisons[0].matchingTargets,
    sourceTargetDeltas: comparisons[0].targetDifferences?.length,
    sourceSlotDeltas: comparisons[0].slotDifferences?.length,
    worklets: comparisons[0].worklets,
    assets: comparisons[0].assets,
    messages: comparisons[0].messages,
    sameOrder: comparisons.every((s) => s.sameOrder),
    sameBundle: comparisons.every((s) => s.sameBundle),
    sameMap: comparisons.every((s) => s.sameMap),
    stableVenaCode:
      new Set(samples.filter((s) => s.engine === 'vena').map((s) => s.sha256)).size === 1,
    stableVenaMaps:
      new Set(samples.filter((s) => s.engine === 'vena').map((s) => s.map)).size === 1,
  }
}
console.log(JSON.stringify(summary, null, 2))
