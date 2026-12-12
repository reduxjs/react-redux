// Fails if an app that only uses the stock React-Redux API ships any of the
// signals implementation.
//
// The main entry point re-exports the signals API. Its modern and browser ESM
// files do that with `export { ... } from './react-redux-signals...'`, so a
// bundler that honors `sideEffects: false` drops the whole signals file when
// nothing uses it. Parcel and Turbopack rely on that: they lose
// `/* @__PURE__ */` annotations and keep stray module-level calls. The first
// check makes sure those files still have that shape and carry no signals code
// themselves. `react-redux.legacy-esm.js` is the exception: React Native
// resolves it and Metro does not tree-shake, so it stays one file with the
// signals code inline, and the check makes sure it does not import the signals
// bundle.
//
// Vite and Webpack then build a stock-only app and scan the output. Vite
// resolves the modern ESM file, which catches stock code that imports a signals
// module directly. Webpack ignores package `exports` and resolves the legacy
// ESM file, which checks that each unused signals statement in it can still be
// dropped.

import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { getSignalsMarkers, packageRoot } from './signals-markers.mjs'

const here = path.resolve(import.meta.dirname, '..')

const builds = [
  // Unminified, so the declared names of signals functions and constants
  // survive and can be checked as well as the strings.
  { name: 'vite', dir: path.join(here, 'dist', 'assets'), identifiers: true },
  // Minified the way an app ships it. Names are mangled, so only strings
  // are checked.
  { name: 'webpack', dir: path.join(here, 'dist-webpack'), identifiers: false },
]

// Something the stock implementation always ships. If this is missing the
// build did not include react-redux at all and the forbidden check proves
// nothing. Webpack's output is minified, so its marker is a string.
const required = {
  vite: ['useSyncExternalStoreWithSelector', 'ReactReduxContext'],
  webpack: ['react-redux-context'],
}

const { identifiers, strings } = await getSignalsMarkers()

async function readOutput(dir) {
  const files = (await readdir(dir).catch(() => [])).filter((f) =>
    f.endsWith('.js'),
  )
  const code = await Promise.all(
    files.map((f) => readFile(path.join(dir, f), 'utf8')),
  )
  return { files, output: code.join('\n') }
}

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

const findLeaks = (output, checkIdentifiers) => {
  const leaked = strings.filter((s) => output.includes(s))
  if (checkIdentifiers) {
    for (const name of identifiers) {
      // Rolldown renames clashing top-level names to `name$1`.
      if (new RegExp(`(?<![\\w$.])${escape(name)}(?:\\$\\d+)?(?![\\w$])`).test(output)) {
        leaked.push(name)
      }
    }
  }
  return leaked
}

let failed = false

const mainEsmFiles = [
  { file: 'react-redux.mjs', identifiers: true },
  { file: 'react-redux.browser.mjs', identifiers: false },
]
const signalsReExport = /export\s*\{[^}]*\}\s*from\s*(['"])\.\/react-redux-signals[^'"]*\1;?/

const legacyFile = 'react-redux.legacy-esm.js'
const legacyCode = await readFile(path.join(packageRoot, 'dist', legacyFile), 'utf8')
if (/(['"])\.\/react-redux-signals[^'"]*\1/.test(legacyCode)) {
  console.error(
    `[package] dist/${legacyFile} imports the signals bundle. It must stay a single file for Metro.`,
  )
  failed = true
} else {
  console.log(`[package] dist/${legacyFile} is a single file.`)
}

for (const { file, identifiers: checkIdentifiers } of mainEsmFiles) {
  const code = await readFile(path.join(packageRoot, 'dist', file), 'utf8')
  const reExport = code.match(signalsReExport)
  if (!reExport) {
    console.error(
      `[package] dist/${file} does not re-export the signals API with \`export { ... } from './react-redux-signals...'\`.`,
    )
    failed = true
    continue
  }
  const leaked = findLeaks(code.replace(reExport[0], ''), checkIdentifiers)
  if (leaked.length > 0) {
    console.error(`[package] dist/${file} contains signals code. Found:`)
    for (const marker of leaked) console.error(`  - ${marker}`)
    failed = true
    continue
  }
  console.log(`[package] dist/${file} re-exports the signals bundle.`)
}

for (const build of builds) {
  const { files, output } = await readOutput(build.dir)
  if (files.length === 0) {
    console.error(`[${build.name}] No JS output found in ${build.dir}.`)
    failed = true
    continue
  }

  const missing = required[build.name].filter((m) => !output.includes(m))
  if (missing.length > 0) {
    console.error(
      `[${build.name}] Output does not look like a react-redux app. Missing: ${missing.join(', ')}`,
    )
    failed = true
    continue
  }

  const leaked = findLeaks(output, build.identifiers)

  if (leaked.length > 0) {
    console.error(`[${build.name}] Signals code leaked into a stock-only build. Found:`)
    for (const marker of leaked) console.error(`  - ${marker}`)
    failed = true
    continue
  }

  console.log(
    `[${build.name}] Tree-shaking OK: ${Buffer.byteLength(output)} bytes, checked ${strings.length} strings${build.identifiers ? ` and ${identifiers.length} names` : ''}.`,
  )
}

if (failed) {
  console.error(
    '\nSignals code is reaching apps that do not use it. See the comment at the top of this script.',
  )
  process.exit(1)
}
