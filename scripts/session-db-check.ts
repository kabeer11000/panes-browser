/**
 * The session database (src/main/sessionDb.ts) checked in Electron's own Node, on a session the size of a heavy
 * user's, and timed against the session-v2.json it replaces. Run: bun scripts/session-db-check.ts [tabs]
 *
 * Bun bundles this file and runs it with Electron as Node (ELECTRON_RUN_AS_NODE=1), so node:sqlite is the one Panes
 * gets. It makes a synthetic session-v2.json (5000 tabs by default, page states of 1 to 64 KB), moves it over, reads
 * it back, saves 20 changed tabs again and again (with the log copied into the database by a worker thread, as in
 * Panes), moves and closes tabs, reopens and checks every tab and history is what was saved; then the ways back: a
 * database that is not one, one whose rows do not read, an empty file. Exits 1 on any mismatch. Leaves nothing
 * behind (temporary folders).
 */
import { spawnSync } from 'child_process'
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from 'fs'
import { tmpdir } from 'os'
import { join, resolve } from 'path'
import { isDeepStrictEqual } from 'util'
import { isMainThread, Worker, workerData } from 'worker_threads'

declare const Bun: { build(o: object): Promise<{ success: boolean; logs: unknown[] }> } | undefined

/** Under Bun: bundle this file, run it in Electron's Node. */
async function launch(): Promise<void> {
  const out = mkdtempSync(join(tmpdir(), 'panes-session-check-build-'))
  const built = await Bun!.build({
    entrypoints: [resolve(__filename)],
    outdir: out,
    target: 'node',
    format: 'cjs'
  })
  if (!built.success) {
    console.error(built.logs)
    process.exit(1)
  }
  const electron = resolve(__dirname, '../node_modules/electron/dist/electron.exe')
  const run = spawnSync(electron, [join(out, 'session-db-check.js'), ...process.argv.slice(2)], {
    stdio: 'inherit',
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }
  })
  rmSync(out, { recursive: true, force: true })
  process.exit(run.status ?? 1)
}

/** In a worker thread: the checkpoint main/sessionCheckpoint.ts does in Panes. */
async function checkpointWorker(): Promise<void> {
  const { checkpointFile } = await import('../src/main/sessionDb')
  checkpointFile((workerData as { file: string }).file)
}

async function check(): Promise<void> {
  const { openSession } = await import('../src/main/sessionDb')
  const { rowOf, withHistory } = await import('../src/shared/sessionRows')
  const { jsonWithArray } = await import('../src/shared/sessionText')
  const { writeDurableSync } = await import('../src/main/durableFile')
  type Row = import('../src/shared/sessionRows').SessionRow

  const warnings: string[] = []
  process.on('warning', (w) => warnings.push(`${w.name}: ${w.message}`))
  let checkpoints = 0
  const inWorker = (file: string): Promise<void> =>
    new Promise((done, fail) => {
      // this same bundle (argv[1]: __filename is the source file's, as Bun bundles it)
      const w = new Worker(process.argv[1], { workerData: { file } })
      w.once('error', fail)
      w.once('exit', (code) => {
        if (code !== 0) return fail(new Error(`checkpoint worker exited (${code})`))
        checkpoints++
        done()
      })
    })

  const N = Number(process.argv[2]) || 5000
  const dir = mkdtempSync(join(tmpdir(), 'panes-session-check-'))
  let failed = 0
  const fail = (what: string): void => {
    failed++
    console.error('FAIL', what)
  }
  const time = <T>(fn: () => T): [T, number] => {
    const t = performance.now()
    const r = fn()
    return [r, performance.now() - t]
  }
  const best = (runs: number, fn: () => void): number => {
    let min = Infinity
    for (let i = 0; i < runs; i++) min = Math.min(min, time(fn)[1])
    return min
  }
  const tick = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

  // ---- a synthetic session ----
  let seed = 12345
  const rand = (): number => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
  const blob = (n: number): string => {
    let s = ''
    for (let i = 0; i < n; i++) s += B64[(rand() * 64) | 0]
    return s
  }
  // page states as Chromium leaves them: most a few KB, some tens, a few near the 64 KB kept at most
  const stateSize = (): number => {
    const r = rand()
    if (r < 0.5) return 1024 + ((rand() * 3072) | 0)
    if (r < 0.9) return 4096 + ((rand() * 12288) | 0)
    return 32768 + ((rand() * 32768) | 0)
  }
  const history = (i: number, state: string): object => {
    const entries: Array<{ url: string; title: string; pageState?: string }> = Array.from(
      { length: 8 },
      (_, e) => ({
        url: `https://site${i % 97}.example.com/section/${e}/article-${i}-${blob(24)}`,
        title: `Article ${i}.${e}: ${blob(40)}`
      })
    )
    entries[5].pageState = state
    return { entries, index: 5 }
  }
  const record = (i: number): Record<string, unknown> => {
    const h = history(i, blob(stateSize())) as { entries: Array<{ url: string; title: string }> }
    return {
      url: h.entries[5].url,
      spaceId: 1 + (i % 4),
      title: h.entries[5].title,
      favicon: `https://site${i % 97}.example.com/favicon.ico`,
      groupId: i % 10 === 0 ? 1 + (i % 3) : null,
      pinned: i < 5,
      history: h,
      shown: 1_700_000_000_000 + i * 1000
    }
  }
  const tabs = Array.from({ length: N }, (_, i) => record(i))
  const rest = {
    active: 7,
    groups: [1, 2, 3].map((id) => ({
      id,
      name: `G${id}`,
      color: 'blue',
      collapsed: false,
      spaceId: id
    })),
    spaces: [1, 2, 3, 4].map((spaceId) => ({ spaceId, active: spaceId, layout: null })),
    canvas: false
  }
  const jsonFile = join(dir, 'session-v2.json')
  const texts = tabs.map((t) => JSON.stringify(t))
  writeFileSync(jsonFile, jsonWithArray('tabs', texts, rest).join(''))
  const mb = (n: number): string => `${(n / 1048576).toFixed(1)} MB`
  const jsonSize = statSync(jsonFile).size
  console.log(`session-v2.json: ${N} tabs, ${mb(jsonSize)}`)

  // ---- the old way: read and parse it all at startup; write it all each save ----
  const oldRead = best(3, () => JSON.parse(readFileSync(jsonFile, 'utf8')))
  const oldWrite = best(3, () =>
    writeDurableSync(join(dir, 'old-write.json'), jsonWithArray('tabs', texts, rest))
  )
  for (const f of ['old-write.json', 'old-write.json.bak']) rmSync(join(dir, f), { force: true })

  // ---- moving over ----
  const [migrated, migrateMs] = time(() => openSession(dir, inWorker))
  if (migrated.source !== 'file') fail(`migration source ${migrated.source}`)
  if (migrated.value.tabs.length !== N) fail('migration lost tabs')
  migrated.close()
  if (!existsSync(jsonFile)) fail('the JSON must stay until a later start reads the database')

  // ---- startup: records and window fields, no history ----
  openSession(dir).close() // the start after the move: renames the JSON
  if (existsSync(jsonFile) || !existsSync(jsonFile + '.migrated'))
    fail('JSON not renamed to .migrated')
  const reads: number[] = []
  for (let i = 0; i < 5; i++) {
    const [opened, t] = time(() => openSession(dir, inWorker))
    reads.push(t)
    opened.close()
  }
  const newRead = Math.min(...reads)
  const s = openSession(dir, inWorker)

  // every tab and its history as they were in the JSON (the history now last among its fields)
  const whole = (t: object, history: string | null): unknown =>
    JSON.parse(withHistory(JSON.stringify(t), history))
  const [, verifyMs] = time(() => {
    let bad = 0
    s.value.tabs.forEach((t, i) => {
      if (!isDeepStrictEqual(whole(t, s.history(s.keys[i])), tabs[i])) bad++
    })
    if (bad > 0) fail(`${bad} tabs differ from the JSON after the move`)
  })
  const { tabs: _read, ...meta } = s.value
  if (_read.length !== N || JSON.stringify(meta) !== JSON.stringify(rest))
    fail('window fields differ')
  const oneHistory = best(50, () => JSON.parse(s.history(s.keys[(rand() * N) | 0]) ?? 'null'))

  // ---- saves, as writeSession hands them: kept text for the unloaded tabs ----
  const model = tabs.map((t) => ({ ...t })) // what the database should hold, by place
  const rowFor = (key: number, r: Record<string, unknown>, unread: boolean): Row => {
    const row = rowOf(r)
    return { key, space: row.space, text: row.text, history: unread ? undefined : row.history }
  }
  // the first save after a start makes every unloaded tab's text afresh, so each is compared by content once
  let rows = s.keys.map((key, i) => rowFor(key, model[i], true))
  const change = (round: number): void => {
    for (let k = 0; k < 20; k++) {
      const i = (k * 251 + round * 7) % rows.length
      // loaded, used and scrolled: a new title and history, a page state of 8 KB
      model[i] = { ...model[i], title: `changed ${round}.${k}`, history: history(i, blob(8192)) }
      rows[i] = rowFor(rows[i].key, model[i], false)
    }
  }
  change(1)
  const firstSave = time(() => s.save(rows, rest))[1]
  const saves: number[] = []
  for (let round = 2; round < 60; round++) {
    change(round)
    saves.push(time(() => s.save(rows, rest))[1])
    await tick(5) // the checkpoint worker runs meanwhile, as between saves in Panes
  }
  const unchanged = time(() => s.save(rows, rest))[1]
  const moveOne = time(() => {
    rows = [rows[rows.length - 1], ...rows.slice(0, -1)]
    model.unshift(model.pop()!)
    s.save(rows, { ...rest, active: 8 })
  })[1]
  const closeSome = time(() => {
    const keep = rows.map((_, i) => i % 250 !== 3)
    rows = rows.filter((_, i) => keep[i])
    const kept = model.filter((_, i) => keep[i])
    model.length = 0
    model.push(...kept)
    s.save(rows, { ...rest, active: 8 })
  })[1]
  const restoredKeys = s.keys
  await tick(300) // a checkpoint still running
  const checkpointMs = time(() => s.flush())[1]
  const closeMs = time(() => s.close())[1]
  const wal = join(dir, 'session.db-wal')
  if (existsSync(wal) && statSync(wal).size > 0) fail('the log is left after a clean close')

  // ---- read back what was saved ----
  const again = openSession(dir)
  if (again.value.tabs.length !== rows.length)
    fail(`${again.value.tabs.length} tabs read back, ${rows.length} saved`)
  if (again.value.active !== 8) fail('window fields not saved')
  let bad = 0
  again.value.tabs.forEach((t, i) => {
    if (again.keys[i] !== rows[i].key) return void bad++
    if (!isDeepStrictEqual(whole(t, again.history(again.keys[i])), model[i])) bad++
  })
  if (bad > 0) fail(`${bad} tabs differ after reopening`)
  const kept = new Set(rows.map((r) => r.key))
  if (restoredKeys.some((key) => !kept.has(key) && again.history(key) !== null))
    fail('a closed tab kept its history')
  again.close()
  const dbSize = statSync(join(dir, 'session.db')).size
  // a start that does not restore (Settings, startup): the first save drops every saved tab
  const unrestored = openSession(dir)
  const dropAll = time(() => unrestored.save([], { ...rest, active: 0 }))[1]
  unrestored.close()
  const empty = openSession(dir)
  if (empty.value.tabs.length !== 0) fail('tabs left after dropping them all')
  empty.close()

  // ---- the ways back ----
  const fresh = (): string => {
    const d = mkdtempSync(join(tmpdir(), 'panes-session-check-'))
    writeFileSync(
      join(d, 'session-v2.json.migrated'),
      JSON.stringify({ tabs: tabs.slice(0, 3), ...rest })
    )
    return d
  }
  const asides = (d: string): number => readdirSync(d).filter((f) => f.includes('.corrupt-')).length
  {
    const d = fresh()
    writeFileSync(join(d, 'session.db'), Buffer.alloc(8192, 7))
    const b = openSession(d)
    if (b.source !== 'backup' || b.value.tabs.length !== 3 || asides(d) !== 1)
      fail(`not a database: ${b.source}, ${b.value.tabs.length} tabs, ${asides(d)} set aside`)
    b.close()
    rmSync(d, { recursive: true, force: true })
  }
  {
    const d = fresh()
    openSession(d).close() // from the .migrated copy: 3 tabs
    const { DatabaseSync } = process.getBuiltinModule('node:sqlite')
    const db = new DatabaseSync(join(d, 'session.db'))
    db.exec(`UPDATE tabs SET record = '{"url":' WHERE key = 2`)
    db.close()
    const b = openSession(d) // read halfway, then set aside: the file must be free to move
    if (b.source !== 'backup' || b.value.tabs.length !== 3 || asides(d) !== 1)
      fail(
        `rows that do not read: ${b.source}, ${b.value.tabs.length} tabs, ${asides(d)} set aside`
      )
    b.close()
    rmSync(d, { recursive: true, force: true })
  }
  {
    const d = fresh()
    writeFileSync(join(d, 'session.db'), '')
    const b = openSession(d)
    if (b.source !== 'backup' || b.value.tabs.length !== 3)
      fail(`empty file: ${b.source}, ${b.value.tabs.length} tabs`)
    b.close()
    rmSync(d, { recursive: true, force: true })
  }
  const sqliteWarnings = warnings.filter((w) => /sqlite/i.test(w))
  if (sqliteWarnings.length > 0) fail(`SQLite warned: ${sqliteWarnings.join('; ')}`)
  if (checkpoints === 0) fail('no checkpoint ran in a worker')

  const sorted = saves.slice().sort((a, b) => a - b)
  const pct = (p: number): number =>
    sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))]
  const f = (n: number): string => `${n.toFixed(1)} ms`
  console.log(`
Node ${process.versions.node}, SQLite ${process.versions.sqlite}, ${N} tabs
  startup read      old: session-v2.json read + parse       ${f(oldRead)}
                    new: records + window fields (best of 5) ${f(newRead)} (runs ${reads.map((x) => x.toFixed(0)).join(', ')})
  a tab's history, read and parsed when it loads             ${oneHistory.toFixed(2)} ms
  move over (import session-v2.json, once)                   ${f(migrateMs)}
  verify every tab and history                               ${f(verifyMs)}
  save              old: whole file, written durably        ${f(oldWrite)}
                    new: 20 tabs changed, first after start  ${f(firstSave)}
                    new: 20 tabs changed, ${saves.length} saves         median ${f(pct(0.5))}, p90 ${f(pct(0.9))}, max ${f(sorted[sorted.length - 1])}
                    new: nothing changed                     ${f(unchanged)}
                    new: a tab moved (the order row)         ${f(moveOne)}
                    new: ${N - rows.length} tabs closed                     ${f(closeSome)}
                    new: every tab dropped (no restore)      ${f(dropAll)}
  checkpoints in a worker: ${checkpoints}; on quit: checkpoint ${f(checkpointMs)}, close ${f(closeMs)}
  session.db ${mb(dbSize)} (session-v2.json ${mb(jsonSize)})
  warnings: ${warnings.length === 0 ? 'none' : warnings.join('; ')}
${failed === 0 ? 'all checks passed' : `${failed} FAILED`}`)
  rmSync(dir, { recursive: true, force: true })
  process.exit(failed === 0 ? 0 : 1)
}

if (typeof Bun !== 'undefined') void launch()
else if (!isMainThread) void checkpointWorker()
else void check()
