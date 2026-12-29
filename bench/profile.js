'use strict'
// Worker stage timings are sums across the pool. They overlap with one
// another and with resolution, so keep them separate from wall time.
const report = require('./results/' + (process.argv[2] || 'recheck') + '.json')
function median(values) {
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(values.length / 2)
  return +((sorted[mid] + sorted[values.length - 1 - mid]) / 2).toFixed(2)
}
const result = {}
for (const platform of ['ios', 'android']) {
  const samples = report.samples.filter((s) => s.platform === platform && s.engine === 'vena')
  if (samples.length !== report.rounds) throw Error('Missing build measurements')
  const summarize = (fn) => median(samples.map(fn))
  const p = (fn) => summarize((s) => fn(s.profile))
  const stages = Object.keys(samples[0].profile.stages)
  const workerMs = Object.fromEntries(stages.map((name) => [name, p((x) => x.stages[name])]))
  result[platform] = {
    runs: samples.length,
    medianColdMs: summarize((s) => s.ms),
    graphMs: p((x) => x.graphMs),
    resolutionInsideGraphMs: p((x) => x.resolveMs),
    orderAndCleanupMs: p((x) => x.orderAndCleanupMs ?? 0),
    serializeMs: p((x) => x.serializeMs),
    writeAndHashMs: p((x) => x.writeAndHashMs),
    cumulativeWorkerMs: {
      read: p((x) => x.readWorkerMs),
      transform: p((x) => x.transformWorkerMs),
      stages: workerMs,
    },
    compilerInvocations:
      samples[0].profile.reactCompiler + (samples[0].profile.reactCompilerRetries || 0),
    memoizedModules: samples[0].profile.memoizedModules,
  }
}
console.log(JSON.stringify(result, null, 2))
