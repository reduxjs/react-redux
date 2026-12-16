import assert from 'node:assert/strict'
import {
  appendFileSync,
  existsSync,
  readFileSync,
  writeFileSync,
} from 'node:fs'
import { basename, join, resolve } from 'node:path'

// Adapt the pinned RTK 2 fixtures to the React Redux 10 artifact under test.
const directory = resolve(process.argv[2])
const settingsPath = join(directory, 'pnpm-workspace.yaml')
assert.ok(!/^overrides:/m.test(readFileSync(settingsPath, 'utf8')))
appendFileSync(
  settingsPath,
  '\noverrides:\n  react-redux: file:./package.tgz\n',
)

const snapshotPath = join(directory, 'bundled-modules.snapshot.txt')
if (existsSync(snapshotPath)) {
  const entries = readFileSync(snapshotPath, 'utf8').trim().split(/\r?\n/)
  assert.ok(entries.some((entry) => entry.startsWith('react-redux/dist/')))
  const updated = entries.map((entry) =>
    [
      'react-redux/dist/cjs/*',
      'react-redux/dist/react-redux.legacy-esm.js',
    ].includes(entry)
      ? 'react-redux/dist/react-redux.mjs'
      : entry,
  )
  // Change only React Redux's intentionally removed build paths.
  writeFileSync(snapshotPath, [...new Set(updated)].sort().join('\n') + '\n')
}

if (basename(directory) === 'node') {
  const packagePath = join(directory, 'package.json')
  const manifest = JSON.parse(readFileSync(packagePath, 'utf8'))
  assert.equal(
    manifest.scripts.test,
    'pnpm test:esm && pnpm test:require-esm && pnpm test:require-cjs',
  )
  // This last RTK 2 case explicitly disables require(esm), unsupported in v10.
  // Normal synchronous require is verified by our three-runtime package matrix.
  manifest.scripts.test = 'pnpm test:esm && pnpm test:require-esm'
  writeFileSync(packagePath, JSON.stringify(manifest, null, 2) + '\n')
}

if (['react-native', 'expo'].includes(basename(directory))) {
  const configPath = join(directory, 'jest.config.ts')
  const config = readFileSync(configPath, 'utf8')
  const marker = '  verbose: true,'
  assert.equal(config.split(marker).length, 2)
  writeFileSync(
    configPath,
    config.replace(
      marker,
      () => `${marker}
  transform: {
    '^.+\\\\.[jt]sx?$': 'babel-jest',
    '^.+\\\\.mjs$': 'babel-jest',
  },`,
    ),
  )
}

if (basename(directory) === 'react-native') {
  writeFileSync(
    join(directory, 'metro.no-exports.config.cjs'),
    `
const {getDefaultConfig, mergeConfig} = require('@react-native/metro-config')
module.exports = mergeConfig(getDefaultConfig(__dirname), {
  resolver: {unstable_enablePackageExports: false},
})
`,
  )
}
