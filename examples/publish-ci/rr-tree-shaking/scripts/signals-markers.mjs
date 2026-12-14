// Derives the strings that identify the signals implementation from the
// installed package's own sources (the package ships `src/`), so the check
// keeps up with new signals modules without a hand-kept list.
//
// - identifiers: top-level names declared in src/signals that no other module
//   declares. Only an unminified build keeps these.
// - strings: Symbol descriptions, the opt-in globals, and property names of
//   the bundled alien-signals graph nodes. Minifiers keep these, so they work
//   on minified output too.

import { readdir, readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'

const require = createRequire(import.meta.url)
export const packageRoot = path.dirname(require.resolve('react-redux/package.json'))
const srcDir = path.join(packageRoot, 'src')

async function listSources(dir) {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true })
  return entries
    .filter((e) => e.isFile() && /\.tsx?$/.test(e.name))
    .map((e) => path.join(e.parentPath, e.name))
}

const topLevelDeclaration =
  /^(?:export\s+)?(?:default\s+)?(?:const|let|var|function\*?|class)\s+([A-Za-z_$][\w$]*)/gm

function declaredNames(source) {
  return [...source.matchAll(topLevelDeclaration)].map((m) => m[1])
}

export async function getSignalsMarkers() {
  const signalsDir = path.join(srcDir, 'signals')
  const all = await listSources(srcDir).catch(() => [])
  const signalsFiles = all.filter((f) => f.startsWith(signalsDir + path.sep))
  if (signalsFiles.length === 0) {
    throw new Error(
      `No signals sources found under ${signalsDir}. Install a react-redux build that ships src/signals.`,
    )
  }

  const signalsNames = new Set()
  const otherNames = new Set()
  const strings = new Set([
    '__REACT_REDUX_SIGNALS_',
    // alien-signals graph node fields. Property names survive minification.
    'depsTail',
    'subsTail',
  ])

  for (const file of all) {
    const source = await readFile(file, 'utf8')
    const isSignals = signalsFiles.includes(file)
    for (const name of declaredNames(source)) {
      ;(isSignals ? signalsNames : otherNames).add(name)
    }
    if (isSignals) {
      for (const m of source.matchAll(/Symbol\(\s*(['"])(.+?)\1\s*\)/g)) {
        strings.add(`Symbol("${m[2]}")`)
      }
    }
  }

  // Single lowercase words (`run`, `signal`, `counters`) also show up as
  // locals and properties in unrelated code, so only compound names count.
  const identifiers = [...signalsNames].filter(
    (n) => !otherNames.has(n) && /[A-Z_]/.test(n),
  )
  identifiers.push('createReactiveSystem')
  return { identifiers: identifiers.sort(), strings: [...strings] }
}
