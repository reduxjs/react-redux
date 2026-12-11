// Production Webpack build of the stock app, minified with Webpack's default
// Terser setup. React is external, as in the Vite build.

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
