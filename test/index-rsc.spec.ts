import * as rsc from '../src/index-rsc'
import * as main from '../src/index'
import * as signals from '../src/index-signals'
import pkg from '../package.json'

const notSupported = /not supported in React Server Components/

describe('React Server Components entry', () => {
  it.each([
    ['.', main],
    ['./signals', signals],
  ] as const)('is used for "%s" and has all of its exports', (path, entry) => {
    expect(pkg.exports[path]['react-server']).toBe('./dist/rsc.mjs')
    expect(Object.keys(rsc)).toEqual(expect.arrayContaining(Object.keys(entry)))
  })

  it.each([
    ['useSelector', rsc.useSelector],
    ['useDispatch', rsc.useDispatch],
    ['useStore', rsc.useStore],
    ['unstable_useSignalSelector', rsc.unstable_useSignalSelector],
    ['unstable_useSliceTrackedSelector', rsc.unstable_useSliceTrackedSelector],
  ])(
    'allows %s.withTypes() at module level, but throws when the hook is called',
    (_name, hook) => {
      const useTyped = hook.withTypes()

      expect(() => useTyped()).toThrow(notSupported)
    },
  )
})
