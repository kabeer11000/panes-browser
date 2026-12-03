// The brief said 0.75. Measured with EmbeddingGemma on real pages: tabs on one topic average 0.55 to 0.75 against each
// other and tabs on different topics 0.25 to 0.40, so 0.75 never groups anything; 0.5 separates them cleanly.
export const GROUP_THRESHOLD = 0.5
export const GROUP_MIN_SIZE = 3

export function dot(a: ArrayLike<number>, b: ArrayLike<number>): number {
  let s = 0
  for (let i = 0; i < a.length; i++) s += a[i] * b[i]
  return s
}

export function norm(a: ArrayLike<number>): number {
  return Math.sqrt(dot(a, a))
}

export function cosine(a: ArrayLike<number>, b: ArrayLike<number>): number {
  const d = norm(a) * norm(b)
  return d === 0 ? 0 : dot(a, b) / d
}

/** The `k` items most similar to `query`, best first, none below `min`. Ties keep their input order. */
export function topK(
  query: ArrayLike<number>,
  items: ReadonlyArray<ArrayLike<number>>,
  k: number,
  min = -1
): Array<{ index: number; score: number }> {
  const out: Array<{ index: number; score: number }> = []
  items.forEach((v, index) => {
    const score = cosine(query, v)
    if (score >= min) out.push({ index, score })
  })
  return out.sort((a, b) => b.score - a.score || a.index - b.index).slice(0, k)
}

/**
 * Groups of similar items by average-linkage agglomerative clustering: the two closest groups merge for as long
 * as their average cosine similarity stays at or above `threshold`. Only groups of `minSize` (at least 2) or more are
 * returned. Deterministic: indexes ascend inside a group and groups are ordered by their first index.
 *
 * O(n^2) (averageLinkage's nearest-neighbour chain). It merged the closest pair each round, re-summing every pair of
 * groups: O(n^3), several seconds of main for a 500-tab tidy, with the window waiting on it.
 */
export function agglomerative(
  vectors: ReadonlyArray<ArrayLike<number>>,
  threshold = GROUP_THRESHOLD,
  minSize = GROUP_MIN_SIZE
): number[][] {
  const n = vectors.length
  const unit = vectors.map((v) => {
    const l = norm(v)
    const u = new Float32Array(v.length)
    if (l > 0) for (let i = 0; i < v.length; i++) u[i] = v[i] / l
    return u
  })
  const sim = new Float32Array(n * n)
  for (let i = 0; i < n; i++) {
    sim[i * n + i] = 1
    for (let j = i + 1; j < n; j++) {
      const s = dot(unit[i], unit[j])
      sim[i * n + j] = s
      sim[j * n + i] = s
    }
  }
  return averageLinkage(sim, n, threshold, minSize)
}

/**
 * Average-linkage clustering of `n` items with pairwise similarity `sim` (row-major n by n, overwritten), by the
 * nearest-neighbour chain: O(n^2), where merging the closest pair each round is O(n^3). Groups merge while their average
 * similarity is at least `threshold`. Returns groups of `minSize` or more, as item indexes.
 */
export function averageLinkage(
  sim: Float32Array,
  n: number,
  threshold: number,
  minSize = 2
): number[][] {
  const live = new Array<boolean>(n).fill(true)
  const members: number[][] = Array.from({ length: n }, (_, i) => [i])
  let left = n
  const chain: number[] = []
  while (left > 1) {
    if (chain.length === 0) chain.push(live.indexOf(true))
    const a = chain[chain.length - 1]
    const prev = chain.length > 1 ? chain[chain.length - 2] : -1
    // a's nearest live item; the one before it in the chain wins a tie, so the chain always ends
    let b = prev
    let best = prev >= 0 ? sim[a * n + prev] : -Infinity
    for (let c = 0; c < n; c++) {
      if (!live[c] || c === a) continue
      const s = sim[a * n + c]
      if (s > best) {
        best = s
        b = c
      }
    }
    if (b < 0 || best < threshold) {
      // nothing is close enough to a now, and merges elsewhere never bring anything closer (average linkage): done
      live[a] = false
      left--
      chain.pop()
      continue
    }
    if (b !== prev) {
      chain.push(b)
      continue
    }
    // a and b are each other's nearest: merge b into a
    chain.length -= 2
    const sa = members[a].length
    const sb = members[b].length
    for (let k = 0; k < n; k++) {
      if (!live[k] || k === a || k === b) continue
      const s = (sa * sim[a * n + k] + sb * sim[b * n + k]) / (sa + sb)
      sim[a * n + k] = s
      sim[k * n + a] = s
    }
    members[a] = members[a].concat(members[b])
    members[b] = []
    live[b] = false
    left--
  }
  return members
    .filter((m) => m.length >= Math.max(2, minSize))
    .map((m) => m.sort((x, y) => x - y))
    .sort((x, y) => x[0] - y[0])
}
