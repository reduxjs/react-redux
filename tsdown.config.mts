import type { UserConfig } from 'tsdown'
import { defineConfig } from 'tsdown'

const tsconfig = 'tsconfig.build.json'

export default defineConfig((options): UserConfig[] => {
  const commonOptions = {
    entry: {
      'react-redux': 'src/index.ts',
    },
    sourcemap: true,
    // `pnpm clean` already removes `dist/`; letting each of the three builds
    // clean would race them against each other.
    clean: false,
    hash: false,
    target: ['esnext'],
    tsconfig,
    dts: false,
    report: false,
    ...options,
  } satisfies UserConfig

  return [
    // Standard ESM, embedded `process.env.NODE_ENV` checks
    {
      ...commonOptions,
      name: 'Modern ESM',
      format: ['esm'],
      outExtensions: () => ({ js: '.mjs' }),
    },
    {
      ...commonOptions,
      name: 'ESM for RSC',
      entry: {
        rsc: 'src/index-rsc.ts',
      },
      format: ['esm'],
      outExtensions: () => ({ js: '.mjs' }),
    },

    {
      ...commonOptions,
      name: 'Type definitions',
      format: ['esm'],
      dts: { emitDtsOnly: true },
      outExtensions: () => ({ dts: '.d.mts' }),
    },
  ]
})
