import fs from 'node:fs/promises'
import path from 'node:path'
import type { Rolldown, UserConfig } from 'tsdown'
import { defineConfig } from 'tsdown'

async function writeCommonJSEntry() {
  await fs.writeFile(
    path.join('dist/cjs/', 'index.js'),
    `'use strict'
if (process.env.NODE_ENV === 'production') {
  module.exports = require('./react-redux.production.min.cjs')
} else {
  module.exports = require('./react-redux.development.cjs')
}`,
  )
  await fs.writeFile(
    path.join('dist/cjs/', 'signals.js'),
    `'use strict'
if (process.env.NODE_ENV === 'production') {
  module.exports = require('./react-redux-signals.production.min.cjs')
} else {
  module.exports = require('./react-redux-signals.development.cjs')
}`,
  )
}

const tsconfig = 'tsconfig.build.json'

// The main entry and the `react-redux/signals` entry share almost all of their
// code. Building them in the same config makes Rolldown hoist that code into a
// shared `src.*` chunk and leaves `react-redux.mjs` as a re-export shim, which
// changes the published main artifact and breaks the publish-ci snapshot of
// which file each bundler resolves. Each entry therefore gets its own build of
// every variant, at the cost of duplicating the shared code into the signals
// bundles.
const entries = {
  'react-redux': 'src/index.ts',
  'react-redux-signals': 'src/index-signals.ts',
}

type Variant = {
  name: string
  suffix: string
  options: Partial<UserConfig>
  // Output file extension of this variant's ESM bundles. Set only for the ESM
  // variants whose main bundle re-exports the signals bundle.
  esmExtension?: string
}

// The main ESM entry re-exports the signals API from the signals bundle
// instead of carrying its own copy. With `sideEffects: false`, bundlers drop
// that whole module when an app never imports a signals export. Dropping
// individual unused statements is not enough: Parcel and Turbopack lose the
// `/* @__PURE__ */` annotations and keep some module-level signals state. The
// two bundles share one `ReactReduxContext` through the global context cache.
//
// Rolldown emits the re-export as an `import` plus a name in the final
// `export {}` list. Turbopack only skips a side-effect-free module behind a
// direct `export {} from`, so `renderChunk` rewrites it into that form. The new
// statement overwrites the import in place, padded to the same length, and
// the trimmed export list is the last code in the file, so existing
// sourcemaps stay valid.
const signalsBundleImport = (file: string): Rolldown.Plugin => ({
  name: 'react-redux:signals-bundle-import',
  resolveId(id, importer) {
    if (
      id === './signals' &&
      importer &&
      /src[\\/]exports\.ts$/.test(importer)
    ) {
      return { id: `./${file}`, external: 'relative' }
    }
    return null
  },
  renderChunk(code) {
    const source = `./${file}`
    const importMatch = code.match(
      /import\s*\{([^}]*)\}\s*from\s*(["'])(\.\/[^"']+)\2;?/,
    )
    const exportMatch = code.match(
      /export\s*\{([^}]*)\};?(?=\s*(?:\/\/# sourceMappingURL=\S*\s*)?$)/,
    )
    if (
      !importMatch ||
      importMatch[3] !== source ||
      !exportMatch ||
      importMatch.index === undefined ||
      exportMatch.index === undefined
    ) {
      throw new Error(`Expected one import from ${source} and a final export`)
    }

    const importedByLocal = new Map<string, string>()
    for (const specifier of splitSpecifiers(importMatch[1])) {
      const [imported, local = imported] = specifier.split(/\s+as\s+/)
      importedByLocal.set(local, imported)
    }

    const reexports: string[] = []
    const kept: string[] = []
    for (const specifier of splitSpecifiers(exportMatch[1])) {
      const [local, exported = local] = specifier.split(/\s+as\s+/)
      const imported = importedByLocal.get(local)
      if (imported === undefined) {
        kept.push(specifier)
      } else {
        reexports.push(
          imported === exported ? imported : `${imported} as ${exported}`,
        )
      }
    }
    if (reexports.length !== importedByLocal.size) {
      throw new Error(`Every import from ${source} must be re-exported as is`)
    }

    const compact = !/\s/.test(exportMatch[0])
    const list = (names: string[]) =>
      compact ? `{${names.join(',')}}` : `{ ${names.join(', ')} }`
    const reexport = compact
      ? `export${list(reexports)}from"${source}";`
      : `export ${list(reexports)} from "${source}";`
    if (reexport.length > importMatch[0].length) {
      throw new Error(`Re-export of ${source} is longer than its import`)
    }

    const importEnd = importMatch.index + importMatch[0].length
    const exportEnd = exportMatch.index + exportMatch[0].length
    return {
      code:
        code.slice(0, importMatch.index) +
        reexport.padEnd(importMatch[0].length) +
        code.slice(importEnd, exportMatch.index) +
        (kept.length > 0
          ? compact
            ? `export${list(kept)};`
            : `export ${list(kept)};`
          : '') +
        code.slice(exportEnd),
      map: null,
    }
  },
})

const splitSpecifiers = (list: string): string[] =>
  list
    .split(',')
    .map((specifier) => specifier.trim())
    .filter(Boolean)

const variants: Variant[] = [
  // Standard ESM, embedded `process.env.NODE_ENV` checks
  {
    name: 'Modern ESM',
    suffix: '',
    esmExtension: '.mjs',
    options: {
      format: ['esm'],
      outExtensions: () => ({ js: '.mjs' }),
    },
  },

  // Support Webpack 4 by pointing `"module"` to a file with a `.js` extension
  // and optional chaining compiled away. React Native also resolves this file.
  // It stays a single file with the signals code inlined: Metro does not
  // tree-shake, so a re-export of the signals bundle would add that whole
  // bundle to every React Native app.
  {
    name: 'Legacy ESM, Webpack 4',
    suffix: '.legacy-esm',
    options: {
      target: ['es2017'],
      format: ['esm'],
      outExtensions: () => ({ js: '.js' }),
    },
  },

  // Meant to be served up via CDNs like `unpkg`.
  {
    name: 'Browser-ready ESM',
    suffix: '.browser',
    esmExtension: '.mjs',
    options: {
      platform: 'browser',
      env: {
        NODE_ENV: 'production',
      },
      format: ['esm'],
      outExtensions: () => ({ js: '.mjs' }),
      minify: true,
    },
  },
  {
    name: 'CJS Development',
    suffix: '.development',
    options: {
      env: {
        NODE_ENV: 'development',
      },
      format: ['cjs'],
      outDir: './dist/cjs/',
      outExtensions: () => ({ js: '.cjs' }),
    },
  },
  {
    name: 'CJS production',
    suffix: '.production.min',
    options: {
      env: {
        NODE_ENV: 'production',
      },
      format: ['cjs'],
      outDir: './dist/cjs/',
      outExtensions: () => ({ js: '.cjs' }),
      minify: true,
      onSuccess: async () => {
        await writeCommonJSEntry()
      },
    },
  },
  {
    name: 'Type definitions',
    suffix: '',
    options: {
      format: ['esm'],
      dts: { emitDtsOnly: true },
      outExtensions: () => ({ dts: '.d.ts' }),
    },
  },
]

export default defineConfig((options): UserConfig[] => {
  const commonOptions = {
    sourcemap: true,
    // `pnpm clean` already removes `dist/`; letting each of the builds
    // clean would race them against each other.
    clean: false,
    hash: false,
    target: ['esnext'],
    tsconfig,
    dts: false,
    report: false,
    // `alien-signals/system` is bundled rather than imported so the output
    // only needs resolvers that understand package `exports` for the
    // `react-redux/signals` subpath itself. Parcel's default resolver,
    // Webpack 4 and older Metro configs cannot resolve that subpath import,
    // and they would fail on it even in apps that never use signals.
    deps: {
      alwaysBundle: ['alien-signals/system'],
      onlyBundle: false,
    },
    ...options,
  } satisfies UserConfig

  const entryBuilds = Object.entries(entries).flatMap(([outName, source]) =>
    variants.map(
      ({
        name,
        suffix,
        esmExtension,
        options: variantOptions,
      }): UserConfig => ({
        ...commonOptions,
        name: `${name} (${outName})`,
        entry: { [outName + suffix]: source },
        ...(outName === 'react-redux' && esmExtension
          ? {
              plugins: [
                signalsBundleImport(
                  `react-redux-signals${suffix}${esmExtension}`,
                ),
              ],
            }
          : {}),
        ...variantOptions,
      }),
    ),
  )

  return [
    ...entryBuilds,
    {
      ...commonOptions,
      name: 'ESM for RSC',
      entry: {
        rsc: 'src/index-rsc.ts',
      },
      format: ['esm'],
      outExtensions: () => ({ js: '.mjs' }),
    },
  ]
})
