// Production Webpack build of the stock app, minified with Webpack's default
// Terser setup. React is external, as in the Vite build.
//
// Package `exports` are ignored so react-redux resolves through its `module`
// field to `react-redux.legacy-esm.js`, as in Webpack 4. That file carries the
// signals code inline instead of re-exporting the signals bundle, so this build
// checks that bundlers can still drop each unused signals statement.

import path from 'node:path'
import webpack from 'webpack'

const here = path.resolve(import.meta.dirname, '..')

const compiler = webpack({
  mode: 'production',
  context: here,
  entry: './src/stock.js',
  output: { path: path.join(here, 'dist-webpack'), filename: 'main.js', clean: true },
  externals: {
    react: 'React',
    'react-dom': 'ReactDOM',
    'react-dom/client': 'ReactDOM',
  },
  resolve: { exportsFields: [], mainFields: ['browser', 'module', 'main'] },
  module: {
    rules: [{ test: /\.m?js$/, resolve: { fullySpecified: false } }],
  },
  performance: { hints: false },
})

compiler.run((err, stats) => {
  compiler.close(() => {})
  if (err || stats.hasErrors()) {
    console.error(err ?? stats.toString('errors-only'))
    process.exit(1)
  }
  console.log('Webpack build done')
})
