import { gzipSync } from 'node:zlib'
import { rolldown } from 'rolldown'

const src = new URL('../src/', import.meta.url).pathname.replace(
  /^\/([A-Za-z]:)/,
  '$1',
)
const useSelector = `export { useSelector } from '${src}hooks/useSelector'`
const sliceTracked = `export { useSliceTrackedSelector } from '${src}hooks/useSliceTrackedSelector'`

const entries: Record<string, string> = {
  useSelector,
  useSliceTrackedSelector: sliceTracked,
  both: `${useSelector}; ${sliceTracked}`,
  index: `export * from '${src}index'`,
}

const sizes: Record<string, { min: number; gzip: number }> = {}
for (const [name, code] of Object.entries(entries)) {
  const bundle = await rolldown({
    input: 'size-entry',
    external: ['react', 'redux', 'react-dom'],
    transform: { define: { 'process.env.NODE_ENV': '"production"' } },
    plugins: [
      {
        name: 'size-entry',
        resolveId: (id) => (id === 'size-entry' ? id : null),
        load: (id) => (id === 'size-entry' ? code : null),
      },
    ],
  })
  const { output } = await bundle.generate({ format: 'esm', minify: true })
  const js = output[0].code
  sizes[name] = { min: js.length, gzip: gzipSync(js).length }
}
console.table(sizes)
