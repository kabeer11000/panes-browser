/**
 * Shared spaces in Panes (tasks/shared-spaces.md): each shared space's board kept in step with everyone in its room
 * through the relay, end to end encrypted. The board stays the board (CanvasService saves it as ever); this is the
 * seam: a local save writes what changed into the room's document, a change from elsewhere comes back as a board,
 * saved and handed to the board page.
 *
 * The room's secret never leaves this file: it is kept encrypted by the system (safeStorage) in its own store, never
 * on the space (spaces are sent to the window whole). The space only says that it is shared.
 */
import {
  app,
  clipboard,
  ipcMain,
  nativeImage,
  Notification,
  safeStorage,
  type BrowserWindow
} from 'electron'
import { existsSync, mkdirSync, readFileSync } from 'fs'
import { rename, writeFile } from 'fs/promises'
import { randomUUID } from 'crypto'
import { userInfo } from 'os'
import { extname, join } from 'path'
import * as Y from 'yjs'
import { emptyState, type CanvasState } from '@shared/ai/canvas'
import { ShareClient, type ShareStatus } from '@shared/share/client'
import { inviteLink, newRoom, parseInvite } from '@shared/share/crypto'
import {
  fromJoin as joinToInvite,
  joinVerdict,
  turnServer,
  type OwnTurn,
  type ServerPolicy
} from '@shared/share/servers'
import {
  chatOf,
  chatOwner,
  chatToTell,
  clearIn,
  deleteIn,
  editIn,
  sayIn,
  watchChat,
  type ChatFile,
  type ChatMe,
  type ChatMessage
} from '@shared/share/chat'
import {
  isEmptyDoc,
  maskFileUrl,
  SHARED_FILE_TITLE,
  parseSealed,
  readInto,
  scrubLocal,
  SHAREABLE_FILE,
  sharedSeq,
  withTabs,
  writeDiff
} from '@shared/share/doc'
import { sharingPaused } from '@shared/ai/canvasItems'
import type { PermissionPromptState, SharePerson, ShareState } from '@shared/types'
import { ICE_SERVERS, parseRemoteInput, type RemoteInput } from '@shared/share/live'
import { encodeJpeg } from './jpegEncoder'
import { JsonStore } from './store'
import type { SpaceStore } from './spaces'
import type { CanvasService } from './ai/canvas'

/** The relay Panes uses (share/server, on Render); PANES_SHARE_RELAY points a test copy at a local one. */
export const SHARE_RELAY = (
  process.env['PANES_SHARE_RELAY'] || 'https://panes-share.onrender.com'
).replace(/\/+$/, '')
const LOCAL = 'panes-local'
/** How long a burst of changes from elsewhere is gathered before the board is rebuilt and sent (one frame or so). */
const APPLY_MS = 30
const PERSIST_MS = 800
/** Tabs' pictures for the others: looked at this often, one tab at most this often, a few per look, this size. */
const PIC_TICK_MS = 15_000
/** Tab changes gathered this long before they go to the rooms (a page loading changes its tab many times). */
const TABS_MOVED_MS = 400
const PIC_EVERY_MS = 30_000
const PICS_PER_ROUND = 4
const PIC_WIDTH = 320
const PIC_QUALITY = 62
/** Pictures of the others' tabs kept opened, at most. */
const PICS_KEPT = 300
const COLORS = [
  '#f97316',
  '#22c55e',
  '#3b82f6',
  '#a855f7',
  '#ec4899',
  '#14b8a6',
  '#eab308',
  '#ef4444'
]
/** Panes' own server as an origin (as invite links and the settings name servers). */
const OWN_RELAY = new URL(SHARE_RELAY).origin

interface Saved {
  relay: string
  room: string
  /** The secret, sealed by the system (base64); `plain` when the system has no store for it. */
  secret: string
  plain?: boolean
  /** The last log entry this machine holds. */
  have: number
}

interface Room {
  /** Older Panes' local paths were taken out of the room (once it had caught up). */
  scrubbed?: boolean
  /** The tab this person shows live here, if any. */
  liveTab?: number
  spaceId: number
  saved: Saved
  doc: Y.Doc
  client: ShareClient
  /** The board the window holds (its last save, or the last board from here it took): what the next diff of a local
   * save is taken against. Never a board only sent: a save made before the window took it would undo what it brought. */
  last: CanvasState | null
  /** Boards sent to the window, by number, until it says which it took (share:took). */
  sent: Map<number, CanvasState>
  sentN: number
  tookN: number
  status: ShareStatus
  people: SharePerson[]
  applyTimer?: NodeJS.Timeout
  persistTimer?: NodeJS.Timeout
  /** The document's last write to disk, which the next one waits for (see persistSoon). */
  persisting?: Promise<void>
}

export interface ShareDeps {
  win: BrowserWindow
  spaces: SpaceStore
  canvas: CanvasService
  /** A space was added or changed (the window is told). */
  refresh: () => void
  /** Make a new space and go to it. */
  createSpace: () => { id: number }
  /** A tab's title, for the card the others see of it. */
  tabTitle: (tabId: number) => string
  /** A tab's address now; null once it has closed. */
  tabUrl: (tabId: number, spaceId: number) => string | null
  /** The space's normal tabs (no private or Tor ones), in tab order. */
  tabsOf: (spaceId: number) => Array<{ id: number; url: string }>
  /** A tab's picture (a JPEG data address) and when it was taken; null and 0 when it has none. */
  thumbOf: (tabId: number) => Buffer | null
  thumbAt: (tabId: number) => number
  /** Showing a tab live (main/tabs.ts): keep it painting or stop; its address and title; input from the driver. */
  setLiveShared: (tabId: number, on: boolean) => boolean
  liveInfo: (tabId: number) => { url: string; title: string } | null
  remoteInput: (tabId: number, ev: RemoteInput) => void
  /** Where the pointer is over that tab on screen (fractions of its page), or null. */
  pointerIn: (tabId: number) => { x: number; y: number } | null
  /** That tab's page cursor (CSS name). */
  cursorIn: (tabId: number) => string
  /** Where that tab's main video is (fractions of its page), or null. */
  videoIn: (tabId: number) => Promise<[number, number, number, number] | null>
  /** The shape the watchers see that tab in (width / height). */
  setLiveAspect: (tabId: number, aspect: number) => void
  /** Bring the window up on a space's board (a chat notification was clicked). */
  openBoard: (spaceId: number) => void
  /** The shared-spaces settings: the server for new spaces, known servers, the policy for others, an own TURN. */
  servers: () => {
    newServer: string | null
    known: string[]
    policy: ServerPolicy
    turn: OwnTurn | null
  }
  /** A server said yes to: its spaces join without asking from now on. */
  rememberServer: (origin: string) => void
  /** Panes' own question on the card above every page; the choice's index, or null when put away. */
  confirm: (c: NonNullable<PermissionPromptState['confirm']>) => Promise<number | null>
  /** Ask whether someone may drive the live tab, above every page (PermissionManager.askDrive). */
  askDrive: (name: string, color: string) => { answer: Promise<boolean>; cancel: () => void }
  /** The board's files (CanvasContent): a card's file read, and a shared one kept as the board's own copy. */
  files: {
    bytes: (req: { file: string }) => Promise<{ data: Uint8Array } | null>
    store: (req: {
      data: Uint8Array
      name: string
      shared?: boolean
    }) => Promise<{ file: string } | null>
  }
}

/** The largest file a board shares (in parts of FILE_PART: the relay takes one store item of about 5 MB at most). */
const FILE_MAX = 25 * 1024 * 1024
const FILE_PART = 5 * 1024 * 1024

export class ShareService {
  private store = new JsonStore<{
    rooms: Record<string, Saved>
    /** This person, as the others see them: a name they can change, a colour kept from the first share on. */
    me?: { name: string; color: string; id?: string }
  }>('shares', { rooms: {} })
  private rooms = new Map<number, Room>()

  private get me(): { name: string; color: string; id?: string } {
    if (!this.store.value.me) {
      this.store.value.me = {
        name: userInfo().username || 'Someone',
        color: COLORS[Math.floor(Math.random() * COLORS.length)]
      }
      this.store.save()
    }
    return this.store.value.me
  }

  /** This person in every room, lasting (the document's own id changes each start): whose tabs are whose. */
  private get who(): string {
    const me = this.me
    if (!me.id) {
      me.id = randomUUID().slice(0, 12)
      this.store.save()
    }
    return me.id
  }

  /**
   * This person's shared tabs go into the room with their titles (see TabMirror): the cards they shared and the tab
   * they show live, nothing else. The live tab goes even without a card yet (shown from the tab view).
   */
  private tabsOut(spaceId: number): {
    by: string
    title: (id: number) => string
    pic: (id: number) => string | undefined
    url: (id: number) => string | null
    all: () => Array<{ id: number; url: string }>
    live?: number
    files: (file: string) => string | null
    who: { name: string; color: string }
  } {
    const room = this.rooms.get(spaceId)
    const live = room?.liveTab
    return {
      files: (file) => (room ? this.sealedFor(room, file) : null),
      by: this.who,
      who: { name: this.me.name, color: this.me.color },
      title: (id) => this.d.tabTitle(id),
      url: (id) => this.d.tabUrl(id, spaceId),
      all: () => this.d.tabsOf(spaceId).filter((t) => t.id === live),
      pic: (id) => this.sentPics.get(`${spaceId}:${id}`)?.id,
      live
    }
  }

  /** The cards of this person's tabs that go to the room: those shared, and the live one (with a card made for it). */
  private sharedCards(room: Room, last: CanvasState): CanvasState['cards'] {
    const live = room.liveTab
    const s =
      live === undefined
        ? last
        : withTabs(
            last,
            this.d.tabsOf(room.spaceId).filter((t) => t.id === live)
          )
    return s.cards.filter((c) => c.shared || c.id === live)
  }

  /** This person's tabs' pictures sent to each room: by space and tab, the store id and when the picture was taken. */
  private sentPics = new Map<string, { id: string; at: number; sent: number }>()
  /** Pictures of the others' tabs, opened, by store id (image addresses), and those on their way. */
  private pics = new Map<string, string>()
  private picsComing = new Set<string>()
  private picTimer: NodeJS.Timeout | null = null

  /**
   * Every little while: the pictures of this person's tabs in each shared space that changed since they last went
   * (one tab at most every PIC_EVERY_MS, a few per round), shrunk and sealed into the room's store. The tab's card
   * in the room then names it, and the others see the page as it looks.
   */
  private async sendPics(): Promise<void> {
    let budget = PICS_PER_ROUND
    // a tab shown live: its title and address said again (it may have moved on), or the show ends (it closed)
    for (const room of this.rooms.values()) this.liveAnnounce(room)
    for (const room of this.rooms.values()) {
      if (room.status !== 'live' || !room.last) continue
      let changed = false
      // only the tabs this person shared (and the live one): a private tab's picture never leaves the machine
      for (const c of this.sharedCards(room, room.last)) {
        if (budget <= 0) break
        // only a normal tab of this space now (see TabManager.tabUrl): never another space's under an old card's id
        const url = c.id > 0 && !c.private ? this.d.tabUrl(c.id, room.spaceId) : null
        if (url === null) continue
        // a shared tab on another site than it was shared on: its picture stays home (see sharingPaused)
        if (c.id !== room.liveTab && sharingPaused(c, url)) continue
        const key = `${room.spaceId}:${c.id}`
        const at = this.d.thumbAt(c.id)
        const was = this.sentPics.get(key)
        if (!at || (was && (at <= was.at || Date.now() - was.sent < PIC_EVERY_MS))) continue
        const data = this.d.thumbOf(c.id)
        if (!data) continue
        const img = nativeImage.createFromBuffer(data)
        if (img.isEmpty()) continue
        budget--
        // resized and encoded off main (main/jpegEncoder.ts)
        const jpeg = await encodeJpeg(img, { quality: PIC_QUALITY, width: PIC_WIDTH })
        const id = await room.client.putBlob(new Uint8Array(jpeg))
        if (!id || !this.rooms.has(room.spaceId)) continue
        this.sentPics.set(key, { id, at, sent: Date.now() })
        changed = true
      }
      // the cards name their pictures now: the tabs go into the room again (nothing else changed)
      if (changed && room.last)
        writeDiff(room.doc, room.last, room.last, LOCAL, this.tabsOut(room.spaceId))
    }
  }

  /**
   * Files of this computer shared on a board, by space and path: their sealed id in the room once they are there, ''
   * while going, null when they cannot go (too big, not a picture or PDF). Kept for this run: after a restart a shared
   * file goes once more (ponytail: keep them with the room if re-sending large files ever matters).
   */
  private sealedFiles = new Map<string, string | null>()
  /** Shared files that came from the room, by sealed id: the path of this computer's copy; and those on their way. */
  private gotFiles = new Map<string, string>()
  private filesComing = new Set<string>()
  /** Shared files that could not be had (gone from the relay, or not well-formed): not asked for again this run. */
  private filesGone = new Set<string>()

  /** A shared file's sealed id in the room; null until it is there (it goes now, and the board is written again then). */
  private sealedFor(room: Room, file: string): string | null {
    const key = `${room.spaceId}:${file}`
    const have = this.sealedFiles.get(key)
    if (have !== undefined) return have || null
    this.sealedFiles.set(key, '')
    void this.sealFile(room, file).then((sealed) => {
      // a failed upload (the network) is tried again on the next write; one that can never go is not
      if (sealed === undefined) this.sealedFiles.delete(key)
      else this.sealedFiles.set(key, sealed)
      if (sealed && this.rooms.get(room.spaceId) === room && room.last)
        writeDiff(room.doc, room.last, room.last, LOCAL, this.tabsOut(room.spaceId))
    })
    return null
  }

  /** A file into the room's store, in parts: "id1.id2/.ext"; null when it cannot go, undefined when it failed. */
  private async sealFile(room: Room, file: string): Promise<string | null | undefined> {
    const ext = extname(file).toLowerCase()
    if (!SHAREABLE_FILE.test(ext)) return null
    const got = await this.d.files.bytes({ file })
    if (!got || got.data.byteLength > FILE_MAX) return null
    const ids: string[] = []
    for (let at = 0; at < got.data.byteLength || at === 0; at += FILE_PART) {
      const id = await room.client.putBlob(got.data.subarray(at, at + FILE_PART))
      if (!id) return undefined
      ids.push(id)
    }
    return `${ids.join('.')}/${ext}`
  }

  /** A shared file's copy on this computer, once it is here; fetched the first time it is wanted. */
  private fileOf(room: Room): (sealed: string) => string | undefined {
    return (sealed) => {
      const have = this.gotFiles.get(sealed)
      if (have !== undefined || this.filesComing.has(sealed) || this.filesGone.has(sealed))
        return have
      const parsed = parseSealed(sealed)
      if (!parsed) return void this.filesGone.add(sealed)
      this.filesComing.add(sealed)
      void (async (): Promise<void> => {
        const parts: Uint8Array[] = []
        for (const id of parsed.ids) {
          const bytes = await room.client.getBlob(id)
          if (!bytes) return void this.filesGone.add(sealed)
          parts.push(bytes)
        }
        const size = parts.reduce((n, p) => n + p.byteLength, 0)
        if (size > FILE_MAX) return void this.filesGone.add(sealed)
        const data = new Uint8Array(size)
        let at = 0
        for (const p of parts) {
          data.set(p, at)
          at += p.byteLength
        }
        // kept as the board's own copy (named by its content; the board reads only from there)
        const kept = await this.d.files.store({ data, name: 'Shared' + parsed.ext, shared: true })
        if (!kept) return
        this.gotFiles.set(sealed, kept.file)
        if (this.rooms.get(room.spaceId) === room) this.applySoon(room)
      })().finally(() => this.filesComing.delete(sealed))
      return undefined
    }
  }

  /** A picture of someone else's tab, once it is here; asked for the first time it is wanted. */
  private picOf(room: Room): (id: string) => string | undefined {
    return (id) => {
      const have = this.pics.get(id)
      if (have !== undefined || this.picsComing.has(id)) return have
      this.picsComing.add(id)
      void room.client
        .getBlob(id)
        .then((bytes) => {
          if (!bytes) return
          if (this.pics.size >= PICS_KEPT) this.pics.delete(this.pics.keys().next().value!)
          this.pics.set(id, 'data:image/jpeg;base64,' + Buffer.from(bytes).toString('base64'))
          if (this.rooms.get(room.spaceId) === room) this.applySoon(room)
        })
        .finally(() => this.picsComing.delete(id))
      return undefined
    }
  }

  /** The name the others see (every room is told at once). */
  setName(name: string): void {
    const n = name.trim().slice(0, 40)
    if (!n) return
    this.store.value.me = { ...this.me, name: n }
    this.store.save()
    for (const room of this.rooms.values()) {
      room.client.awareness.setLocalStateField('user', this.me)
      // their tabs' cards carry the name too (TabMirror.who): renamed there as well
      if (room.last) writeDiff(room.doc, room.last, room.last, LOCAL, this.tabsOut(room.spaceId))
      this.tell(room)
    }
  }

  constructor(private d: ShareDeps) {}

  private get dir(): string {
    const p = join(app.getPath('userData'), 'share')
    mkdirSync(p, { recursive: true })
    return p
  }

  /** Every shared space connects once the window is up. */
  init(): void {
    this.picTimer ??= setInterval(() => void this.sendPics(), PIC_TICK_MS)
    for (const [id, saved] of Object.entries(this.store.value.rooms)) {
      const spaceId = Number(id)
      if (!this.d.spaces.get(spaceId)) {
        delete this.store.value.rooms[id]
        continue
      }
      // one room that cannot open (its secret no longer decrypts: another Windows account's keys, a restored copy)
      // stays off this run, kept as it is; it must never stop Panes starting
      try {
        this.open(spaceId, saved)
      } catch (err) {
        console.warn(`share: space ${spaceId} could not open its room:`, err)
      }
    }
  }

  private seal(secret: string): Pick<Saved, 'secret' | 'plain'> {
    if (safeStorage.isEncryptionAvailable())
      return { secret: safeStorage.encryptString(secret).toString('base64') }
    return { secret, plain: true }
  }

  private secretOf(s: Saved): string {
    return s.plain ? s.secret : safeStorage.decryptString(Buffer.from(s.secret, 'base64'))
  }

  private docFile(room: string): string {
    return join(this.dir, `${room}.ydoc`)
  }

  /** Connect a shared space: its document from disk (it opens offline), then the relay. */
  private open(spaceId: number, saved: Saved): Room {
    const doc = new Y.Doc()
    const file = this.docFile(saved.room)
    if (existsSync(file)) {
      try {
        Y.applyUpdate(doc, readFileSync(file), LOCAL)
      } catch {
        saved.have = 0 // a broken copy: fetch everything again
      }
    }
    const room: Room = {
      spaceId,
      saved,
      doc,
      last: this.d.canvas.load(spaceId).state,
      status: 'connecting',
      people: [],
      sent: new Map(),
      sentN: 0,
      tookN: 0,
      client: null as unknown as ShareClient
    }
    room.client = new ShareClient({
      relay: saved.relay,
      room: saved.room,
      secret: this.secretOf(saved),
      doc,
      have: saved.have,
      onStatus: (s) => {
        room.status = s
        // where the others reach this person for a live tab's signals (the relay's id, new each connection)
        if (s === 'syncing' || s === 'live')
          room.client.awareness.setLocalStateField('rtc', room.client.me)
        // caught up: paths on someone's computer that older Panes put in the room come out (doc.ts)
        if (s === 'live' && !room.scrubbed) {
          room.scrubbed = true
          scrubLocal(room.doc, LOCAL)
        }
        this.tell(room)
      },
      onSignal: (from, data) => {
        if (!this.d.win.isDestroyed())
          this.d.win.webContents.send(
            'share:signal',
            room.spaceId,
            from,
            new TextDecoder().decode(data)
          )
      },
      onHave: (n) => {
        saved.have = n
        this.persistSoon(room)
      }
    })
    room.client.awareness.setLocalStateField('user', this.me)
    // files can be sent straight here (renderer/fileSend.ts); a browser in the room cannot take them
    room.client.awareness.setLocalStateField('files', true)
    room.client.awareness.on('change', () => this.onPresence(room))
    doc.on('update', (_u: Uint8Array, origin: unknown) => {
      this.persistSoon(room)
      if (origin !== LOCAL) this.applySoon(room)
    })
    doc.getMap('meta').observe(() => this.onMeta(room))
    // the room's chat, to the window as it changes (shared/share/chat.ts); someone else's new message is a
    // notification while the window is not in front (not the history there when the room opens, nor the backlog
    // caught up on while syncing, see chatToTell)
    let heard: string | null | undefined
    watchChat(doc, (messages) => {
      if (!this.d.win.isDestroyed())
        this.d.win.webContents.send('share:chat', spaceId, { messages, me: this.chatMe(doc) })
      const before = heard
      heard = messages.at(-1)?.id ?? null
      const latest = chatToTell(messages, before, this.chatMe(doc), room.status === 'live')
      if (!latest) return
      if (this.d.win.isDestroyed() || this.d.win.isFocused() || !Notification.isSupported()) return
      const space = this.d.spaces.get(spaceId)
      const n = new Notification({
        title: space ? `${latest.name} in ${space.name}` : latest.name,
        body: latest.text.slice(0, 240),
        silent: false
      })
      n.on('click', () => this.d.openBoard(spaceId))
      n.show()
    })
    this.rooms.set(spaceId, room)
    return room
  }

  private persistSoon(room: Room): void {
    clearTimeout(room.persistTimer)
    room.persistTimer = setTimeout(() => {
      // Written without the main thread waiting on the disk (a board's document is hundreds of kilobytes, and it was
      // written synchronously as often as every PERSIST_MS while people worked on it), one write after the other, to
      // a temporary file renamed over the old one, so a crash mid-write leaves the last copy whole.
      const file = this.docFile(room.saved.room)
      const bytes = Y.encodeStateAsUpdate(room.doc)
      room.persisting = (room.persisting ?? Promise.resolve())
        .then(async () => {
          await writeFile(file + '.tmp', bytes)
          await rename(file + '.tmp', file)
        })
        .catch((err: unknown) => console.error('[share] could not save the document:', err))
      this.store.save()
    }, PERSIST_MS)
  }

  /** Changes from elsewhere: the board made again from the document (with this person's own parts), saved, shown. */
  private applySoon(room: Room): void {
    clearTimeout(room.applyTimer)
    room.applyTimer = setTimeout(() => {
      const base =
        room.last ?? this.d.canvas.load(room.spaceId).state ?? emptyState(this.d.canvas.boot)
      const next = {
        ...readInto(room.doc, base, this.who, this.picOf(room), this.fileOf(room)),
        seq: sharedSeq(base.seq, room.doc.clientID)
      }
      this.d.canvas.saveQuiet(room.spaceId, next)
      const n = ++room.sentN
      room.sent.set(n, next)
      // no board open for it: what is on disk is what the board will open with
      if (this.d.win.isDestroyed()) return void (room.last = next)
      this.d.win.webContents.send('canvas:remote', room.spaceId, next, n)
    }, APPLY_MS)
  }

  /** A board saved here: what changed since the board it was made from goes into the room. */
  onLocalSave(spaceId: number, state: CanvasState): void {
    const room = this.rooms.get(spaceId)
    if (!room) return
    writeDiff(room.doc, room.last, state, LOCAL, this.tabsOut(spaceId))
    // someone's tabs hidden or shown again on this board: read the room into it again (readInto keeps them off)
    const hidChanged =
      (room.last?.hiddenMirrors ?? []).join() !== (state.hiddenMirrors ?? []).join()
    room.last = state
    // the room has changes this board was not made with: the two together go back to it
    if (room.sentN > room.tookN || hidChanged) this.applySoon(room)
  }

  /**
   * The window took board `n` from here (0: it opened the board from disk). Saves after this are made from it.
   */
  took(spaceId: number, n: number): void {
    const room = this.rooms.get(spaceId)
    if (!room) return
    if (n === 0) {
      room.last = this.d.canvas.load(spaceId).state ?? room.last
      room.tookN = room.sentN
    } else {
      const b = room.sent.get(n)
      if (!b) return
      room.last = b
      room.tookN = n
    }
    for (const k of room.sent.keys()) if (k <= room.tookN) room.sent.delete(k)
  }

  /** The space's name, colour and icon came (or changed) from the room. */
  private onMeta(room: Room): void {
    const m = room.doc.getMap<string>('meta')
    const name = m.get('name')
    const color = m.get('color')
    const icon = m.get('icon')
    const space = this.d.spaces.get(room.spaceId)
    if (!space) return
    const patch: Record<string, string> = {}
    if (name && name !== space.name) patch.name = name
    if (color && color !== space.color) patch.color = color
    if (icon && icon !== space.icon) patch.icon = icon
    if (Object.keys(patch).length === 0) return
    this.d.spaces.update(room.spaceId, patch)
    this.d.refresh()
  }

  /** This space's name, colour and icon, written for the others (when it changes here, or on sharing). */
  /**
   * Only what `keys` names (what the person changed here): a space's other settings changing (how it browses, its
   * theme) must not send its name again. A space just joined has a stand-in name until the room's arrives, and
   * writing that back renamed the space for everyone.
   */
  writeMeta(spaceId: number, keys: readonly string[] = ['name', 'color', 'icon']): void {
    const room = this.rooms.get(spaceId)
    const space = this.d.spaces.get(spaceId)
    if (!room || !space) return
    const m = room.doc.getMap<string>('meta')
    room.doc.transact(() => {
      for (const k of ['name', 'color', 'icon'] as const) {
        const v = space[k]
        if (keys.includes(k) && typeof v === 'string' && m.get(k) !== v) m.set(k, v)
      }
    }, LOCAL)
  }

  private onPresence(room: Room): void {
    const people: SharePerson[] = []
    room.client.awareness.getStates().forEach((st, id) => {
      if (id === room.doc.clientID) return
      const s = st as {
        user?: { name?: string; color?: string }
        cursor?: { x: number; y: number } | null
        rtc?: unknown
        files?: unknown
        live?: { title?: unknown; url?: unknown } | null
      }
      if (!s.user) return
      people.push({
        id,
        name: String(s.user.name ?? 'Someone').slice(0, 40),
        color: /^#[0-9a-f]{6}$/i.test(s.user.color ?? '') ? (s.user.color as string) : COLORS[0],
        cursor:
          s.cursor && Number.isFinite(s.cursor.x) && Number.isFinite(s.cursor.y)
            ? { x: s.cursor.x, y: s.cursor.y }
            : null,
        rtc: typeof s.rtc === 'number' && Number.isSafeInteger(s.rtc) ? s.rtc : 0,
        files: s.files === true,
        live:
          s.live && typeof s.live.url === 'string' && s.live.url.length > 0 // only shown, never opened
            ? { url: s.live.url.slice(0, 2000), title: String(s.live.title ?? '').slice(0, 200) }
            : null
      })
    })
    room.people = people
    this.tell(room)
  }

  /** The window hears how a shared space is doing: connected or not, and who is in it (cursors included). */
  private tell(room: Room): void {
    if (this.d.win.isDestroyed()) return
    this.d.win.webContents.send('share:state', room.spaceId, this.stateOf(room))
  }

  private stateOf(room: Room): ShareState {
    return { status: room.status, people: room.people, me: this.me, liveTab: room.liveTab ?? null }
  }

  state(spaceId: number): ShareState | null {
    const room = this.rooms.get(spaceId)
    return room ? this.stateOf(room) : null
  }

  /** Share a space: its room is made and its board goes up. The invite link comes back. */
  start(spaceId: number): string | null {
    if (!this.d.spaces.get(spaceId)) return null
    const existing = this.rooms.get(spaceId)
    if (existing) return this.link(spaceId)
    const { room, secret } = newRoom()
    // Panes' own server, or the one set for new shared spaces (Settings: a community or self-hosted one)
    const relay = this.d.servers().newServer ?? SHARE_RELAY
    const saved: Saved = { relay, room, ...this.seal(secret), have: 0 }
    this.store.value.rooms[String(spaceId)] = saved
    this.store.save()
    const r = this.open(spaceId, saved)
    // the board as it is now: everything goes up as the room's first change (from this person's id block on)
    const board = this.d.canvas.load(spaceId).state ?? emptyState(this.d.canvas.boot)
    r.last = null
    this.onLocalSave(spaceId, board)
    this.writeMeta(spaceId)
    // who shared it owns the room's chat (may take back anyone's message, clear it): see chat.ts, opAllowed
    r.doc.transact(() => r.doc.getMap('meta').set('owner', this.who), LOCAL)
    this.d.spaces.setShared(spaceId, true)
    // this person counts ids in their own block from now on
    const moved = { ...board, seq: sharedSeq(board.seq, r.doc.clientID) }
    r.last = moved
    this.d.canvas.saveQuiet(spaceId, moved)
    const n = ++r.sentN
    r.sent.set(n, moved)
    if (!this.d.win.isDestroyed()) this.d.win.webContents.send('canvas:remote', spaceId, moved, n)
    this.d.refresh()
    return inviteLink(saved.relay, saved.room, secret)
  }

  /**
   * A new link: the space moves to a new room (its board goes with it) and the old link stops working. Everyone who
   * had it is cut off (they keep their copy of the board, in the old room); people come back only with the new link.
   */
  reset(spaceId: number): string | null {
    if (!this.rooms.has(spaceId)) return null
    this.stop(spaceId)
    return this.start(spaceId)
  }

  /** The invite link of a shared space. */
  link(spaceId: number): string | null {
    const s = this.store.value.rooms[String(spaceId)]
    return s ? inviteLink(s.relay, s.room, this.secretOf(s)) : null
  }

  /**
   * Whether a link is an invite to a shared space: on Panes' own server, a known one, or (as the settings say) any
   * other; panes://join from a web board's Open in Panes too. Whether it is joined is `join`'s to say.
   */
  isInvite(link: string): boolean {
    const p = parseInvite(fromJoin(link))
    return (
      !!p &&
      (p.relay === OWN_RELAY ||
        this.d.servers().policy !== 'listed' ||
        this.d.servers().known.includes(p.relay))
    )
  }

  /** An invite link on the clipboard for a room this Panes is not in yet (the search popover offers to join it). */
  async clipboardInvite(): Promise<string | null> {
    const text = (await clipboard.readText()).trim()
    if (text.length > 300 || !this.isInvite(text)) return null
    const p = parseInvite(fromJoin(text))
    if (!p || Object.values(this.store.value.rooms).some((s) => s.room === p.room)) return null
    return text
  }

  /**
   * Join from an invite link: a new space, its board coming in from the room. The space's id, or null. A space on a
   * server not run by Panes and not known here is asked about first (once per server), or refused, as set.
   */
  async join(link: string): Promise<number | null> {
    const p = parseInvite(fromJoin(link))
    if (!p) return null
    // already in it: go there
    for (const [id, s] of Object.entries(this.store.value.rooms))
      if (s.room === p.room && s.relay.replace(/\/+$/, '') === p.relay) return Number(id)
    const sv = this.d.servers()
    const verdict = joinVerdict(p.relay, { own: OWN_RELAY, known: sv.known, policy: sv.policy })
    if (verdict === 'refuse') {
      await this.d.confirm({
        title: 'This space is on a server you have not added',
        detail: `${new URL(p.relay).host} is not run by Panes. To join spaces there, add it in Settings, Shared space servers.`,
        choices: [{ label: 'OK', tone: 'primary' }]
      })
      return null
    }
    if (verdict === 'ask') {
      const host = new URL(p.relay).host
      const pick = await this.d.confirm({
        title: `Join a space on ${host}?`,
        detail:
          `${host} is a server not run by Panes. It cannot read the space (everything is encrypted), but it sees who ` +
          'connects and when. People who open the link in a web browser rely on that server for the page itself.',
        choices: [{ label: 'Join', tone: 'primary' }, { label: 'Cancel' }]
      })
      if (pick !== 0) return null
      this.d.rememberServer(p.relay)
    }
    const space = this.d.createSpace()
    this.d.spaces.update(space.id, { name: 'Shared space', browseWith: 'canvas' })
    const saved: Saved = { relay: p.relay, room: p.room, ...this.seal(p.secret), have: 0 }
    this.store.value.rooms[String(space.id)] = saved
    this.store.save()
    const r = this.open(space.id, saved)
    r.last = emptyState(this.d.canvas.boot)
    this.d.spaces.setShared(space.id, true)
    this.d.refresh()
    // a room that was empty is still a room: nothing more to wait for
    if (!isEmptyDoc(r.doc)) this.applySoon(r)
    return space.id
  }

  /** Stop sharing (or leave): this machine keeps its copy of the board, the room is left. */
  stop(spaceId: number): void {
    const room = this.rooms.get(spaceId)
    if (room?.liveTab !== undefined) this.d.setLiveShared(room.liveTab, false)
    if (room) {
      room.client.destroy()
      clearTimeout(room.applyTimer)
      clearTimeout(room.persistTimer)
      this.rooms.delete(spaceId)
    }
    delete this.store.value.rooms[String(spaceId)]
    this.store.save()
    this.d.spaces.setShared(spaceId, false)
    this.d.refresh()
  }

  /** The computer woke: every room that dropped meanwhile connects again now. */
  wake(): void {
    for (const room of this.rooms.values()) room.client.reconnectNow()
  }

  /**
   * Show a tab live to everyone in the space (null stops): it keeps painting, and the others hear of it (its title
   * and address, in presence) and can ask for its picture over WebRTC (the board's LiveShare). One at a time.
   */
  showLive(spaceId: number, tabId: number | null): boolean {
    const room = this.rooms.get(spaceId)
    if (!room) return false
    if (room.liveTab !== undefined && room.liveTab !== tabId)
      this.d.setLiveShared(room.liveTab, false)
    this.askDriveCancel(spaceId) // a question about the tab that was live goes with it
    if (tabId === null) {
      room.liveTab = undefined
      room.client.awareness.setLocalStateField('live', null)
      this.tell(room)
      this.tabsMoved() // its card leaves the others' boards (unless it was shared as well)
      return true
    }
    if (!this.d.setLiveShared(tabId, true)) return false
    room.liveTab = tabId
    this.liveAnnounce(room)
    this.tell(room)
    this.tabsMoved() // its card reaches the others' boards, where it plays
    return true
  }

  /** ICE servers for a live tab's calls in this space, from its relay (STUN, and TURN when the relay has a key). */
  /** The ICE servers for a live tab's calls: the person's own TURN server when set, else what the room's server hands out. */
  async iceServers(spaceId: number): Promise<RTCIceServer[] | null> {
    const own = turnServer(this.d.servers().turn)
    if (own) return [...ICE_SERVERS, own]
    return (await this.rooms.get(spaceId)?.client.iceServers()) ?? null
  }

  liveTabOf(spaceId: number): number | null {
    return this.rooms.get(spaceId)?.liveTab ?? null
  }

  /** The live tab's title and address, to the others (again when its page changes). */
  liveAnnounce(room: Room): void {
    if (room.liveTab === undefined) return
    const info = this.d.liveInfo(room.liveTab)
    if (!info) return void this.showLive(room.spaceId, null) // the tab went
    // a file of this computer: neither its path nor its name (see maskFileUrl), the same key as its card's (writeTabs)
    const file = /^file:/i.test(info.url)
    room.client.awareness.setLocalStateField('live', {
      title: file ? SHARED_FILE_TITLE : info.title,
      url: file ? maskFileUrl(info.url, `${this.who}:${room.liveTab}`) : info.url
    })
  }

  /**
   * The tabs changed (one closed, went elsewhere, was retitled): the others' copies of this person's tabs follow at
   * once, not when the board is next saved (closing a tab away from the board never saves it, and the others kept
   * it), and the live one is said again or ends.
   */
  tabsMoved(): void {
    if (this.tabsTimer) return
    this.tabsTimer = setTimeout(() => {
      this.tabsTimer = null
      for (const room of this.rooms.values()) {
        this.liveAnnounce(room)
        if (room.last) writeDiff(room.doc, room.last, room.last, LOCAL, this.tabsOut(room.spaceId))
      }
    }, TABS_MOVED_MS)
  }
  private tabsTimer: NodeJS.Timeout | null = null

  signal(spaceId: number, to: number, data: string): void {
    const room = this.rooms.get(spaceId)
    if (room && to > 0 && data.length < 64_000)
      void room.client.signal(to, new TextEncoder().encode(data))
  }

  /** Input from whoever drives the live tab (the board let them: the host's own window decides that). */
  input(spaceId: number, ev: RemoteInput): void {
    const room = this.rooms.get(spaceId)
    if (room?.liveTab !== undefined) this.d.remoteInput(room.liveTab, ev)
  }

  /** A shared space's chat: the latest messages, and this person's id in them (theirs are drawn on the right). */
  chat(spaceId: number): { messages: ChatMessage[]; me: ChatMe } | null {
    const room = this.rooms.get(spaceId)
    return room ? { messages: chatOf(room.doc), me: this.chatMe(room.doc) } : null
  }

  /** This person in a room's chat: this session's document id, and the lasting id their messages carry. */
  private chatMe(doc: Y.Doc): ChatMe {
    const from = this.who
    return {
      client: doc.clientID,
      from,
      name: this.me.name,
      color: this.me.color,
      ...(chatOwner(doc) === from ? { owner: true } : {})
    }
  }

  /** Change, take back or clear in a space's chat, as this person (the rules are checked again in chat.ts). */
  editChat(spaceId: number, id: string, text: string): void {
    const room = this.rooms.get(spaceId)
    if (room) editIn(room.doc, this.who, id, text, LOCAL)
  }

  deleteChat(spaceId: number, id: string): void {
    const room = this.rooms.get(spaceId)
    if (room) deleteIn(room.doc, this.who, id, LOCAL)
  }

  clearChat(spaceId: number): void {
    const room = this.rooms.get(spaceId)
    if (room) clearIn(room.doc, this.who, LOCAL)
  }

  /** Say something in a shared space's chat, as this person. */
  /** Say something in the space's chat; with `file`, offer that file there (checked again in sayIn). */
  say(spaceId: number, text: string, file?: unknown): void {
    const room = this.rooms.get(spaceId)
    if (room)
      sayIn(room.doc, { ...this.me, id: this.who }, text, LOCAL, Date.now(), file as ChatFile | undefined)
  }

  /** The live tab's page cursor, for the driver (null when nothing is shown live). */
  /** The live tab's main video, for the watchers' Focus on video. */
  async liveVideo(spaceId: number): Promise<[number, number, number, number] | null> {
    const room = this.rooms.get(spaceId)
    return room?.liveTab !== undefined ? this.d.videoIn(room.liveTab) : null
  }

  pageCursor(spaceId: number): string | null {
    const room = this.rooms.get(spaceId)
    return room?.liveTab !== undefined ? this.d.cursorIn(room.liveTab) : null
  }

  /** Where the host's pointer is over their live tab in this space, for the watchers (null: not over it). */
  pointer(spaceId: number): { x: number; y: number } | null {
    const room = this.rooms.get(spaceId)
    return room?.liveTab !== undefined ? this.d.pointerIn(room.liveTab) : null
  }

  /** Where this person's pointer is on the board (board coordinates), or null when it left. */
  cursor(spaceId: number, at: { x: number; y: number } | null): void {
    this.rooms.get(spaceId)?.client.awareness.setLocalStateField('cursor', at)
  }

  /** The question to let someone drive, per space, while it waits (one at a time: a new one replaces it). */
  private driveAsks = new Map<number, () => void>()

  /** Ask this person whether someone may drive their live tab in a space. */
  async askDrive(spaceId: number, name: string, color: string): Promise<boolean> {
    const room = this.rooms.get(spaceId)
    if (room?.liveTab === undefined) return false
    this.driveAsks.get(spaceId)?.()
    const q = this.d.askDrive(name, color)
    this.driveAsks.set(spaceId, q.cancel)
    const yes = await q.answer
    if (this.driveAsks.get(spaceId) === q.cancel) this.driveAsks.delete(spaceId)
    // still showing that tab: a yes for a show that ended lets no one in
    return yes && this.rooms.get(spaceId)?.liveTab === room.liveTab
  }

  askDriveCancel(spaceId: number): void {
    this.driveAsks.get(spaceId)?.()
    this.driveAsks.delete(spaceId)
  }

  /** A space deleted: its room is left. */
  forget(spaceId: number): void {
    if (this.store.value.rooms[String(spaceId)]) this.stop(spaceId)
  }
}

/** panes://join/... (a web board's Open in Panes) as the invite link it stands for (shared/share/servers.ts). */
export const fromJoin = (link: string): string => joinToInvite(link, OWN_RELAY)

export function registerShare(d: ShareDeps): ShareService {
  const svc = new ShareService(d)
  const mine = (e: { sender: unknown }): boolean => e.sender === d.win.webContents
  const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : -1)
  ipcMain.handle('share:start', (e, id: unknown) => (mine(e) ? svc.start(num(id)) : null))
  ipcMain.handle('share:link', (e, id: unknown) => (mine(e) ? svc.link(num(id)) : null))
  ipcMain.handle('share:reset', (e, id: unknown) => (mine(e) ? svc.reset(num(id)) : null))
  ipcMain.handle('share:join', (e, link: unknown) =>
    mine(e) && typeof link === 'string' ? svc.join(link) : null
  )
  ipcMain.handle('share:state', (e, id: unknown) => (mine(e) ? svc.state(num(id)) : null))
  ipcMain.on('share:name', (e, name: unknown) => {
    if (mine(e) && typeof name === 'string') svc.setName(name)
  })
  ipcMain.handle('share:clipboard', (e) => (mine(e) ? svc.clipboardInvite() : null))
  ipcMain.on('share:stop', (e, id: unknown) => {
    if (mine(e)) svc.stop(num(id))
  })
  ipcMain.on('share:took', (e, id: unknown, n: unknown) => {
    if (mine(e) && typeof n === 'number' && Number.isInteger(n) && n >= 0) svc.took(num(id), n)
  })
  ipcMain.handle('share:ask-drive', (e, id: unknown, name: unknown, color: unknown) =>
    mine(e) && typeof name === 'string'
      ? svc.askDrive(
          num(id),
          name,
          typeof color === 'string' && /^#[0-9a-f]{3,8}$/i.test(color) ? color : '#888'
        )
      : false
  )
  ipcMain.on('share:ask-drive-cancel', (e, id: unknown) => {
    if (mine(e)) svc.askDriveCancel(num(id))
  })
  ipcMain.handle('share:show-live', (e, id: unknown, tab: unknown) =>
    mine(e) ? svc.showLive(num(id), typeof tab === 'number' ? tab : null) : false
  )
  ipcMain.handle('share:live-tab', (e, id: unknown) => (mine(e) ? svc.liveTabOf(num(id)) : null))
  ipcMain.handle('share:ice', (e, id: unknown) => (mine(e) ? svc.iceServers(num(id)) : null))
  ipcMain.handle('share:pointer', (e, id: unknown) => (mine(e) ? svc.pointer(num(id)) : null))
  ipcMain.on('share:live-aspect', (e, id: unknown, aspect: unknown) => {
    if (!mine(e) || typeof aspect !== 'number' || !(aspect > 0.3 && aspect < 4)) return
    const tab = svc.liveTabOf(num(id))
    if (tab !== null) d.setLiveAspect(tab, aspect)
  })
  ipcMain.handle('share:page-cursor', (e, id: unknown) =>
    mine(e) ? svc.pageCursor(num(id)) : null
  )
  ipcMain.handle('share:live-video', (e, id: unknown) => (mine(e) ? svc.liveVideo(num(id)) : null))
  ipcMain.handle('share:chat', (e, id: unknown) => (mine(e) ? svc.chat(num(id)) : null))
  ipcMain.on('share:say', (e, id: unknown, text: unknown, file: unknown) => {
    if (mine(e) && typeof text === 'string') svc.say(num(id), text, file ?? undefined)
  })
  ipcMain.on('share:chat-edit', (e, id: unknown, msg: unknown, text: unknown) => {
    if (mine(e) && typeof msg === 'string' && typeof text === 'string')
      svc.editChat(num(id), msg, text)
  })
  ipcMain.on('share:chat-delete', (e, id: unknown, msg: unknown) => {
    if (mine(e) && typeof msg === 'string') svc.deleteChat(num(id), msg)
  })
  ipcMain.on('share:chat-clear', (e, id: unknown) => {
    if (mine(e)) svc.clearChat(num(id))
  })
  ipcMain.on('share:signal', (e, id: unknown, to: unknown, data: unknown) => {
    if (mine(e) && typeof data === 'string') svc.signal(num(id), num(to), data)
  })
  ipcMain.on('share:input', (e, id: unknown, event: unknown) => {
    const ev = parseRemoteInput(event)
    if (mine(e) && ev) svc.input(num(id), ev)
  })
  ipcMain.on('share:cursor', (e, id: unknown, at: unknown) => {
    if (!mine(e)) return
    const p = at as { x?: unknown; y?: unknown } | null
    svc.cursor(
      num(id),
      p &&
        typeof p.x === 'number' &&
        typeof p.y === 'number' &&
        Number.isFinite(p.x) &&
        Number.isFinite(p.y)
        ? { x: p.x, y: p.y }
        : null
    )
  })
  return svc
}
