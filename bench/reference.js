'use strict'
// Baseline for the standalone compiler microbenchmark and differential tests.
// This module is never imported by the Vena CLI or its workers.
const path = require('node:path')
const { createRequire } = require('node:module')
function reference(source, filename, { root }) {
  const app = createRequire(path.join(root, 'package.json'))
  const plugins = [app.resolve('@babel/plugin-transform-export-namespace-from')]
  if (
    /['"]worklet['"]|react-native-(?:worklets|reanimated)|\b(?:useAnimated\w+|useDerivedValue|runOnUI|withTiming|withSpring|useFrameCallback)\s*\(/.test(
      source,
    )
  )
    plugins.push(app.resolve('react-native-worklets/plugin'))
  const result = app('@babel/core').transformSync(source, {
    filename,
    babelrc: false,
    configFile: false,
    plugins,
    presets: [
      [
        app.resolve('@react-native/babel-preset'),
        { disableImportExportTransform: false, enableBabelRuntime: false },
      ],
    ],
    compact: true,
    comments: false,
    sourceType: 'unambiguous',
    caller: {
      name: 'metro',
      platform: 'ios',
      isDev: false,
      unstable_transformProfile: 'hermes-stable',
    },
  })
  return { code: result.code, backend: 'babel' }
}
module.exports = { reference }
