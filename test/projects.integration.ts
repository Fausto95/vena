import assert = require('node:assert/strict')
import { execFileSync } from 'node:child_process'
import fs = require('node:fs')
import os = require('node:os')
import path = require('node:path')
import { test } from 'node:test'

import type { Stats } from '../src/types'

const {
  inspect,
}: {
  inspect(file: string): { factories: number; startup: number[] }
} = require('../../bench/registry')

const cases = {
  bare: {
    package: { dependencies: { 'react-native': '*' } },
    files: {
      'index.js':
        "import './sound.mp3'; import {AppRegistry} from 'react-native'; import App from './Screen'; AppRegistry.registerComponent('Demo',()=>App)",
      'Screen.tsx':
        "import {Text} from 'react-native'; import {label} from '@app/label'; export default function Screen(){return <Text>{label}</Text>}",
      'tsconfig.json':
        '{ // Alias inherited by a bare RN app\n"compilerOptions":{"moduleSuffixes":[".android",".ios",".native",""],"paths":{"@app/*":["./missing/*","./src/*"]}}}',
      'sound.mp3': 'asset bytes',
      'src/label.ios.ts': "export const label='VenaIOSOnly'",
      'src/label.android.ts': "export const label='VenaAndroidOnly'",
    },
  },
  expo: {
    package: { dependencies: { expo: '*', 'react-native': '*' } },
    files: {
      'App.tsx':
        "import {Text} from 'react-native'; import {title} from '@title';export default function App(){return <Text>{title}</Text>}",
      'vena.config.json': JSON.stringify({
        aliases: { '@title': './config/title' },
        reactCompiler: false,
      }),
      'config/title.ts': 'export const title=process.env.EXPO_PUBLIC_TEST_TITLE',
    },
  },
  router: {
    package: {
      main: 'expo-router/entry',
      dependencies: { expo: '*', 'expo-router': '*', 'react-native': '*' },
    },
    files: {
      'src/app/_layout.tsx':
        "import {Stack} from 'expo-router';export default function Layout(){return <Stack/>}",
      'src/app/index.tsx':
        "import {Text} from 'react-native';export default function Screen(){return <Text>VenaRouterDemo</Text>}",
      'src/app/other+api.ts': "export function GET(){return 'VenaAPIExcluded'}",
      'src/app/items/[id].tsx': "export default function Item(){return 'VenaDynamicRoute'}",
    },
  },
}

const customRouter = {
  package: cases.router.package,
  files: {
    'app.json': JSON.stringify({
      expo: {
        experiments: { reactCompiler: false },
        plugins: [['expo-router', { root: './routes' }]],
      },
    }),
    '.env.production': 'EXPO_PUBLIC_ROUTE_TITLE=VenaCustomRoute',
    'routes/index.tsx':
      "import {Text} from 'react-native'; export default function Page(){return <Text>{process.env.EXPO_PUBLIC_ROUTE_TITLE}</Text>}",
    'app/index.tsx': "export default function Unused(){return 'VenaWrongRoot'}",
  },
}

for (const [name, project] of Object.entries({ ...cases, legacy: cases.bare, customRouter })) {
  const fixture = name === 'legacy' ? 'legacy' : 'mobile'
  const modules = path.resolve(__dirname, '../../example', fixture, 'node_modules')
  test('bundle a hoisted ' + name + ' project from its manifest', (t) => {
    assert.ok(fs.existsSync(modules), 'Install the fixture with npm run setup:apps')
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'vena-project-'))
    t.after(() => fs.rmSync(workspace, { recursive: true, force: true }))
    fs.symlinkSync(modules, path.join(workspace, 'node_modules'), 'dir')
    const root = path.join(workspace, 'apps', name)
    fs.mkdirSync(root, { recursive: true })
    fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name, ...project.package }))
    for (const [file, source] of Object.entries(project.files)) {
      fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
      fs.writeFileSync(path.join(root, file), source)
    }

    for (const platform of ['ios', 'android']) {
      const output = path.join(workspace, platform + '.js')
      const args = [
        '--require',
        require.resolve('./no-babel'),
        require.resolve('../src/cli'),
        'bundle',
        '--root',
        root,
        '--platform',
        platform,
        '--bundle-output',
        output,
        '--dev',
        'false',
        '--minify',
        'false',
        '--max-workers',
        '4',
      ]
      const assets = path.join(workspace, 'assets-' + platform)
      if (project === cases.bare) {
        args.push('--assets-dest', assets, '--sourcemap-output', output + '.custom.map')
        if (platform === 'ios') args.push('--entry-file', 'index.js')
      }

      const summary: Stats = JSON.parse(
        execFileSync(process.execPath, args, {
          encoding: 'utf8',
          env: { ...process.env, EXPO_PUBLIC_TEST_TITLE: 'VenaTitleFromEnv' },
        }),
      )
      const code = fs.readFileSync(output, 'utf8')
      const registry = inspect(output)
      assert.equal(registry.factories, summary.modules)
      assert.ok(registry.startup.includes(0))
      assert.ok(fs.statSync(output + '.map').size > 0)
      assert.ok(summary.modules > 100)
      if (project === cases.bare) {
        if (name === 'legacy') {
          assert.equal(summary.profile.reactCompiler, 0)
          assert.ok(!code.includes('unstable-internals-do-not-use'))
          assert.ok(code.includes('__INTERNAL_VIEW_CONFIG'))
        }
        const exported = path.join(assets, platform === 'ios' ? 'assets' : 'raw', 'sound.mp3')
        assert.equal(fs.readFileSync(exported, 'utf8'), 'asset bytes')
        assert.deepEqual(fs.readFileSync(output + '.map'), fs.readFileSync(output + '.custom.map'))
        assert.equal(code.includes('VenaIOSOnly'), platform === 'ios')
        assert.equal(code.includes('VenaAndroidOnly'), platform === 'android')
      } else if (name === 'expo') {
        assert.ok(code.includes('VenaTitleFromEnv'))
        assert.equal(summary.profile.memoizedModules, 0)
      } else if (name === 'customRouter') {
        assert.equal(summary.profile.reactCompiler, 0)
        assert.ok(code.includes('VenaCustomRoute'))
        assert.ok(!code.includes('VenaWrongRoot'))
      } else {
        assert.ok(code.includes('VenaRouterDemo'))
        assert.ok(code.includes('VenaDynamicRoute'))
        assert.ok(!code.includes('VenaAPIExcluded'))
        assert.ok(!code.includes('require.context('))
      }
      t.diagnostic(platform + ' registered ' + summary.modules + ' factories')
    }
  })
}

test('native build flags, Expo embedding, Metro resolver hooks and custom source transforms', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vena-config-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  fs.symlinkSync(
    path.join(__dirname, '../../example/mobile/node_modules'),
    path.join(root, 'node_modules'),
    'dir',
  )
  const write = (name: string, source: string) => fs.writeFileSync(path.join(root, name), source)

  write('package.json', JSON.stringify({ name: 'fixture', main: 'index' }))
  write('index.custom', "import {label} from 'native:alias'; globalThis.label=label")
  write('message.ios.note', 'platform-ios')
  write('message.android.note', 'platform-android')
  write(
    'adapter.cjs',
    `exports.transform=({src,filename})=>({
    code: filename.endsWith('.note')?'export const label='+JSON.stringify(src.toUpperCase()):src
  })`,
  )
  write(
    'metro.config.cjs',
    `module.exports=async()=>({
    transformer:{venaTransformerPath:require.resolve('./adapter.cjs')},
    resolver:{sourceExts:['ts','js','note','custom'],resolveRequest(context,spec,platform){
      return context.resolveRequest(context,spec==='native:alias'?'./message':spec,platform)
    }}
  })`,
  )

  for (const platform of ['ios', 'android']) {
    const output = path.join(root, platform + '.js')
    execFileSync(process.execPath, [
      '-r',
      require.resolve('./no-babel'),
      require.resolve('../src/cli'),
      platform === 'ios' ? 'export:embed' : 'bundle',
      '--root',
      root,
      '--platform',
      platform,
      '--config',
      'metro.config.cjs',
      '--bundle-output',
      output,
      '--max-workers',
      '2',
      '--dev',
      'false',
      '--reset-cache',
      '--verbose',
      '--config-cmd',
      'this-is-never-executed',
    ])
    const code = fs.readFileSync(output, 'utf8')
    assert.ok(code.includes('PLATFORM-' + platform.toUpperCase()))
    assert.equal(inspect(output).factories, 2)
  }
})
