// Builds the example app three ways with Vite (minified) and reports the size
// of the react-redux + redux portion of the output. React itself is external.
//
//   stock    - Provider + useSelector + useDispatch + connect
//   signals  - unstable_SignalProvider + unstable_useSignalSelector +
//              useDispatch + connect
//   alias    - same source as `stock`, with 'react-redux' aliased to
//              'react-redux/signals'
//
// Run after installing the tarball under test: `pnpm measure`

import { gzipSync } from 'node:zlib'
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { build } from 'vite'
import react from '@vitejs/plugin-react'

const here = path.resolve(import.meta.dirname, '..')

const installed = await import('react-redux')
if (!('unstable_useSignalSelector' in installed)) {
  console.error(
    'The installed react-redux has no signals exports. Install a build from the signals branch first:\n' +
      '  pnpm remove react-redux && pnpm add ./package.tgz',
  )
  process.exit(1)
}

const stockSource = await readFile(path.join(here, 'src/main.tsx'), 'utf8')
const signalsSource = stockSource
  .replace(
    'Provider, connect, useDispatch, useSelector',
    'unstable_SignalProvider as SignalProvider, connect, useDispatch, unstable_useSignalSelector as useSignalSelector',
  )
  .replaceAll('useSelector(', 'useSignalSelector(')
  .replaceAll('<Provider ', '<SignalProvider ')
  .replaceAll('</Provider>', '</SignalProvider>')

const variants = [
  { name: 'stock', source: stockSource, alias: {} },
  { name: 'signals', source: signalsSource, alias: {} },
  {
    name: 'alias',
    source: stockSource,
    alias: { 'react-redux': 'react-redux/signals' },
  },
]

const reactExternals = ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime']

async function measure(variant, { externalizeReactRedux }) {
  // Entries must live inside the project so bare imports resolve to its
  // node_modules.
  const work = path.join(here, '.size', variant.name)
  await mkdir(work, { recursive: true })
  await writeFile(path.join(work, 'main.tsx'), variant.source)
  const outDir = path.join(work, externalizeReactRedux ? 'dist-without' : 'dist-with')

  await build({
    root: here,
    logLevel: 'silent',
    configFile: false,
    plugins: [react()],
    resolve: { alias: variant.alias },
    build: {
      outDir,
      emptyOutDir: true,
      minify: true,
      rollupOptions: {
        input: path.join(work, 'main.tsx'),
        external: externalizeReactRedux
          ? [...reactExternals, /^react-redux(\/|$)/]
          : reactExternals,
      },
    },
  })

  const assets = path.join(outDir, 'assets')
  const files = (await readdir(assets)).filter((f) => f.endsWith('.js'))
  const code = (
    await Promise.all(files.map((f) => readFile(path.join(assets, f))))
  ).join('')
  return { min: Buffer.byteLength(code), gz: gzipSync(code).byteLength }
}

// The app code and `redux` are identical whether or not react-redux is
// bundled, so the difference between the two builds is the react-redux cost
// alone, including its own dependencies (use-sync-external-store,
// alien-signals). Doing the subtraction on the gzipped totals is the closest
// available approximation of the gzipped cost.
const results = []
for (const variant of variants) {
  const withRR = await measure(variant, { externalizeReactRedux: false })
  const withoutRR = await measure(variant, { externalizeReactRedux: true })
  results.push({
    variant: variant.name,
    'react-redux min': withRR.min - withoutRR.min,
    'react-redux min+gz': withRR.gz - withoutRR.gz,
    'app total min': withRR.min,
    'app total min+gz': withRR.gz,
  })
}

await rm(path.join(here, '.size'), { recursive: true, force: true })
console.table(results)
