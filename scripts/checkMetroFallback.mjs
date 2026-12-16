import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

/** @type {{sources: (string | null)[]}} */
const map = JSON.parse(readFileSync(process.argv[2], 'utf8'))
const modules = map.sources
  .filter((source) => typeof source === 'string')
  .map((source) => source.split('\\').join('/'))
  .filter((source) => source.includes('/react-redux/dist/'))
assert.ok(modules.length > 0, 'Metro did not bundle the React Redux artifact')
assert.ok(
  modules.every((source) =>
    source.endsWith('/react-redux/dist/react-redux.mjs'),
  ),
  modules.join('\n'),
)
console.log(
  'Metro with package exports disabled resolves the ESM main fallback',
)
