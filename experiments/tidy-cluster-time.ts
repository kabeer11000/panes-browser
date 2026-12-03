// Time of the AI tidy's grouping (src/shared/ai/cluster.ts agglomerative) at board scale: 768-wide vectors, as
// EmbeddingGemma gives. bun experiments/tidy-cluster-time.ts [n ...]
import { agglomerative } from '../src/shared/ai/cluster'
let s = 7
const rnd = (): number => ((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648) * 2 - 1
for (const n of process.argv.slice(2).map(Number).filter(Boolean).length
  ? process.argv.slice(2).map(Number)
  : [100, 250, 500, 1000]) {
  const centres = Array.from({ length: 12 }, () => Array.from({ length: 768 }, rnd))
  const v = Array.from({ length: n }, (_, i) => centres[i % 12].map((c) => c + rnd() * 0.6))
  const t0 = performance.now()
  const g = agglomerative(v)
  console.log(`${n} tabs: ${Math.round(performance.now() - t0)} ms, ${g.length} groups`)
}
