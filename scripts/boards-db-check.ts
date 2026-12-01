/**
 * The boards database (src/main/ai/boardDb.ts) checked in Electron's own Node, on a 5000-card board. Run:
 * bun scripts/boards-db-check.ts [cards]
 *
 * Bun bundles this file and runs it with Electron as Node (ELECTRON_RUN_AS_NODE=1: no window, no app), so
 * node:sqlite is the one Panes gets. It writes synthetic board files (and an old ai-canvas.json), imports them,
 * reads them back, saves 20 rounds of 20 changed cards (timed, against writing the board whole as one row), adds and
 * removes elements, reopens and checks every board is what was saved; then the moving over (the folder renamed on
 * the next start), keepCopy, a board file newer than the database taken in, a row missing (that board from its
 * file) and a database that is not one (set aside, imported again). Exits 1 on any mismatch. Leaves nothing behind.
 */
import { spawnSync } from 'child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'fs'
import { tmpdir } from 'os'
import { join, resolve } from 'path'
import { isDeepStrictEqual } from 'util'

declare const Bun: { build(o: object): Promise<{ success: boolean; logs: unknown[] }> } | undefined

/** Under Bun: bundle this file, run it in Electron's Node. */
async function launch(): Promise<void> {
  const out = mkdtempSync(join(tmpdir(), 'panes-boards-check-build-'))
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
  const run = spawnSync(electron, [join(out, 'boards-db-check.js'), ...process.argv.slice(2)], {
    stdio: 'inherit',
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }
  })
  rmSync(out, { recursive: true, force: true })
  process.exit(run.status ?? 1)
}

type Board = Record<string, unknown> & { cards: Array<Record<string, unknown>> }

async function check(): Promise<void> {
  const { openBoardDb } = await import('../src/main/ai/boardDb')
  const { loadSqlite } = await import('../src/main/sessionDb')

  const warnings: string[] = []
  process.on('warning', (w) => warnings.push(`${w.name}: ${w.message}`))

  const N = Number(process.argv[2]) || 5000
  const dir = mkdtempSync(join(tmpdir(), 'panes-boards-check-'))
  let failed = 0
  const fail = (what: string): void => {
    failed++
    console.error('FAIL', what)
  }
  const ok = (cond: boolean, what: string): void => {
    if (!cond) fail(what)
  }
  const time = <T>(fn: () => T): [T, number] => {
    const t = performance.now()
    const r = fn()
    return [r, performance.now() - t]
  }
  const ms = (n: number): string => `${n.toFixed(2)} ms`
  const json = (v: unknown): unknown => JSON.parse(JSON.stringify(v))
  const accept = (raw: unknown): Board | null => {
    const s = raw as Partial<Board> | null
    return s &&
      s.v === 1 &&
      Array.isArray(s.cards) &&
      Array.isArray(s.frames) &&
      Array.isArray(s.notes)
      ? (s as Board)
      : null
  }

  // ---- synthetic boards ----
  let seed = 4242
  const rand = (): number => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  const int = (n: number): number => (rand() * n) | 0
  const makeBoard = (cards: number): Board => {
    const frames = Array.from({ length: Math.max(1, cards / 100) }, (_, i) => ({
      id: `f${i}`,
      x: i * 900,
      y: 0,
      w: 880,
      h: 2000,
      name: `Topic ${i}`,
      kind: 'topic',
      pinned: rand() < 0.3,
      ...(rand() < 0.2 ? { color: int(7) } : {})
    }))
    const items: Record<string, unknown> = {}
    const list = Array.from({ length: cards }, (_, i) => {
      const id = i < cards * 0.9 ? i + 1 : -(i + 1)
      if (id < 0)
        items[String(id)] = {
          kind: 'link',
          url: `https://site${i}.example/page`,
          title: `Link ${i}`
        }
      return {
        id,
        url: id > 0 ? `https://site${int(400)}.example/path/${i}?q=${int(1e6)}` : '',
        x: int(40000),
        y: int(40000),
        frame: rand() < 0.8 ? `f${int(frames.length)}` : null,
        manual: rand() < 0.2,
        private: false,
        ...(rand() < 0.1 ? { w: 300 + int(400), h: 200 + int(300) } : {})
      }
    })
    return {
      v: 1,
      lay: 2,
      boot: 'abc123',
      seq: cards * 2,
      frames,
      cards: list,
      notes: Array.from({ length: cards / 25 }, (_, i) => ({
        id: `n${i}`,
        x: int(9000),
        y: int(9000),
        w: 240,
        h: 240,
        text: `Note ${i} `.repeat(1 + int(20)),
        color: int(6),
        frame: null
      })),
      items,
      connectors: Array.from({ length: cards / 50 }, (_, i) => ({
        id: `c${i}`,
        from: { card: 1 + int(cards / 2) },
        to: { card: 1 + int(cards / 2) }
      })),
      marks: Array.from({ length: cards / 20 }, (_, i) => ({
        id: `m${i}`,
        kind: 'pen',
        pts: Array.from({ length: 40 }, () => int(5000)),
        color: '#333'
      })),
      views: { 'https://site1.example/': 'reader' },
      previews: {},
      view: { x: 0, y: 0, k: 0.5 },
      usedAt: Date.now()
    }
  }

  const boardsDir = join(dir, 'boards')
  mkdirSync(boardsDir)
  const big = makeBoard(N)
  const small = makeBoard(40)
  writeFileSync(join(boardsDir, '1.json'), JSON.stringify(big))
  writeFileSync(join(boardsDir, '2.json'), JSON.stringify(small))
  // the single file of earlier versions, never moved out (no `migrated` mark): space 1 has a file (that wins)
  const oldOnly = makeBoard(10)
  writeFileSync(
    join(dir, 'ai-canvas.json'),
    JSON.stringify({ spaces: { '1': makeBoard(3), '3': oldOnly } })
  )
  const textBefore = readFileSync(join(boardsDir, '1.json'), 'utf8')

  // ---- import ----
  const [db1, tImport] = time(() => openBoardDb<Board>(dir, accept))
  console.log(`import of ${N}-card board + 2 others: ${ms(tImport)}`)
  const [got1, tLoad1] = time(() => db1.get('1'))
  ok(isDeepStrictEqual(got1, json(big)), 'imported big board equals its file')
  ok(isDeepStrictEqual(db1.get('2'), json(small)), 'imported small board')
  ok(isDeepStrictEqual(db1.get('3'), json(oldOnly)), 'board only in ai-canvas.json imported')
  ok(db1.get('4') === undefined, 'no board for a space without one')
  ok(
    readFileSync(join(boardsDir, '1.json'), 'utf8') === textBefore,
    'board files untouched by import'
  )
  ok(existsSync(join(boardsDir, 'migrated')), 'boards folder marked after import')
  console.log(`load of the ${N}-card board (first get): ${ms(tLoad1)}`)

  // ---- saves: 20 rounds of 20 changed cards ----
  let current = got1 as Board
  const saveTimes: number[] = []
  for (let round = 0; round < 20; round++) {
    const cards = current.cards.slice()
    for (let k = 0; k < 20; k++) {
      const i = int(cards.length)
      cards[i] = { ...cards[i], x: int(40000), y: int(40000) }
    }
    current = { ...current, cards, usedAt: Date.now() + round }
    db1.set('1', current)
    saveTimes.push(time(() => db1.save())[1])
  }
  saveTimes.sort((a, b) => a - b)
  // where a save's time goes: the rows that changed worked out, then written
  {
    const { BoardWriter } = await import('../src/shared/boardRows')
    const { SqliteBoards } = await import('../src/main/ai/boardDb')
    const S = loadSqlite()
    const scratch = new S.DatabaseSync(join(dir, 'scratch.db'))
    scratch.exec(
      'PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; CREATE TABLE board_rows (space TEXT NOT NULL, key TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY (space, key)); CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);'
    )
    const backend = new SqliteBoards(scratch)
    const w = new BoardWriter()
    const first = w.plan('x', current)
    backend.write([first])
    w.commit(first)
    const tPlan: number[] = []
    const tWrite: number[] = []
    let b = current
    for (let round = 0; round < 20; round++) {
      const cards = b.cards.slice()
      for (let k = 0; k < 20; k++) {
        const i = int(cards.length)
        cards[i] = { ...cards[i], x: int(40000) }
      }
      b = { ...b, cards, usedAt: round }
      const [plan, tp] = time(() => w.plan('x', b))
      tPlan.push(tp)
      tWrite.push(time(() => backend.write([plan]))[1])
      w.commit(plan)
    }
    scratch.close()
    for (const s of ['', '-wal', '-shm']) rmSync(join(dir, 'scratch.db' + s), { force: true })
    tPlan.sort((a, b) => a - b)
    tWrite.sort((a, b) => a - b)
    console.log(
      `  of which: changed rows worked out ${ms(tPlan[10])} (max ${ms(tPlan[19])}), written ${ms(tWrite[10])} (max ${ms(tWrite[19])})`
    )
  }
  console.log(
    `save of 20 changed cards (diff + one transaction): median ${ms(saveTimes[10])}, max ${ms(saveTimes[19])}`
  )

  // one card added, one removed, marks reordered, a list dropped
  {
    const cards = current.cards.filter((c) => c.id !== 5)
    cards.push({
      id: 999999,
      url: 'https://new.example/',
      x: 1,
      y: 2,
      frame: null,
      manual: true,
      private: false
    })
    const marks = (current.marks as unknown[]).slice().reverse()
    const next: Board = { ...current, cards, marks, usedAt: Date.now() + 100 }
    delete next.connectors
    current = next
    db1.set('1', current)
    const [, t] = time(() => db1.save())
    console.log(`save with an add, a remove, marks reordered, connectors dropped: ${ms(t)}`)
  }
  // a burst set without a save: written by flush
  const small2 = { ...small, seq: 99, usedAt: Date.now() }
  db1.set('2', small2)
  const [, tFlush] = time(() => db1.flush())
  console.log(`flush (write + WAL checkpoint TRUNCATE): ${ms(tFlush)}`)
  db1.close()
  ok(
    !existsSync(join(dir, 'boards.db-wal')) ||
      readFileSync(join(dir, 'boards.db-wal')).length === 0,
    'WAL empty after close'
  )

  // the whole board as one row, for comparison
  {
    const S = loadSqlite()
    const blob = new S.DatabaseSync(join(dir, 'blob.db'))
    blob.exec(
      'PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; CREATE TABLE b (space TEXT PRIMARY KEY, body TEXT)'
    )
    const put = blob.prepare('INSERT OR REPLACE INTO b VALUES (?, ?)')
    const ts: number[] = []
    for (let i = 0; i < 20; i++) ts.push(time(() => put.run('1', JSON.stringify(current)))[1])
    ts.sort((a, b) => a - b)
    console.log(
      `(comparison) whole board as one row: median ${ms(ts[10])}, max ${ms(ts[19])}; ${(JSON.stringify(current).length / 1024).toFixed(0)} KB a save`
    )
    blob.close()
    rmSync(join(dir, 'blob.db'), { force: true })
    rmSync(join(dir, 'blob.db-wal'), { force: true })
    rmSync(join(dir, 'blob.db-shm'), { force: true })
  }

  // ---- reopen: equal, and the files moved aside ----
  const [db2, tOpen2] = time(() => openBoardDb<Board>(dir, accept))
  console.log(`reopen (verifies every board, renames the folder): ${ms(tOpen2)}`)
  const [got2, tLoad2] = time(() => db2.get('1'))
  console.log(`load of the ${N}-card board after reopen: ${ms(tLoad2)}`)
  ok(isDeepStrictEqual(got2, json(current)), 'big board after reopen equals the last saved')
  ok(isDeepStrictEqual(db2.get('2'), json(small2)), 'flushed board after reopen')
  ok(isDeepStrictEqual(db2.get('3'), json(oldOnly)), 'legacy board after reopen')
  ok(existsSync(join(dir, 'boards.migrated', '1.json')), 'folder renamed boards.migrated')
  ok(
    readFileSync(join(dir, 'boards.migrated', '1.json'), 'utf8') === textBefore,
    'moved files untouched'
  )
  ok(
    isDeepStrictEqual(readdirSync(boardsDir), ['migrated']),
    'boards folder holds only its mark again'
  )

  // keepCopy
  db2.keepCopy('before-restore-1')
  const copied = JSON.parse(readFileSync(join(boardsDir, 'before-restore-1', '1.json'), 'utf8'))
  ok(isDeepStrictEqual(copied, json(current)), 'keepCopy exports the board as saved')
  db2.close()

  // ---- a board file newer than the database (an older Panes ran): taken in ----
  const fromOld = makeBoard(30)
  writeFileSync(join(boardsDir, '2.json'), JSON.stringify(fromOld))
  const db3 = openBoardDb<Board>(dir, accept)
  ok(isDeepStrictEqual(db3.get('2'), json(fromOld)), 'newer board file taken in')
  ok(isDeepStrictEqual(db3.get('1'), json(current)), 'other boards unchanged by taking in')
  const replaced = readdirSync(dir).filter((n) => n.startsWith('boards.migrated-'))
  ok(replaced.length === 1, 'folder with the taken-in file moved aside again')
  const kept = replaced.length
    ? readdirSync(join(dir, replaced[0])).filter((n) => n.startsWith('replaced-'))
    : []
  ok(
    kept.length === 1 &&
      isDeepStrictEqual(
        JSON.parse(readFileSync(join(dir, replaced[0], kept[0], '2.json'), 'utf8')),
        json(small2)
      ),
    'board replaced by the file kept as a copy'
  )
  db3.close()

  // ---- a row missing: that board from its file ----
  {
    const S = loadSqlite()
    const raw = new S.DatabaseSync(join(dir, 'boards.db'))
    raw.prepare("DELETE FROM board_rows WHERE space = '1' AND key = 'cards:10'").run()
    raw.close()
    const db4 = openBoardDb<Board>(dir, accept)
    ok(isDeepStrictEqual(db4.get('1'), json(big)), 'board with a missing row read from its file')
    // the next save rewrites its rows whole
    db4.set('1', current)
    db4.flush()
    db4.close()
    const db5 = openBoardDb<Board>(dir, accept)
    ok(isDeepStrictEqual(db5.get('1'), json(current)), 'board rewritten whole after a bad row')
    db5.close()
  }

  // ---- a database that is not one: set aside, imported again from the moved files ----
  writeFileSync(join(dir, 'boards.db'), 'this is not a database'.repeat(400))
  rmSync(join(dir, 'boards.db-wal'), { force: true })
  rmSync(join(dir, 'boards.db-shm'), { force: true })
  const db6 = openBoardDb<Board>(dir, accept)
  ok(
    readdirSync(dir).some((n) => /^boards\.corrupt-\d+\.db$/.test(n)),
    'unreadable database set aside'
  )
  ok(isDeepStrictEqual(db6.get('1'), json(big)), 'board imported again from boards.migrated')
  ok(isDeepStrictEqual(db6.get('3'), json(oldOnly)), 'legacy board imported again')
  db6.close()

  const sqliteWarnings = warnings.filter((w) => /sqlite/i.test(w))
  ok(sqliteWarnings.length === 0, `no SQLite warning shown (${sqliteWarnings.join('; ')})`)

  rmSync(dir, { recursive: true, force: true })
  if (failed) {
    console.error(`${failed} check(s) failed`)
    process.exit(1)
  }
  console.log('all checks passed')
}

if (typeof Bun !== 'undefined') void launch()
else
  check().catch((err) => {
    console.error(err)
    process.exit(1)
  })
