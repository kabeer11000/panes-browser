import { describe, expect, test } from 'bun:test'
import { agglomerative, cosine, topK } from './cluster'

const near = (x: number, y: number): number[] => [x, y, 0, 0]
const far = (x: number): number[] => [0, 0, 1, x]

describe('cosine and topK', () => {
  test('cosine', () => {
    expect(cosine([1, 0], [1, 0])).toBeCloseTo(1)
    expect(cosine([1, 0], [0, 1])).toBeCloseTo(0)
    expect(cosine([1, 0], [-1, 0])).toBeCloseTo(-1)
    expect(cosine([0, 0], [1, 0])).toBe(0)
  })

  test('topK orders by score, honours k and the floor', () => {
    const items = [
      [0, 1],
      [1, 0.1],
      [1, 0],
      [0.7, 0.7]
    ]
    expect(topK([1, 0], items, 2).map((o) => o.index)).toEqual([2, 1])
    expect(topK([1, 0], items, 10, 0.5).map((o) => o.index)).toEqual([2, 1, 3])
  })
})

describe('agglomerative', () => {
  test('identical vectors cluster', () => {
    expect(
      agglomerative([
        [1, 0],
        [1, 0],
        [1, 0]
      ])
    ).toEqual([[0, 1, 2]])
  })

  test('orthogonal vectors do not', () => {
    expect(
      agglomerative([
        [1, 0, 0],
        [0, 1, 0],
        [0, 0, 1]
      ])
    ).toEqual([])
  })

  test('two topics make two clusters, in order of first member', () => {
    const v = [near(1, 0.1), far(0.1), near(1, 0.2), far(0.2), near(1, 0), far(0)]
    expect(agglomerative(v)).toEqual([
      [0, 2, 4],
      [1, 3, 5]
    ])
  })

  test('groups smaller than the minimum are dropped', () => {
    const v = [near(1, 0), near(1, 0.05), far(0)]
    expect(agglomerative(v)).toEqual([])
    expect(agglomerative(v, 0.75, 2)).toEqual([[0, 1]])
  })

  test('the same input gives the same answer', () => {
    const v = [near(1, 0.1), near(1, 0.2), near(1, 0), far(0), far(0.1), far(0.2)]
    expect(agglomerative(v)).toEqual(agglomerative(v))
  })

  test('empty and single inputs', () => {
    expect(agglomerative([])).toEqual([])
    expect(agglomerative([[1, 0]])).toEqual([])
  })
})

/** The merge-the-closest-pair version agglomerative replaced (O(n^3)): the reference it must agree with. */
function slowAgglomerative(vectors: number[][], threshold: number, minSize: number): number[][] {
  const sim = vectors.map((a) => vectors.map((b) => cosine(a, b)))
  let groups = vectors.map((_, i) => [i])
  const link = (a: number[], b: number[]): number => {
    let s = 0
    for (const i of a) for (const j of b) s += sim[i][j]
    return s / (a.length * b.length)
  }
  while (groups.length > 1) {
    let best = -Infinity
    let bi = -1
    let bj = -1
    for (let i = 0; i < groups.length; i++)
      for (let j = i + 1; j < groups.length; j++) {
        const l = link(groups[i], groups[j])
        if (l > best) [best, bi, bj] = [l, i, j]
      }
    if (best < threshold) break
    const merged = [...groups[bi], ...groups[bj]].sort((a, b) => a - b)
    groups = groups.filter((_, i) => i !== bi && i !== bj)
    groups.push(merged)
  }
  return groups.filter((g) => g.length >= minSize).sort((a, b) => a[0] - b[0])
}

/** Vectors around `topics` random centres (plus some loners), shuffled, from a fixed seed. */
function clustered(n: number, dim: number, topics: number, seed: number): number[][] {
  let s = seed
  const rnd = (): number => ((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648) * 2 - 1
  const centres = Array.from({ length: topics }, () => Array.from({ length: dim }, rnd))
  return Array.from({ length: n }, (_, i) =>
    i % 7 === 6 ? Array.from({ length: dim }, rnd) : centres[i % topics].map((c) => c + rnd() * 0.6)
  )
}

describe('agglomerative at board scale', () => {
  test('the same groups as merging the closest pair each round', () => {
    for (const seed of [1, 2, 3, 4, 5]) {
      const v = clustered(60, 16, 5, seed)
      for (const th of [0.3, 0.5, 0.7])
        expect(agglomerative(v, th, 3)).toEqual(slowAgglomerative(v, th, 3))
    }
  })
  test('500 tabs of 768-wide vectors in well under a second', () => {
    const v = clustered(500, 768, 12, 9)
    const t0 = performance.now()
    const groups = agglomerative(v)
    const ms = performance.now() - t0
    expect(groups.length).toBeGreaterThan(5)
    expect(ms).toBeLessThan(1000)
  })
})
