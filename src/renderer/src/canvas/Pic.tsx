import { useEffect, useReducer, useState } from 'react'
import { cardPicFit } from '@shared/cardPic'
import { bad, full, picLook, prepare, small, smallTurns } from './pics'
import { useBoardLod } from './boardLod'

/**
 * A card's picture: the decoded picture, or its small copy when `low` (the board zoomed far out) or until the picture
 * is decoded, or `fallback` until either is ready (or when it will not load). Fades in only the first time it shows.
 */
export function Pic({
  src,
  low: lowProp,
  fallback = null,
  onSize,
  page
}: {
  src: string
  /**
   * A page's picture in a box of this shape (width / height): the page's full width from its top, whatever the two
   * shapes (see shared/cardPic.ts). Without it, the stylesheet places the picture.
   */
  page?: number
  /** The small copy is enough; by default, whenever the board is zoomed far out. */
  low?: boolean
  fallback?: React.ReactNode
  /** The picture's own size, once it shows (a card takes the shape of the image it holds). */
  onSize?: (w: number, h: number) => void
}): React.JSX.Element | null {
  const [, bump] = useReducer((n: number) => n + 1, 0)
  const boardLow = useBoardLod()
  const low = lowProp ?? boardLow
  // Decoded for this card: kept here too, not only in the shared cache, which holds only a few full-size pictures and
  // let them go as other cards decoded theirs. Going by the cache alone, a card zoomed in near enough to show its
  // picture whole fell back to its 224 px small copy on its next render, stretched over the card, and stayed so.
  const [decoded, setDecoded] = useState<string | null>(null)
  if (!low && decoded !== src && full.has(src)) setDecoded(src)
  const fullOk = full.has(src) || decoded === src
  const smallUrl = small.peek(src)
  // Zoomed far out, a card showing its full picture moves to the small copy on its turn (smallTurns, a few cards a
  // frame). Drawn thirty times smaller than it is, the full picture aliased (hard dots, colour speckle, shimmer as the
  // board moved); the small copy is shrunk properly beforehand. Swapping every card at once was the stall that made
  // cards keep their full picture outright, and with it nearly every card kept it (its small copy was rarely ready
  // as it mounted).
  const [turned, setTurned] = useState(false)
  const [turnLow, setTurnLow] = useState(low)
  if (turnLow !== low) {
    setTurnLow(low)
    setTurned(false)
  }
  useEffect(() => {
    if (!low) return
    let dead = false
    void smallTurns.turn().then(() => {
      if (!dead) setTurned(true)
    })
    return () => {
      dead = true
    }
  }, [low])
  // a new picture of the same card (the page changed) replaces the old one once it is decoded, not before
  const pick = (keep: string | null): string | null =>
    bad.has(src)
      ? null
      : low
        ? keep === src && (!turned || !smallUrl)
          ? src
          : (smallUrl ?? (fullOk ? src : null))
        : fullOk || keep === src
          ? src
          : (smallUrl ?? null)
  const [last, setLast] = useState<string | null>(() => pick(null))
  const ready = pick(last)
  if (ready && ready !== last) setLast(ready)
  // a newer picture that will not load (its tab just closed) leaves the one it was to replace, not an empty card
  const shown = ready ?? last
  // shown from the first frame: no fade. Waited for: a short fade, so it does not pop
  const [fade] = useState(shown === null)
  useEffect(() => {
    if (bad.has(src)) return
    // keep it at the front of what is kept while a card shows it
    if (low) small.get(src)
    else full.get(src)
    if (low ? small.has(src) : full.has(src)) return
    let dead = false
    void prepare(src).then(() => {
      if (dead) return
      if (!low && full.has(src)) setDecoded(src)
      bump()
    })
    return () => {
      dead = true
    }
  }, [src, low])
  if (!shown) return <>{fallback}</>
  const look = page ? picLook(shown) : undefined
  const fit = look && page ? cardPicFit(look.ar, page) : null
  return (
    <img
      src={shown}
      alt=""
      decoding="sync"
      draggable={false}
      className={fade ? 'cv-pic-in' : undefined}
      // a page flatter than its card: drawn at the card's width over its own colour, not cut at the side
      style={
        fit?.fit === 'contain'
          ? { objectFit: 'contain', backgroundColor: look?.edge ?? undefined }
          : undefined
      }
      onLoad={(e) => {
        const i = e.currentTarget
        // the small copy has the same shape as the picture: either size says what the card should be
        if (i.naturalWidth > 0 && i.naturalHeight > 0) onSize?.(i.naturalWidth, i.naturalHeight)
      }}
    />
  )
}
