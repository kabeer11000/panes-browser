import { useLayoutEffect, useRef, type RefObject } from 'react'
import type { Space, SharePerson } from '@shared/types'
import { usePresence } from '@renderer/components/useShare'
import { samePage } from '@shared/share/doc'

/** The shared space: who is here, and the tabs shown live to them. */
export function useBoardPresence({ spaces, spaceId }: { spaces: Space[]; spaceId: number }): {
  sharedRef: RefObject<boolean>
  liveHosts: Map<string, { readonly name: string; readonly rtc: number }>
  thisSpace: Space | undefined
  liveTab: number | null
  showLive: (tabId: number | null) => void
  presenceRef: RefObject<SharePerson[]>
  presence: {
    people: SharePerson[]
    me: { name: string; color: string } | null
    liveTab: number | null
    point: (at: { x: number; y: number } | null) => void
  }
} {
  const thisSpace = spaces.find((x) => x.id === spaceId)
  const sharedRef = useRef(false)
  useLayoutEffect(() => {
    sharedRef.current = !!thisSpace?.shared
  })
  const presence = usePresence(spaceId, !!thisSpace?.shared)
  /** The tab this person shows live in this shared space (LiveShare), if any: main pushes it with the share state. */
  const liveTab = presence.liveTab
  const presenceRef = useRef(presence.people)
  /** The pages others show live here, by page, to whom: their tabs' cards wear it (no separate "is showing" chip). */
  const liveHosts = new Map(
    presence.people.flatMap((p) =>
      p.live && p.rtc ? [[samePage(p.live.url), { name: p.name, rtc: p.rtc }] as const] : []
    )
  )
  useLayoutEffect(() => {
    presenceRef.current = presence.people
  })
  const showLive = (tabId: number | null): void => void window.api.share?.showLive(spaceId, tabId)
  return { sharedRef, liveHosts, thisSpace, liveTab, showLive, presenceRef, presence }
}
