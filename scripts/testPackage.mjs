import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { join, resolve } from 'node:path'
import ts from 'typescript'

const tarball = resolve(process.argv[2] ?? 'package.tgz')
// Peers resolve from the repository, while react-redux resolves from the tarball.
const cache = resolve('node_modules/.cache')
mkdirSync(cache, { recursive: true })
const directory = mkdtempSync(join(cache, 'react-redux-package-'))
try {
  const packageDirectory = join(directory, 'node_modules/react-redux')
  mkdirSync(packageDirectory, { recursive: true })
  execFileSync('tar', [
    '-xzf',
    tarball,
    '-C',
    packageDirectory,
    '--strip-components=1',
  ])
  execFileSync(
    process.execPath,
    [
      '--input-type=module',
      '--eval',
      `
    import assert from 'node:assert/strict'
    import {createRequire} from 'node:module'
    import * as current from 'react-redux'
    const require = createRequire(import.meta.url)
    const required = require('react-redux')
    assert.equal(current.Provider, required.Provider)
    assert.equal(current.useSelector, required.useSelector)
    assert.equal(current.ReactReduxContext, required.ReactReduxContext)
    const previous = require('react-redux-v9')
    assert.equal(current.ReactReduxContext, previous.ReactReduxContext)
    const React = require('react')
    const {renderToString} = require('react-dom/server')
    const {createStore} = require('redux')
    const store = createStore((state = 21) => state)
    assert.equal(renderToString(React.createElement(current.Provider, {store}, React.createElement('span', null, 'ok'))), '<span>ok</span>')
    assert.equal(require('react-redux/package.json').name, 'react-redux')
  `,
    ],
    { cwd: directory, stdio: 'inherit' },
  )

  execFileSync(
    process.execPath,
    [
      '--conditions=react-server',
      '--input-type=module',
      '--eval',
      `
    import assert from 'node:assert/strict'
    import {Provider, shallowEqual} from 'react-redux'
    assert.ok(import.meta.resolve('react-redux').endsWith('/dist/rsc.mjs'))
    assert.throws(() => Provider(), /not supported in React Server Components/)
    assert.equal(shallowEqual({value: 1}, {value: 1}), true)
  `,
    ],
    { cwd: directory, stdio: 'inherit' },
  )

  const manifest = JSON.parse(
    readFileSync(join(packageDirectory, 'package.json'), 'utf8'),
  )
  assert.equal(manifest.main, 'dist/react-redux.mjs')
  assert.equal(manifest.types, 'dist/react-redux.d.mts')
  assert.equal(manifest.module, undefined)
  assert.equal(manifest['react-native'], undefined)
  assert.equal(manifest.type, undefined)
  assert.deepEqual(manifest.exports['.'], {
    types: './dist/react-redux.d.mts',
    'react-server': './dist/rsc.mjs',
    default: './dist/react-redux.mjs',
  })

  /** @type {[string, import('typescript').CompilerOptions][]} */
  const modes = [
    [
      'node10',
      {
        moduleResolution: ts.ModuleResolutionKind.Node10,
        module: ts.ModuleKind.CommonJS,
      },
    ],
    [
      'nodenext',
      {
        moduleResolution: ts.ModuleResolutionKind.NodeNext,
        module: ts.ModuleKind.NodeNext,
      },
    ],
    [
      'bundler',
      {
        moduleResolution: ts.ModuleResolutionKind.Bundler,
        module: ts.ModuleKind.ESNext,
      },
    ],
  ]
  for (const [name, options] of modes) {
    const filename = join(directory, `${name}.mts`)
    writeFileSync(
      filename,
      `
      import {useSelector, type TypedUseSelectorHook} from 'react-redux'
      const select: TypedUseSelectorHook<{count: number}> = useSelector
      const count: number = select(state => state.count)
    `,
    )
    const program = ts.createProgram([filename], {
      ...options,
      target: ts.ScriptTarget.ES2020,
      strict: true,
      noEmit: true,
      types: [],
      skipLibCheck: true,
      ignoreDeprecations: '6.0',
    })
    const diagnostics = ts.getPreEmitDiagnostics(program)
    assert.equal(
      diagnostics.length,
      0,
      `${name}: ${ts.formatDiagnosticsWithColorAndContext(diagnostics, {
        getCanonicalFileName: (filename) => filename,
        getCurrentDirectory: () => directory,
        getNewLine: () => '\n',
      })}`,
    )
  }
  console.log(
    'Packed React Redux: import/require identity, v9 context, SSR/RSC, and three TypeScript resolution modes passed',
  )
} finally {
  rmSync(directory, { recursive: true, force: true })
}
