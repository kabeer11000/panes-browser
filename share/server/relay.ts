/**
 * The shared spaces relay (tasks/shared-spaces.md): rooms of people editing one board. It keeps each room's log of
 * sealed changes and passes changes, cursors and WebRTC signals between the people in it. It cannot read any of it:
 * everything is encrypted with a key from the invite link's secret, which never reaches it.
 *
 * A room is made by the first person to come with its token; after that the token must match (only its hash is
 * kept). Rooms nobody has opened for ROOM_DAYS are deleted.
 *
 * Run: bun share/server/relay.ts   (PORT, DATA_DIR, WEB_DIR; TURN_URLS + TURN_SECRET for a TURN server of your own,
 * or TURN_KEY_ID + TURN_KEY_API_TOKEN for Cloudflare TURN,
 * from the environment)
 */
import { Database } from 'bun:sqlite'
import { createHmac } from 'crypto'
import { mkdirSync } from 'fs'
import { join } from 'path'
import type { ServerWebSocket } from 'bun'
import {
  COMPACT_AFTER,
  frame,
  jsonFrame,
  MAX_BLOB,
  MAX_MESSAGE,
  MAX_PEERS,
  NUMS,
  T,
  unframe,
  type Welcome
} from '../../src/shared/share/wire'
import { cleanBatch, USAGE_MAX_BYTES } from '../../src/shared/share/usage'

const ROOM_DAYS = 90
/** How long usage batches are kept. */
const USAGE_DAYS = 180
const ROOM_RE = /^[A-Za-z0-9_-]{16,64}$/
const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/
/** Changes one person may send a second, on average (a drag sends many; a burst is allowed). */
const RATE = 60
const BURST = 240

export interface RelayOptions {
  port: number
  dataDir: string
  /** The built web board (share/web/dist): served at /s/<room>. */
  webDir?: string
  /**
   * A Cloudflare TURN key (Realtime > TURN): GET /ice/<room> hands its short-lived credentials to people in a room, for
   * shared browsing where no direct path between two people is found. Without it, STUN only.
   */
  turn?: { keyId: string; token: string }
  /**
   * A TURN server of this relay's own (coturn and others with `use-auth-secret`): GET /ice/<room> hands out
   * short-lived logins made from the shared secret (the TURN REST scheme). Used instead of `turn` when set.
   */
  ownTurn?: { urls: string[]; secret: string }
  /** For tests: what the TURN credentials are fetched with. */
  fetchTurn?: typeof fetch
  /** The key GET /usage/stats wants (x-key); without one, nobody can read the usage statistics. */
  statsKey?: string
  /** Abuse limits (defaults in LIMITS). */
  limits?: Partial<Limits>
}

/** What keeps one person from filling the relay: pictures per room, how fast they come, how many rooms are made. */
export interface Limits {
  /** A room's pictures, all told; past it the oldest go (they are snapshots, replaced as pages change). */
  roomBlobBytes: number
  /** Pictures a room may send a minute. */
  blobsPerMinute: number
  /** New rooms one address may make an hour. */
  newRoomsPerHour: number
}
export const LIMITS: Limits = {
  roomBlobBytes: 100 * 1024 * 1024,
  blobsPerMinute: 60,
  newRoomsPerHour: 30
}

/** A token bucket: `per` tokens over `ms`, at most `per` held. */
class Buckets {
  private m = new Map<string, { t: number; at: number }>()
  constructor(
    private per: number,
    private ms: number
  ) {}
  take(key: string, now = Date.now()): boolean {
    const b = this.m.get(key) ?? { t: this.per, at: now }
    b.t = Math.min(this.per, b.t + ((now - b.at) / this.ms) * this.per)
    b.at = now
    this.m.set(key, b)
    if (b.t < 1) return false
    b.t--
    return true
  }
  /** Forget the full ones (nothing to remember about them). */
  sweep(now = Date.now()): void {
    for (const [k, b] of this.m)
      if (b.t + ((now - b.at) / this.ms) * this.per >= this.per) this.m.delete(k)
  }
}

/** What everyone gets with no TURN key, and alongside it. */
export const STUN_SERVERS: RTCIceServer[] = [
  { urls: 'stun:stun.cloudflare.com:3478' },
  { urls: 'stun:stun.l.google.com:19302' }
]
/**
 * A login for a TURN server set up with a shared secret (coturn's use-auth-secret, the TURN REST scheme): the user
 * name is when it stops working (unix seconds), the password that name signed with the secret (HMAC-SHA1, base64).
 */
export function turnLogin(
  secret: string,
  now = Date.now(),
  ttl = TURN_TTL
): { username: string; credential: string } {
  const username = `${Math.floor(now / 1000) + ttl}:panes`
  const credential = createHmac('sha1', secret).update(username).digest('base64')
  return { username, credential }
}

/** How long TURN credentials last, and how long one set is handed out before fresh ones are asked for. */
const TURN_TTL = 86400
const TURN_REUSE = 6 * 3600_000

interface Conn {
  room: string
  id: number
  tokens: number
  at: number
}

interface UsageRow {
  at: number
  id: string
  v: string
  os: string
  ram: number
  boot: number | null
  active: number
  actions: string
  sites: string
}

/** The top `n` of a tally, biggest first. */
const top = (m: Map<string, number>, n: number): Array<[string, number]> =>
  [...m].sort((a, b) => b[1] - a[1]).slice(0, n)

/** What GET /usage/stats answers: people, time in use, startup, and the most used commands, sites, versions. */
export function usageStats(rows: UsageRow[], days: number): Record<string, unknown> {
  const people = new Set<string>()
  const perDay = new Map<string, Set<string>>()
  const actions = new Map<string, number>()
  const sites = new Map<string, number>()
  const versions = new Map<string, Set<string>>()
  const oses = new Map<string, Set<string>>()
  const ram = new Map<string, Set<string>>()
  const boots: number[] = []
  let active = 0
  const add = (m: Map<string, number>, k: string, n: number): void => {
    m.set(k, (m.get(k) ?? 0) + n)
  }
  const who = (m: Map<string, Set<string>>, k: string, id: string): void => {
    if (!m.has(k)) m.set(k, new Set())
    m.get(k)!.add(id)
  }
  for (const r of rows) {
    people.add(r.id)
    who(perDay, new Date(r.at).toISOString().slice(0, 10), r.id)
    who(versions, r.v, r.id)
    who(oses, r.os.split(' ')[0], r.id)
    who(ram, `${r.ram} GB`, r.id)
    active += r.active
    if (r.boot !== null) boots.push(r.boot)
    for (const [k, n] of Object.entries(JSON.parse(r.actions) as Record<string, number>))
      add(actions, k, n)
    for (const [k, n] of Object.entries(JSON.parse(r.sites) as Record<string, number>))
      add(sites, k, n)
  }
  boots.sort((a, b) => a - b)
  const pct = (p: number): number | null =>
    boots.length ? boots[Math.floor((boots.length - 1) * p)] : null
  const sizes = (m: Map<string, Set<string>>): Record<string, number> =>
    Object.fromEntries(
      [...m].map(([k, s]) => [k, s.size]).sort((a, b) => (b[1] as number) - (a[1] as number))
    )
  return {
    days,
    people: people.size,
    peoplePerDay: Object.fromEntries([...perDay].sort().map(([d, s]) => [d, s.size])),
    activeHours: Math.round(active / 360) / 10,
    bootMs: { p50: pct(0.5), p90: pct(0.9), n: boots.length },
    versions: sizes(versions),
    os: sizes(oses),
    ram: sizes(ram),
    actions: Object.fromEntries(top(actions, 100)),
    sitesHours: Object.fromEntries(top(sites, 100).map(([k, s]) => [k, Math.round(s / 360) / 10]))
  }
}

const sha256 = (s: string): string => new Bun.CryptoHasher('sha256').update(s).digest('hex')

/** Who is asking: the first address Render's proxy saw, else the connection's own. */
function addressOf(
  req: Request,
  srv: { requestIP: (r: Request) => { address: string } | null }
): string {
  const fwd = req.headers.get('x-forwarded-for')
  return fwd?.split(',')[0]?.trim() || srv.requestIP(req)?.address || 'unknown'
}

/** The address this relay was reached at: a proxy's (Render's) forwarded host and scheme when it says them. */
export function publicOrigin(req: Request, url: URL): string {
  const host = req.headers.get('x-forwarded-host')?.split(',')[0].trim() || url.host
  const proto =
    req.headers.get('x-forwarded-proto')?.split(',')[0].trim() || url.protocol.replace(':', '')
  return /^[a-z0-9.-]+(:\d+)?$/i.test(host) && /^https?$/.test(proto)
    ? `${proto}://${host}`
    : url.origin
}

export function startRelay(o: RelayOptions): { stop: () => void; port: number } {
  mkdirSync(o.dataDir, { recursive: true })
  const db = new Database(join(o.dataDir, 'share.db'), { create: true })
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS rooms (id TEXT PRIMARY KEY, token TEXT NOT NULL, made INTEGER, used INTEGER);
    CREATE TABLE IF NOT EXISTS log (room TEXT, n INTEGER, data BLOB, PRIMARY KEY (room, n));
    CREATE TABLE IF NOT EXISTS blobs (room TEXT, id TEXT, data BLOB, PRIMARY KEY (room, id));
    CREATE TABLE IF NOT EXISTS usage (at INTEGER, id TEXT, v TEXT, os TEXT, ram INTEGER, boot INTEGER,
      active INTEGER, actions TEXT, sites TEXT);
    CREATE INDEX IF NOT EXISTS usage_at ON usage (at);
  `)
  const q = {
    room: db.query<{ token: string }, [string]>('SELECT token FROM rooms WHERE id = ?'),
    make: db.query('INSERT INTO rooms (id, token, made, used) VALUES (?, ?, ?, ?)'),
    touch: db.query('UPDATE rooms SET used = ? WHERE id = ?'),
    last: db.query<{ n: number | null }, [string]>('SELECT MAX(n) AS n FROM log WHERE room = ?'),
    count: db.query<{ c: number }, [string]>('SELECT COUNT(*) AS c FROM log WHERE room = ?'),
    append: db.query('INSERT INTO log (room, n, data) VALUES (?, ?, ?)'),
    since: db.query<{ n: number; data: Uint8Array }, [string, number]>(
      'SELECT n, data FROM log WHERE room = ? AND n > ? ORDER BY n'
    ),
    cut: db.query('DELETE FROM log WHERE room = ? AND n <= ?'),
    putBlob: db.query('INSERT OR REPLACE INTO blobs (room, id, data) VALUES (?, ?, ?)'),
    getBlob: db.query<{ data: Uint8Array }, [string, string]>(
      'SELECT data FROM blobs WHERE room = ? AND id = ?'
    ),
    addUsage: db.query(
      'INSERT INTO usage (at, id, v, os, ram, boot, active, actions, sites) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
    ),
    usageSince: db.query<UsageRow, [number]>('SELECT * FROM usage WHERE at >= ?'),
    old: db.query<{ id: string }, [number]>('SELECT id FROM rooms WHERE used < ?'),
    blobBytes: db.query<{ s: number }, [string]>(
      'SELECT COALESCE(SUM(LENGTH(data)), 0) AS s FROM blobs WHERE room = ?'
    ),
    blobsOldest: db.query<{ r: number; l: number }, [string]>(
      'SELECT rowid AS r, LENGTH(data) AS l FROM blobs WHERE room = ? ORDER BY rowid'
    ),
    dropBlob: db.query('DELETE FROM blobs WHERE rowid = ?')
  }
  const limits: Limits = { ...LIMITS, ...o.limits }
  const blobRate = new Buckets(limits.blobsPerMinute, 60_000)
  const roomRate = new Buckets(limits.newRoomsPerHour, 3600_000)
  // Panes sends a batch every half hour; a burst after a long offline stretch is fine, a flood is not
  const usageRate = new Buckets(20, 3600_000)
  /** Keep a room's pictures under its share, the oldest going first. */
  function trimBlobs(room: string): void {
    let over = q.blobBytes.get(room)!.s - limits.roomBlobBytes
    if (over <= 0) return
    for (const b of q.blobsOldest.all(room)) {
      if (over <= 0) break
      q.dropBlob.run(b.r)
      over -= b.l
    }
  }

  /**
   * Whether a token may be in a room; a room not seen before is made for it, unless its address has made too many
   * lately ('busy').
   */
  function admit(room: string, token: string, from: string): 'ok' | 'no' | 'busy' {
    if (!ROOM_RE.test(room) || !TOKEN_RE.test(token)) return 'no'
    const row = q.room.get(room)
    const now = Date.now()
    if (!row) {
      if (!roomRate.take(from, now)) return 'busy'
      q.make.run(room, sha256(token), now, now)
      return 'ok'
    }
    if (row.token !== sha256(token)) return 'no'
    q.touch.run(now, room)
    return 'ok'
  }
  /** Whether a token belongs to a room that exists (never makes one). */
  const member = (room: string, token: string): boolean =>
    ROOM_RE.test(room) && TOKEN_RE.test(token) && q.room.get(room)?.token === sha256(token)

  // one set of TURN credentials, shared by every room until it is TURN_REUSE old (they last TURN_TTL)
  let turnSet: { servers: RTCIceServer[]; at: number } | null = null
  let turnAsk: Promise<RTCIceServer[] | null> | null = null
  async function iceServers(): Promise<RTCIceServer[]> {
    if (o.ownTurn)
      return [...STUN_SERVERS, { urls: o.ownTurn.urls, ...turnLogin(o.ownTurn.secret) }]
    if (!o.turn) return STUN_SERVERS
    if (turnSet && Date.now() - turnSet.at < TURN_REUSE) return turnSet.servers
    turnAsk ??= (async () => {
      try {
        const res = await (o.fetchTurn ?? fetch)(
          `https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(o.turn!.keyId)}/credentials/generate-ice-servers`,
          {
            method: 'POST',
            headers: {
              authorization: `Bearer ${o.turn!.token}`,
              'content-type': 'application/json'
            },
            body: JSON.stringify({ ttl: TURN_TTL })
          }
        )
        if (!res.ok) return null
        const got = ((await res.json()) as { iceServers?: RTCIceServer[] }).iceServers
        if (!Array.isArray(got) || got.length === 0) return null
        // port 53 is blocked by browsers (Cloudflare's note): it would only time out
        const servers = got
          .map((s) => ({ ...s, urls: [s.urls].flat().filter((u) => !/:53(\?|$)/.test(u)) }))
          .filter((s) => s.urls.length > 0)
        turnSet = { servers, at: Date.now() }
        return servers
      } catch {
        return null
      } finally {
        turnAsk = null
      }
    })()
    // Cloudflare unreachable: the last set while it lasts, else STUN (direct paths still work)
    return (await turnAsk) ?? turnSet?.servers ?? STUN_SERVERS
  }

  // who is in each room now
  const rooms = new Map<string, Map<number, ServerWebSocket<Conn>>>()
  let nextId = 1
  const others = (c: Conn): ServerWebSocket<Conn>[] =>
    [...(rooms.get(c.room)?.entries() ?? [])].filter(([id]) => id !== c.id).map(([, ws]) => ws)

  function sweep(): void {
    const before = Date.now() - ROOM_DAYS * 86400_000
    for (const { id } of q.old.all(before)) {
      if (rooms.has(id)) continue
      db.query('DELETE FROM log WHERE room = ?').run(id)
      db.query('DELETE FROM blobs WHERE room = ?').run(id)
      db.query('DELETE FROM rooms WHERE id = ?').run(id)
    }
    blobRate.sweep()
    roomRate.sweep()
    usageRate.sweep()
    db.query('DELETE FROM usage WHERE at < ?').run(Date.now() - USAGE_DAYS * 86400_000)
  }
  const sweeper = setInterval(sweep, 3600_000)

  const server = Bun.serve<Conn, undefined>({
    port: o.port,
    async fetch(req, srv) {
      const url = new URL(req.url)
      const parts = url.pathname.split('/').filter(Boolean)
      if (url.pathname === '/health') return new Response('ok')
      // usage statistics from people who said yes (src/shared/share/usage.ts)
      if (url.pathname === '/usage' && req.method === 'POST') {
        if (!usageRate.take(addressOf(req, srv))) return new Response('too many', { status: 429 })
        const body = await req.text()
        if (body.length > USAGE_MAX_BYTES) return new Response('too big', { status: 413 })
        let b: ReturnType<typeof cleanBatch> = null
        try {
          b = cleanBatch(JSON.parse(body))
        } catch {
          // not JSON: refused below
        }
        if (!b) return new Response('bad batch', { status: 400 })
        q.addUsage.run(
          Date.now(),
          b.id,
          b.v,
          b.os,
          b.ram,
          b.boot ?? null,
          b.active,
          JSON.stringify(b.actions),
          JSON.stringify(b.sites)
        )
        return new Response(null, { status: 204 })
      }
      if (url.pathname === '/usage/stats') {
        if (!o.statsKey || req.headers.get('x-key') !== o.statsKey)
          return new Response('not allowed', { status: 403 })
        const days = Math.min(USAGE_DAYS, Math.max(1, Number(url.searchParams.get('days')) || 7))
        return Response.json(usageStats(q.usageSince.all(Date.now() - days * 86400_000), days))
      }
      // ICE servers for shared browsing (STUN, and TURN when a key is set), to people in the room only
      if (parts[0] === 'ice' && parts.length === 2) {
        const token = req.headers.get('x-token') ?? url.searchParams.get('token') ?? ''
        if (!member(parts[1], token)) return new Response('not allowed', { status: 403 })
        return Response.json(
          { iceServers: await iceServers() },
          { headers: { 'cache-control': 'no-store' } }
        )
      }
      // the WebSocket of a room
      if (parts[0] === 'sync' && parts.length === 2) {
        const room = parts[1]
        const token = url.searchParams.get('token') ?? ''
        const may = admit(room, token, addressOf(req, srv))
        if (may === 'busy') return new Response('too many new rooms', { status: 429 })
        if (may === 'no') return new Response('not allowed', { status: 403 })
        if ((rooms.get(room)?.size ?? 0) >= MAX_PEERS)
          return new Response('room full', { status: 429 })
        const ok = srv.upgrade(req, { data: { room, id: nextId++, tokens: BURST, at: Date.now() } })
        return ok ? undefined : new Response('a WebSocket is expected', { status: 400 })
      }
      // pictures: sealed bytes in, sealed bytes out, by their hash
      if (parts[0] === 'blob' && parts.length >= 2) {
        const room = parts[1]
        const token = req.headers.get('x-token') ?? url.searchParams.get('token') ?? ''
        // a room's members only, and asking never makes a room
        if (!member(room, token)) return new Response('not allowed', { status: 403 })
        if (req.method === 'POST' && parts.length === 2) {
          if (!blobRate.take(room)) return new Response('too many pictures', { status: 429 })
          const body = new Uint8Array(await req.arrayBuffer())
          if (body.length === 0 || body.length > MAX_BLOB)
            return new Response('too big', { status: 413 })
          const id = sha256(Buffer.from(body).toString('base64')).slice(0, 32)
          q.putBlob.run(room, id, body)
          trimBlobs(room)
          return Response.json({ id })
        }
        if (req.method === 'GET' && parts.length === 3) {
          const row = q.getBlob.get(room, parts[2])
          return row
            ? new Response(row.data, {
                headers: {
                  'content-type': 'application/octet-stream',
                  'cache-control': 'private, max-age=31536000, immutable'
                }
              })
            : new Response('not found', { status: 404 })
        }
      }
      // the web board for people without Panes
      if (o.webDir && url.pathname === '/og.png') {
        const file = Bun.file(join(o.webDir, 'og.png'))
        if (await file.exists())
          return new Response(file, { headers: { 'cache-control': 'public, max-age=86400' } })
      }
      if (o.webDir && (parts[0] === 's' || url.pathname === '/' || parts[0] === 'assets')) {
        if (parts[0] === 'assets') {
          const file = Bun.file(join(o.webDir, ...parts))
          if (await file.exists()) return new Response(file)
        } else {
          const file = Bun.file(join(o.webDir, 'index.html'))
          // the link preview's picture needs a full address: this relay's own, as it is reached (behind a proxy,
          // the address the proxy was asked for)
          if (await file.exists())
            return new Response(
              (await file.text()).replaceAll('%ORIGIN%', publicOrigin(req, url)),
              {
                headers: { 'content-type': 'text/html; charset=utf-8' }
              }
            )
        }
      }
      return new Response('not found', { status: 404 })
    },
    websocket: {
      maxPayloadLength: MAX_MESSAGE,
      open(ws) {
        const c = ws.data
        let peers = rooms.get(c.room)
        if (!peers) rooms.set(c.room, (peers = new Map()))
        const welcome: Welcome = { you: c.id, peers: [...peers.keys()] }
        peers.set(c.id, ws)
        ws.send(jsonFrame(T.WELCOME, welcome))
        for (const p of others(c)) p.send(jsonFrame(T.PEER, { join: c.id }))
      },
      message(ws, raw) {
        const c = ws.data
        if (typeof raw === 'string') {
          // the first message after joining: which log entries this client still needs
          const m = /^have:(\d+)$/.exec(raw)
          if (!m) return
          for (const e of q.since.all(c.room, Number(m[1]))) ws.send(frame(T.LOG, [e.n], e.data))
          ws.send(frame(T.SYNCED, []))
          return
        }
        // a rate per person: a burst (a drag) is fine, a flood is cut off
        const now = Date.now()
        c.tokens = Math.min(BURST, c.tokens + ((now - c.at) / 1000) * RATE)
        c.at = now
        if (c.tokens < 1) return ws.close(1008, 'too fast')
        c.tokens--
        const data = new Uint8Array(raw)
        const type = data[0]
        const m = unframe(data, NUMS[type] ?? 0)
        if (!m) return
        if (type === T.UPDATE && m.rest.length > 0) {
          const n = (q.last.get(c.room)?.n ?? 0) + 1
          q.append.run(c.room, n, m.rest)
          ws.send(frame(T.ACK, [n]))
          for (const p of others(c)) p.send(frame(T.LOG, [n], m.rest))
          if (n % 50 === 0 && (q.count.get(c.room)?.c ?? 0) > COMPACT_AFTER)
            ws.send(frame(T.COMPACT, []))
        } else if (type === T.AWARE) {
          // a client sends AWARE with a 0 where the sender goes
          for (const p of others(c)) p.send(frame(T.AWARE, [c.id], m.rest))
        } else if (type === T.SNAPSHOT && m.rest.length > 0) {
          const upTo = m.nums[0]
          const last = q.last.get(c.room)?.n ?? 0
          if (upTo < 1 || upTo > last) return
          db.transaction(() => {
            q.cut.run(c.room, upTo)
            q.append.run(c.room, upTo, m.rest)
          })()
        } else if (type === T.SIGNAL) {
          const to = rooms.get(c.room)?.get(m.nums[0])
          to?.send(frame(T.SIGNAL, [c.id], m.rest))
        }
      },
      close(ws) {
        const c = ws.data
        const peers = rooms.get(c.room)
        peers?.delete(c.id)
        if (peers && peers.size === 0) rooms.delete(c.room)
        for (const p of peers?.values() ?? []) p.send(jsonFrame(T.PEER, { leave: c.id }))
      }
    }
  })

  return {
    port: server.port ?? o.port,
    stop: () => {
      clearInterval(sweeper)
      server.stop(true)
      db.close()
    }
  }
}

if (import.meta.main) {
  const r = startRelay({
    port: Number(process.env.PORT ?? 8787),
    statsKey: process.env.STATS_KEY || undefined,
    dataDir: process.env.DATA_DIR ?? join(import.meta.dir, '.data'),
    webDir: process.env.WEB_DIR ?? join(import.meta.dir, '..', 'web', 'dist'),
    turn:
      process.env.TURN_KEY_ID && process.env.TURN_KEY_API_TOKEN
        ? { keyId: process.env.TURN_KEY_ID, token: process.env.TURN_KEY_API_TOKEN }
        : undefined,
    // TURN_URLS="turn:turn.example.com:3478,turns:turn.example.com:5349" TURN_SECRET=<coturn static-auth-secret>
    ownTurn:
      process.env.TURN_URLS && process.env.TURN_SECRET
        ? {
            urls: process.env.TURN_URLS.split(',')
              .map((u) => u.trim())
              .filter(Boolean),
            secret: process.env.TURN_SECRET
          }
        : undefined
  })
  console.log(`relay: listening on ${r.port}`)
}
