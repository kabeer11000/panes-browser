import { afterAll, describe, expect, mock, test } from 'bun:test'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

const root = mkdtempSync(join(tmpdir(), 'panes-boards-'))
mock.module('electron', () => ({ app: { getPath: () => root } }))
const { BoardFiles } = await import('./boardFiles')

interface Board {
  v: 1
  cards: Array<{ id: number }>
  name?: string
}
const isBoard = (raw: unknown): Board | null =>
  raw !== null &&
  typeof raw === 'object' &&
  (raw as Board).v === 1 &&
  Array.isArray((raw as Board).cards)
    ? (raw as Board)
    : null
const board = (n: number, name?: string): Board => ({
  v: 1,
  cards: Array.from({ length: n }, (_, id) => ({ id })),
  ...(name ? { name } : {})
})

let dirs = 0
const freshDir = (): string => join(root, `boards-${++dirs}`)
const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
const read = (file: string): unknown => {
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return null
  }
}
/** Until `file` holds `value` (a debounced, fsynced write has landed), up to 5 s. */
const landed = async (file: string, value: unknown): Promise<void> => {
  const want = JSON.stringify(value)
  for (const end = Date.now() + 5000; JSON.stringify(read(file)) !== want && Date.now() < end;)
    await wait(25)
}

afterAll(() => rmSync(root, { recursive: true, force: true }))

describe('BoardFiles', () => {
  test('a board is written to a file of its own, and only it', async () => {
    const dir = freshDir()
    const files = new BoardFiles<Board>(dir, isBoard)
    files.set('1', board(3))
    files.set('2', board(1))
    await landed(join(dir, '2.json'), board(1))
    expect(read(join(dir, '1.json'))).toEqual(board(3))
    const before = readFileSync(join(dir, '2.json'), 'utf8')
    files.set('1', board(4, 'changed'))
    await landed(join(dir, '1.json'), board(4, 'changed'))
    expect(readFileSync(join(dir, '2.json'), 'utf8')).toBe(before)
  })

  test('a burst of changes lands as the last', async () => {
    const dir = freshDir()
    const files = new BoardFiles<Board>(dir, isBoard)
    for (let i = 1; i <= 6; i++) files.set('7', board(i))
    await landed(join(dir, '7.json'), board(6))
    expect(read(join(dir, '7.json'))).toEqual(board(6))
  })

  test('read back on the next start', async () => {
    const dir = freshDir()
    const a = new BoardFiles<Board>(dir, isBoard)
    a.set('3', board(2, 'kept'))
    await landed(join(dir, '3.json'), board(2, 'kept'))
    const b = new BoardFiles<Board>(dir, isBoard)
    expect(b.get('3')).toEqual(board(2, 'kept'))
    expect(b.get('4')).toBeUndefined()
  })

  test('an unreadable file falls back to its older copy', async () => {
    const dir = freshDir()
    const a = new BoardFiles<Board>(dir, isBoard)
    a.set('5', board(1, 'old'))
    await landed(join(dir, '5.json'), board(1, 'old'))
    a.set('5', board(2, 'new'))
    await landed(join(dir, '5.json'), board(2, 'new'))
    writeFileSync(join(dir, '5.json'), '{"v":1,"cards":[{"id"') // cut off mid-write
    const b = new BoardFiles<Board>(dir, isBoard)
    expect(b.get('5')).toEqual(board(1, 'old'))
  })

  test('quitting writes what is still waiting, synchronously', () => {
    const dir = freshDir()
    const files = new BoardFiles<Board>(dir, isBoard)
    files.set('8', board(5, 'unsaved'))
    expect(existsSync(join(dir, '8.json'))).toBe(false)
    files.flush() // what flushAllStores calls on quit (registered with flushOnQuit)
    expect(read(join(dir, '8.json'))).toEqual(board(5, 'unsaved'))
  })

  test('a write still running when Panes quits does not land over what the quit wrote', async () => {
    const dir = freshDir()
    const files = new BoardFiles<Board>(dir, isBoard)
    files.set('9', board(2000, 'big'))
    await wait(520) // the debounced write has started
    files.set('9', board(1, 'last'))
    files.flush()
    expect(read(join(dir, '9.json'))).toEqual(board(1, 'last'))
    await wait(400)
    expect(read(join(dir, '9.json'))).toEqual(board(1, 'last'))
  })

  test('ids that are not integers stay in memory and name no file', async () => {
    const dir = freshDir()
    const files = new BoardFiles<Board>(dir, isBoard)
    files.set('../x', board(1))
    files.set('1.5', board(1))
    expect(files.get('../x')).toEqual(board(1))
    files.flush()
    await wait(600)
    expect(readdirSync(dir).filter((f) => f.endsWith('.json'))).toEqual([])
  })

  test('the old single file is moved out a board per file once, and left where it was', () => {
    const dir = freshDir()
    const legacy = join(root, `legacy-${dirs}.json`)
    const old = { spaces: { '1': board(2, 'one'), '2': board(3, 'two'), '3': { v: 2 } } }
    writeFileSync(legacy, JSON.stringify(old))
    const a = new BoardFiles<Board>(dir, isBoard, legacy)
    expect(a.get('1')).toEqual(board(2, 'one'))
    expect(a.get('2')).toEqual(board(3, 'two'))
    expect(a.get('3')).toBeUndefined() // not a board: as before, it loads as none
    expect(read(join(dir, '1.json'))).toEqual(board(2, 'one'))
    expect(read(join(dir, '2.json'))).toEqual(board(3, 'two'))
    expect(read(legacy)).toEqual(old)
    // once moved, the old file is not read again: a board changed since is not set back
    a.set('1', board(9, 'since'))
    a.flush()
    const b = new BoardFiles<Board>(dir, isBoard, legacy)
    expect(b.get('1')).toEqual(board(9, 'since'))
  })

  test('a board already in a file of its own wins over the old file', () => {
    const dir = freshDir()
    const first = new BoardFiles<Board>(dir, isBoard)
    first.set('4', board(1, 'own'))
    first.flush()
    const legacy = join(root, `legacy-${dirs}.json`)
    writeFileSync(legacy, JSON.stringify({ spaces: { '4': board(7, 'old') } }))
    const b = new BoardFiles<Board>(dir, isBoard, legacy)
    expect(b.get('4')).toEqual(board(1, 'own'))
  })

  test('keepCopy copies the files as they are on disk', () => {
    const dir = freshDir()
    const files = new BoardFiles<Board>(dir, isBoard)
    files.set('6', board(2, 'copied'))
    files.flush()
    files.keepCopy('before-restore-1')
    expect(read(join(dir, 'before-restore-1', '6.json'))).toEqual(board(2, 'copied'))
    // and the copy is not read as a board on the next start
    expect(new BoardFiles<Board>(dir, isBoard).get('6')).toEqual(board(2, 'copied'))
  })
})
