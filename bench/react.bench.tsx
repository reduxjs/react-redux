import { flushSync } from 'react-dom'
import type { Root as ReactRoot } from 'react-dom/client'
import { createRoot } from 'react-dom/client'
import { bench, describe } from 'vitest'
import {
  Provider,
  unstable_useSliceTrackedSelector as useSliceTrackedSelector,
  useSelector,
} from '../src/index'
import type { UseSelector } from '../src/index'
import type { Root } from './helpers'
import { ITEMS, keyName, makeDriver, makeRoot, makeStore } from './helpers'

type Mode = 'notifyOnly' | 'rerender'

const hooks: Record<string, UseSelector> = {
  useSelector,
  useSliceTrackedSelector,
}

interface RowProps {
  index: number
  keyIndex: number
  mode: Mode
  useHook: UseSelector
}

function Row({ index, keyIndex, mode, useHook }: RowProps) {
  const key = keyName(keyIndex)
  const value = useHook((state: Root) =>
    mode === 'rerender' ? state[key].v : state[key].items[index % ITEMS],
  )
  return <li>{value}</li>
}

function mount(useHook: UseSelector, n: number, k: number, mode: Mode) {
  const store = makeStore(makeRoot(k))
  const container = document.createElement('ul')
  document.body.appendChild(container)
  const root: ReactRoot = createRoot(container)
  const rows = Array.from({ length: n }, (_, i) => (
    <Row key={i} index={i} keyIndex={i % k} mode={mode} useHook={useHook} />
  ))
  flushSync(() => {
    root.render(<Provider store={store}>{rows}</Provider>)
  })
  const dispatch = makeDriver(store, k, 1)
  return {
    dispatch: () => flushSync(dispatch),
    unmount: () => {
      flushSync(() => root.unmount())
      container.remove()
    },
  }
}

for (const mode of ['notifyOnly', 'rerender'] as const) {
  for (const n of [1000, 5000]) {
    for (const k of [5, 20, 100]) {
      describe(`${mode} N=${n} K=${k}`, () => {
        for (const [name, useHook] of Object.entries(hooks)) {
          let mounted: ReturnType<typeof mount> | undefined
          bench(
            name,
            () => {
              if (!mounted) throw new Error('setup did not run')
              mounted.dispatch()
            },
            {
              time: 500,
              warmupTime: 100,
              setup: () => {
                mounted = mount(useHook, n, k, mode)
              },
              teardown: () => {
                mounted?.unmount()
                mounted = undefined
              },
            },
          )
        }
      })
    }
  }
}
