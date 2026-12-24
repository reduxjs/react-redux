import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export function writeResult(name: string, data: unknown) {
  const dir = process.env.BENCH_OUT
  if (!dir) return
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, name), JSON.stringify(data, null, 2))
}
