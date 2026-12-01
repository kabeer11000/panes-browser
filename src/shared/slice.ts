/**
 * Long work on main spread over turns: call the returned function between items, and it pauses (letting input,
 * IPC and painting in) once `budgetMs` of work has gone by since the last pause; otherwise it returns at once.
 * `now` and `pause` are given so it can be tested; in main they are performance.now and a setImmediate.
 */
export function timeSlicer(
  budgetMs: number,
  now: () => number,
  pause: () => Promise<void>
): () => Promise<void> | undefined {
  let since = now()
  return () => {
    if (now() - since < budgetMs) return undefined
    return pause().then(() => {
      since = now()
    })
  }
}
