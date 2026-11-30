import { useCallback, useLayoutEffect, useRef } from 'react'

/**
 * A function whose identity never changes but always calls the latest `fn`. For handlers handed to memoised
 * children: a fresh arrow each render would make the child draw again whenever the parent does (the sidebar with
 * every tab, on every change of a drag). Only for event handlers: it must not be called during render.
 */
export function useStableCallback<A extends unknown[], R>(
  fn: (...args: A) => R
): (...args: A) => R {
  const ref = useRef(fn)
  useLayoutEffect(() => {
    ref.current = fn
  })
  return useCallback((...args: A) => ref.current(...args), [])
}
