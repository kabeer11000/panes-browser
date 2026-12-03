import { describe, expect, test } from 'bun:test'
import * as Y from 'yjs'
import {
  applyChatOps,
  canChange,
  CHAT_EDIT_MS,
  CHAT_KEEP,
  chatOf,
  chatOwner,
  chatToTell,
  cleanOp,
  clearIn,
  DELETED_TEXT,
  deleteIn,
  editIn,
  opAllowed,
  sayIn,
  unreadAfter,
  watchChat,
  type ChatMessage
} from './chat'

const OWNER = 'owner-id-1'
const ANA = 'ana-id-001'
const BO = 'bo-id-0001'
const ana = { name: 'Ana', color: '#22c55e', id: ANA }
const bo = { name: 'Bo', color: '#3b82f6', id: BO }

/** A room whose owner is OWNER. */
function room(): Y.Doc {
  const doc = new Y.Doc()
  doc.getMap('meta').set('owner', OWNER)
  return doc
}

/** Everything one document has, into another (as the relay would bring it). */
const sync = (from: Y.Doc, to: Y.Doc): void => Y.applyUpdate(to, Y.encodeStateAsUpdate(from))
const texts = (doc: Y.Doc): string[] => chatOf(doc).map((m) => m.text)

describe('editing one’s own message', () => {
  test('the writer changes the words; it is marked edited, the same for everyone', () => {
    const a = room()
    const m = sayIn(a, ana, 'helo', undefined, 1000)!
    expect(editIn(a, ANA, m.id, ' hello ', undefined, 2000)).toBe(true)
    const b = new Y.Doc()
    sync(a, b)
    for (const d of [a, b]) expect(chatOf(d)[0]).toMatchObject({ text: 'hello', edited: 2000 })
  })

  test('a second edit replaces the first; the same words again are not written', () => {
    const a = room()
    const m = sayIn(a, ana, 'one', undefined, 1000)!
    editIn(a, ANA, m.id, 'two', undefined, 2000)
    editIn(a, ANA, m.id, 'three', undefined, 3000)
    expect(chatOf(a)[0]).toMatchObject({ text: 'three', edited: 3000 })
    expect(editIn(a, ANA, m.id, 'three', undefined, 4000)).toBe(false)
    expect(a.getMap('chatOps').size).toBe(1)
  })

  test('not after the edit window, not empty, not a file, not someone else’s', () => {
    const a = room()
    const m = sayIn(a, ana, 'hi', undefined, 1000)!
    expect(editIn(a, ANA, m.id, 'late', undefined, 1000 + CHAT_EDIT_MS + 1)).toBe(false)
    expect(editIn(a, ANA, m.id, '   ', undefined, 2000)).toBe(false)
    expect(editIn(a, BO, m.id, 'not mine', undefined, 2000)).toBe(false)
    expect(editIn(a, OWNER, m.id, 'owner cannot put words in mouths', undefined, 2000)).toBe(false)
    const f = sayIn(a, ana, 'Shared a.pdf', undefined, 1000, {
      id: 'abcdef12',
      name: 'a.pdf',
      size: 3
    })!
    expect(editIn(a, ANA, f.id, 'other words', undefined, 2000)).toBe(false)
    expect(texts(a)).toEqual(['hi', 'Shared a.pdf'])
  })

  test('a message from before lasting ids is no one’s to edit', () => {
    const a = room()
    a.getArray('chat').push([{ id: 'oldmsg01', text: 'old', at: 1, name: 'Ana', color: '#22c55e' }])
    expect(editIn(a, ANA, 'oldmsg01', 'new', undefined, 2)).toBe(false)
    expect(deleteIn(a, ANA, 'oldmsg01', undefined, 2)).toBe(false)
    expect(deleteIn(a, OWNER, 'oldmsg01', undefined, 2)).toBe(true)
    expect(chatOf(a)[0]?.deleted).toBe(true)
  })
})

describe('taking a message back', () => {
  test('the writer takes back their own: a quiet stub, its file offer gone, for everyone', () => {
    const a = room()
    const f = sayIn(a, ana, 'Shared a.pdf', undefined, 1000, {
      id: 'abcdef12',
      name: 'a.pdf',
      size: 3
    })!
    expect(deleteIn(a, ANA, f.id, undefined, 99_999_999)).toBe(true) // no time limit
    const b = new Y.Doc()
    sync(a, b)
    const got = chatOf(b)[0]!
    expect(got).toMatchObject({ id: f.id, name: 'Ana', text: DELETED_TEXT, deleted: true })
    expect(got.file).toBeUndefined()
  })

  test('the owner takes back anyone’s; someone else cannot', () => {
    const a = room()
    const m = sayIn(a, ana, 'spam', undefined, 1000)!
    expect(deleteIn(a, BO, m.id, undefined, 2000)).toBe(false)
    expect(chatOf(a)[0]?.deleted).toBeUndefined()
    expect(deleteIn(a, OWNER, m.id, undefined, 2000)).toBe(true)
    expect(chatOf(a)[0]?.deleted).toBe(true)
  })

  test('nothing more is done to a message taken back', () => {
    const a = room()
    const m = sayIn(a, ana, 'hi', undefined, 1000)!
    deleteIn(a, ANA, m.id, undefined, 2000)
    expect(editIn(a, ANA, m.id, 'back again', undefined, 3000)).toBe(false)
    expect(deleteIn(a, OWNER, m.id, undefined, 3000)).toBe(false)
  })

  test('in a room with no owner kept (made before), only writers take back their own', () => {
    const a = new Y.Doc()
    const m = sayIn(a, ana, 'hi', undefined, 1000)!
    expect(chatOwner(a)).toBeNull()
    expect(deleteIn(a, OWNER, m.id, undefined, 2000)).toBe(false)
    expect(deleteIn(a, ANA, m.id, undefined, 2000)).toBe(true)
  })
})

describe('changes are checked by every reader, not only the sender', () => {
  /** What a modified client could write straight into the room's map. */
  const forge = (doc: Y.Doc, key: string, value: unknown): void => {
    doc.getMap('chatOps').set(key, value)
  }

  test('a forged edit or delete of someone else’s message is left out', () => {
    const a = room()
    const m = sayIn(a, ana, 'mine', undefined, 1000)!
    const b = new Y.Doc()
    sync(a, b)
    forge(b, `edit:${m.id}:${BO}`, { text: 'Ana says something awful', at: 2000 })
    forge(b, `del:${m.id}:${BO}`, { at: 2000 })
    forge(b, `clear:${m.id}:${BO}`, { at: 2000 })
    sync(b, a)
    for (const d of [a, b]) expect(chatOf(d)).toEqual([expect.objectContaining({ text: 'mine' })])
  })

  test('a forged change cannot overwrite a real one (each person has their own key)', () => {
    const a = room()
    const m = sayIn(a, ana, 'one', undefined, 1000)!
    editIn(a, ANA, m.id, 'two', undefined, 2000)
    forge(a, `edit:${m.id}:${BO}`, { text: 'forged', at: 9000 })
    expect(chatOf(a)[0]?.text).toBe('two')
  })

  test('an edit past the window, or dated before its message, is left out', () => {
    const a = room()
    const m = sayIn(a, ana, 'hi', undefined, 10_000)!
    forge(a, `edit:${m.id}:${ANA}`, { text: 'late', at: 10_000 + CHAT_EDIT_MS + 1 })
    expect(chatOf(a)[0]?.text).toBe('hi')
    forge(a, `edit:${m.id}:${ANA}`, { text: 'early', at: 9_999 })
    expect(chatOf(a)[0]?.text).toBe('hi')
  })

  test('odd entries in the map are ignored, never thrown on', () => {
    expect(cleanOp('edit:abcdefgh:ana-id-001', { at: 1 })).toBeNull() // no words
    expect(cleanOp('nuke:abcdefgh:ana-id-001', { at: 1 })).toBeNull() // a kind not known (a newer Panes)
    expect(cleanOp('del:abcdefgh:ana-id-001:x', { at: 1 })).toBeNull()
    expect(cleanOp('del:bad id!:ana-id-001', { at: 1 })).toBeNull()
    expect(cleanOp('del:abcdefgh:ana-id-001', { at: 'now' })).toBeNull()
    expect(cleanOp('del:abcdefgh:ana-id-001', null)).toBeNull()
    expect(
      cleanOp('edit:abcdefgh:ana-id-001', { text: 'x'.repeat(5000), at: 1 })?.text
    ).toHaveLength(2000)
    const a = room()
    sayIn(a, ana, 'ok', undefined, 1)
    for (const [k, v] of [
      ['nuke:all:everyone', { at: 1 }],
      ['junk', 5],
      ['del::', {}]
    ] as const)
      forge(a, k, v)
    expect(texts(a)).toEqual(['ok'])
  })

  test('a forged owner field in a message does not make anyone the owner', () => {
    const a = room()
    const m = sayIn(a, ana, 'hi', undefined, 1000)!
    expect(opAllowed({ kind: 'del', from: BO, at: 2000 }, m, OWNER)).toBe(false)
    expect(opAllowed({ kind: 'del', from: BO, at: 2000 }, m, null)).toBe(false)
    expect(opAllowed({ kind: 'clear', from: ANA, at: 2000 }, m, OWNER)).toBe(false)
  })
})

describe('order of arrival', () => {
  test('an edit before its message waits for it', () => {
    const a = room()
    const m = sayIn(a, ana, 'hi', undefined, 1000)!
    editIn(a, ANA, m.id, 'hello', undefined, 2000)
    // the reader gets the change first, then the message
    const b = room()
    b.getMap('chatOps').set(`edit:${m.id}:${ANA}`, { text: 'hello', at: 2000 })
    expect(chatOf(b)).toEqual([])
    sync(a, b)
    expect(chatOf(b)[0]).toMatchObject({ text: 'hello', edited: 2000 })
  })

  test('a delete wins over an edit, whichever came first', () => {
    const a = room()
    const m = sayIn(a, ana, 'hi', undefined, 1000)!
    const b = new Y.Doc()
    sync(a, b)
    // the owner takes it back on one side while the writer edits it on the other
    deleteIn(b, OWNER, m.id, undefined, 2000)
    editIn(a, ANA, m.id, 'edited meanwhile', undefined, 3000)
    sync(a, b)
    sync(b, a)
    for (const d of [a, b])
      expect(chatOf(d)[0]).toMatchObject({ deleted: true, text: DELETED_TEXT })
  })

  test('the result is the same whatever order the changes are applied in', () => {
    const msgs: ChatMessage[] = [
      { id: 'msg00001', name: 'Ana', color: '#22c55e', text: 'a', at: 1, by: 1, from: ANA },
      { id: 'msg00002', name: 'Bo', color: '#3b82f6', text: 'b', at: 2, by: 2, from: BO }
    ]
    const ops = [
      { kind: 'edit', target: 'msg00001', from: ANA, at: 5, text: 'a2' },
      { kind: 'del', target: 'msg00002', from: OWNER, at: 6 },
      { kind: 'edit', target: 'msg00002', from: BO, at: 7, text: 'b2' }
    ] as const
    const fwd = applyChatOps(msgs, [...ops], OWNER)
    const back = applyChatOps(msgs, [...ops].reverse(), OWNER)
    expect(back).toEqual(fwd)
    expect(fwd.map((m) => [m.text, !!m.deleted])).toEqual([
      ['a2', false],
      [DELETED_TEXT, true]
    ])
  })
})

describe('the owner clears the chat', () => {
  test('everything said up to then goes, for everyone; later messages stay', () => {
    const a = room()
    sayIn(a, ana, 'one', undefined, 1)
    sayIn(a, bo, 'two', undefined, 2)
    expect(clearIn(a, ANA, undefined, 3)).toBe(false)
    expect(clearIn(a, OWNER, undefined, 3)).toBe(true)
    expect(chatOf(a)).toEqual([])
    const b = new Y.Doc()
    sync(a, b)
    expect(chatOf(b)).toEqual([])
    sayIn(b, bo, 'after', undefined, 4)
    sync(b, a)
    expect(texts(a)).toEqual(['after'])
    expect(texts(b)).toEqual(['after'])
  })

  test('the next message takes what was cleared out of the document for good, with its changes', () => {
    const a = room()
    const m = sayIn(a, ana, 'one', undefined, 1)!
    editIn(a, ANA, m.id, 'one!', undefined, 2)
    clearIn(a, OWNER, undefined, 3)
    expect(a.getArray('chat').length).toBe(1) // still there (out of view) until someone writes
    sayIn(a, bo, 'next', undefined, 4)
    expect(a.getArray('chat').length).toBe(1)
    expect(a.getMap('chatOps').size).toBe(0)
    expect(texts(a)).toEqual(['next'])
  })

  test('a forged clear is not acted on by the next writer either', () => {
    const a = room()
    const m = sayIn(a, ana, 'one', undefined, 1)!
    a.getMap('chatOps').set(`clear:${m.id}:${BO}`, { at: 2 })
    sayIn(a, ana, 'two', undefined, 3)
    expect(texts(a)).toEqual(['one', 'two'])
  })

  test('a change waiting for its message is kept when old ones are trimmed', () => {
    const a = room()
    a.getMap('chatOps').set(`edit:notyet01:${ANA}`, { text: 'x', at: 1 })
    for (let i = 0; i < CHAT_KEEP + 3; i++) sayIn(a, bo, `m${i}`, undefined, i)
    expect(a.getMap('chatOps').has(`edit:notyet01:${ANA}`)).toBe(true)
  })

  test('changes to messages trimmed past CHAT_KEEP go with them', () => {
    const a = room()
    const first = sayIn(a, ana, 'first', undefined, 1)!
    editIn(a, ANA, first.id, 'first!', undefined, 2)
    for (let i = 0; i < CHAT_KEEP; i++) sayIn(a, bo, `m${i}`, undefined, 3)
    expect(a.getArray('chat').length).toBe(CHAT_KEEP)
    expect(a.getMap('chatOps').size).toBe(0)
  })
})

describe('join and replay', () => {
  test('someone joining later, or back from offline, sees edits, deletes and a clear as everyone does', () => {
    const a = room()
    sayIn(a, ana, 'before the clear', undefined, 1)
    clearIn(a, OWNER, undefined, 2)
    const m1 = sayIn(a, ana, 'typo', undefined, 3)!
    const m2 = sayIn(a, bo, 'oops', undefined, 4)!
    editIn(a, ANA, m1.id, 'fixed', undefined, 5)
    deleteIn(a, BO, m2.id, undefined, 6)
    // the relay's log, replayed into a fresh document one update at a time
    const log: Uint8Array[] = []
    const c = room()
    c.on('update', (u: Uint8Array) => log.push(u))
    sync(a, c)
    const late = new Y.Doc()
    for (const u of log) Y.applyUpdate(late, u)
    for (const d of [c, late])
      expect(chatOf(d).map((m) => [m.text, !!m.edited, !!m.deleted])).toEqual([
        ['fixed', true, false],
        [DELETED_TEXT, false, true]
      ])
  })

  test('watching hears edits and deletes', () => {
    const a = room()
    const m = sayIn(a, ana, 'hi', undefined, 1000)!
    const heard: string[] = []
    const stop = watchChat(a, (ms) => heard.push(ms.map((x) => x.text).join()))
    editIn(a, ANA, m.id, 'hey', undefined, 2000)
    deleteIn(a, ANA, m.id, undefined, 3000)
    stop()
    expect(heard).toEqual(['hi', 'hey', DELETED_TEXT])
  })
})

describe('what the window shows', () => {
  const m: ChatMessage = {
    id: 'msg00001',
    name: 'Ana',
    color: '#22c55e',
    text: 'hi',
    at: 1000,
    by: 1,
    from: ANA
  }

  test('Edit for one’s own message within the window; Delete for one’s own, or anyone’s for the owner', () => {
    const me = { client: 9, from: ANA }
    expect(canChange('edit', m, me, 2000)).toBe(true)
    expect(canChange('edit', m, me, 1000 + CHAT_EDIT_MS + 1)).toBe(false)
    expect(canChange('del', m, me, 1000 + CHAT_EDIT_MS + 1)).toBe(true)
    const other = { client: 9, from: BO }
    expect(canChange('edit', m, other, 2000)).toBe(false)
    expect(canChange('del', m, other, 2000)).toBe(false)
    const owner = { client: 9, from: OWNER, owner: true }
    expect(canChange('edit', m, owner, 2000)).toBe(false)
    expect(canChange('del', m, owner, 2000)).toBe(true)
    expect(canChange('del', { ...m, deleted: true }, owner, 2000)).toBe(false)
    expect(canChange('del', m, { client: 9 }, 2000)).toBe(false)
  })

  test('a message taken back is not unread, and not told', () => {
    const gone = { ...m, deleted: true as const }
    const me = { client: 9, from: BO }
    expect(unreadAfter([gone], null, me)).toBe(0)
    expect(chatToTell([gone], 'earlier', me, true)).toBeNull()
  })

  test('an edit to the latest message is not told again', () => {
    const me = { client: 9, from: BO }
    expect(chatToTell([{ ...m, text: 'hey', edited: 2000 }], m.id, me, true)).toBeNull()
  })
})
