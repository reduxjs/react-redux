/**
 * Runs `app.tsx` for every combination in rotated rounds, one Node process
 * per measurement, and prints median microseconds per dispatch.
 *
 * bun bench/app/run.ts [rounds]
 */
import { spawnSync } from 'node:child_process'

const rounds = Number(process.argv[2] ?? 7)
const outDir = 'node_modules/.cache/slice-tracked-bench'
const build = spawnSync('bun', [
  'build',
  'bench/app/app.tsx',
  '--target=node',
  '--define',
  'process.env.NODE_ENV="production"',
  '--external=react',
  '--external=react-dom',
  '--external=jsdom',
  `--outfile=${outDir}/app.mjs`,
])
if (build.status !== 0) throw new Error(build.stderr.toString())

const jobs: string[][] = []
for (const n of ['1000', '2000', '5000']) {
  for (const update of ['form', 'entities']) {
    for (const kind of ['lookup', 'memoPerRow', 'memoShared', 'work']) {
      for (const hook of ['useSelector', 'tracked']) {
        jobs.push([hook, n, update, kind])
      }
    }
  }
}

const samples = new Map<string, number[]>(jobs.map((job) => [job.join(), []]))
for (let r = 0; r < rounds; r++) {
  const offset = Math.floor((r * jobs.length) / rounds)
  const order = [...jobs.slice(offset), ...jobs.slice(0, offset)]
  if (r % 2) order.reverse()
  for (const job of order) {
    const run = spawnSync('node', [`${outDir}/app.mjs`, ...job], {
      env: { ...process.env, NODE_ENV: 'production' },
    })
    if (run.status !== 0) throw new Error(run.stderr.toString())
    samples.get(job.join())!.push(Number(run.stdout.toString()))
  }
}

const summarize = (job: string[]) => {
  const sorted = samples.get(job.join())!.toSorted((a, b) => a - b)
  return {
    median: sorted[Math.floor(sorted.length / 2)],
    range: `${sorted[0].toFixed(0)}-${sorted[sorted.length - 1].toFixed(0)}`,
  }
}
console.log(
  'n | update | selector | useSelector (range) | tracked (range) | ratio',
)
for (let i = 0; i < jobs.length; i += 2) {
  const stock = summarize(jobs[i])
  const tracked = summarize(jobs[i + 1])
  console.log(
    [
      ...jobs[i].slice(1),
      `${stock.median.toFixed(0)} (${stock.range})`,
      `${tracked.median.toFixed(0)} (${tracked.range})`,
      (tracked.median / stock.median).toFixed(2),
    ].join(' | '),
  )
}
