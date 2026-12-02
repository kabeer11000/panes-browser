import { Notification, type NativeImage } from 'electron'
import { alarmsOf, dueAlarms, nextAlarm, pendingAlarms, type Alarm } from '@shared/widgets'
import { AlarmBook } from '@shared/alarmBook'
import type { CanvasService } from './ai/canvas'
import type { SpaceStore } from './spaces'
import { JsonStore } from './store'

/** setTimeout's longest wait; anything later is looked at again then. */
const MAX_WAIT = 6 * 3600_000
/** Gone off this long before it was noticed (Panes was closed): said so in the notification. */
const LATE_MS = 90_000

/**
 * Board widgets that go off (a timer running out, a reminder coming due, see shared/widgets.ts) notify from here,
 * so they do whether the board is open, another space is on screen or the window is minimised. Each one is told once,
 * and only if it was seen still to come: what is still to come is kept on disk, so a reminder that came due while
 * Panes was closed is told once at the next start, while one that had already gone off when it first arrived (a
 * shared space's board joined or caught up later) is not (shared/widgets.ts dueAlarms).
 */
export class WidgetAlarms {
  // `pending`, not the `keys` (alarms told) kept before: those, read as still to come, would all be told again
  private seen = new JsonStore<{ pending: string[] }>('widget-alarms', { pending: [] })
  private timer: NodeJS.Timeout | null = null
  /** Shown notifications, held so they (and their click handlers) are not collected while on screen. */
  private shown = new Set<Notification>()
  private book = new AlarmBook((id) => alarmsOf(id, this.d.canvas.load(id).state?.notes ?? []))

  constructor(
    private d: {
      canvas: CanvasService
      spaces: SpaceStore
      icon?: NativeImage | string
      /** Bring the window up on that space's board. */
      open: (spaceId: number) => void
    }
  ) {}

  /**
   * Tell what is due, and wait for the next. Called on start and after each board save, with the space saved: only
   * that board is read again (the others are as they were last read, see AlarmBook).
   */
  check(saved?: number): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    const all = this.book.all(
      this.d.spaces.list().map((s) => s.id),
      saved
    )
    const now = Date.now()
    const was = new Set(this.seen.value.pending)
    for (const a of dueAlarms(all, was, now)) this.notify(a, now - a.at > LATE_MS)
    // only what is still to come on a board is remembered: a widget reset, set again or deleted is forgotten
    const pending = pendingAlarms(all, now)
    if (pending.length !== was.size || pending.some((k) => !was.has(k))) {
      this.seen.value = { pending }
      this.seen.save()
    }
    const next = nextAlarm(all, now)
    if (next === null) return
    this.timer = setTimeout(() => this.check(), Math.min(MAX_WAIT, Math.max(0, next - now) + 50))
    this.timer.unref?.()
  }

  private notify(a: Alarm, late: boolean): void {
    if (!Notification.isSupported()) return
    const when = new Date(a.at).toLocaleTimeString(undefined, {
      hour: 'numeric',
      minute: '2-digit'
    })
    const n = new Notification({
      title: a.title,
      body: late ? `${a.body} (due at ${when})` : a.body,
      icon: this.d.icon,
      urgency: 'critical',
      timeoutType: 'never'
    })
    this.shown.add(n)
    n.on('click', () => this.d.open(a.spaceId))
    n.on('close', () => this.shown.delete(n))
    n.show()
  }

  dispose(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
  }
}
