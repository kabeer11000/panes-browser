/**
 * Keeping the blocker's page-side patches out of sight.
 *
 * Code that runs in a page's own world (the YouTube defences in src/shared/youtube.ts) has to replace some of the
 * page's built-ins, and an anti-adblock script looks for exactly that: a patched function prints its source, or for
 * a Proxy `function () { [native code] }` without its name, where the real one prints
 * `function parse() { [native code] }`; an error thrown through a patch carries an extra stack frame; and a
 * replaced helper (Reflect.apply, WeakMap.prototype.get...) or a trap looked up on Object.prototype would see the
 * patch at work every time the page calls it.
 *
 * stealthKit runs in the page, built from its own source like the rest of the page scripts, so it has to be
 * self-contained: no references outside its body. It answers each of the above:
 *  - every stand-in is a Proxy of the original, so its name, length, prototype and own keys are the original's,
 *    and Function.prototype.toString (itself replaced, the same way) prints the original's text for it;
 *  - the natives it calls later are taken when it starts, before any of the page's scripts, so a page that
 *    replaces them afterwards never sees them called;
 *  - handlers have no prototype, so a trap defined on Object.prototype is never consulted;
 *  - frames of code run without an address (what Electron's executeJavaScript runs) are taken out of the stack
 *    of any error thrown through a stand-in.
 *
 * Several kits can be installed in one page (and uBlock Origin's scriptlets install one of their own the same
 * way): each passes what it does not know to the one below, so they chain.
 */

export interface StealthKit {
  /** Reflect.apply as it was before the page ran. */
  apply: typeof Reflect.apply
  /**
   * A stand-in for `fn` that runs `impl` instead (which calls `target` itself as it needs). It reads as `fn`
   * everywhere a page can look, and keeps this script's frames out of what it throws.
   */
  wrap<T extends object>(fn: T, impl: (target: T, self: unknown, args: unknown[]) => unknown): T
  /** Takes the frames of injected code out of an error's stack, and hands the error back. */
  scrub<E>(err: E): E
}

export function stealthKit(): StealthKit {
  const apply = Reflect.apply
  const create = Object.create
  const ownDescriptor = Object.getOwnPropertyDescriptor
  const hasOwn = Object.prototype.hasOwnProperty
  const weakGet = WeakMap.prototype.get
  const weakSet = WeakMap.prototype.set
  const indexOf = String.prototype.indexOf
  const slice = String.prototype.slice
  /** Each stand-in and the function it stands for. */
  const originals = new WeakMap<object, unknown>()

  /**
   * A stack line from code run without an address: `at f (<anonymous>:3:9)` or `at <anonymous>:3:9`. The page's
   * own code always has one (its eval'd code reads `eval at ..., <anonymous>:3:9`), and built-ins carry no line
   * number (`at JSON.parse (<anonymous>)`), so neither is taken.
   */
  const injected = (line: string): boolean => {
    if ((apply(indexOf, line, ['(<anonymous>:']) as number) >= 0) return true
    const at = apply(indexOf, line, ['at <anonymous>:']) as number
    if (at < 0) return false
    for (let i = 0; i < at; i++) if (line[i] !== ' ') return false
    return true
  }

  const scrub = <E>(err: E): E => {
    if (typeof err !== 'object' || err === null) return err
    try {
      // the descriptor, not the property: a getter of the page's is never run
      const d = ownDescriptor(err, 'stack')
      if (!d || !apply(hasOwn, d, ['value']) || typeof d.value !== 'string') return err
      const stack: string = d.value
      let out = ''
      let kept = 0
      let from = 0
      let dropped = false
      while (from <= stack.length) {
        let end = apply(indexOf, stack, ['\n', from]) as number
        if (end < 0) end = stack.length
        const line = apply(slice, stack, [from, end]) as string
        if (injected(line)) dropped = true
        else out = kept++ ? out + '\n' + line : line
        from = end + 1
      }
      if (dropped) (err as unknown as { stack: string }).stack = out
    } catch {
      // a frozen error, or a stack that is not ours to change: thrown as it is
    }
    return err
  }

  const wrap = <T extends object>(
    fn: T,
    impl: (target: T, self: unknown, args: unknown[]) => unknown
  ): T => {
    const handler = create(null) as ProxyHandler<T>
    handler.apply = (target, self, args) => {
      try {
        return impl(target, self, args)
      } catch (err) {
        throw scrub(err)
      }
    }
    const proxy = new Proxy(fn, handler)
    apply(weakSet, originals, [proxy, fn])
    return proxy
  }

  // Each stand-in prints as its original; anything else goes on to the toString below this one.
  Function.prototype.toString = wrap(Function.prototype.toString, (target, self, args) => {
    const original = apply(weakGet, originals, [self])
    return apply(target, original === undefined ? self : original, args)
  })

  return { apply, wrap, scrub }
}
