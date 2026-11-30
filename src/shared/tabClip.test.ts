import { describe, expect, test } from 'bun:test'
import {
  addNote,
  CARD_H,
  CARD_W,
  cardBox,
  emptyState,
  GAP,
  intersects,
  tidy,
  type CanvasState,
  type TabLite
} from './ai/canvas'
import type { CanvasItem } from './ai/canvasItems'
import {
  boardPayload,
  clipText,
  freshWidget,
  isPlaced,
  layoutBoxes,
  linkTabs,
  nextClip,
  parseUrls,
  pasteOffset,
  pasteOnBoard,
  payloadFromHtml,
  payloadHtml,
  placeCards,
  readPayload,
  removeFromBoard,
  resolvePaste,
  restoreOnBoard,
  selectionEntries,
  type Clip,
  type ClipEntry
} from './tabClip'

const tabLite = (id: number): TabLite => ({ id, url: `https://site${id}.com/`, private: false })
const tabEntry = (id: number, box?: { x: number; y: number }): ClipEntry => ({
  kind: 'tab',
  id,
  url: `https://site${id}.com/`,
  title: `Site ${id}`,
  box: box ? { ...box, w: CARD_W, h: CARD_H } : undefined
})
const link: CanvasItem = {
  kind: 'page',
  url: 'https://example.com/a',
  title: 'A',
  site: 'example.com',
  tab: 7
}
/** A board with one loose link card (-2) and one loose note, nothing else. */
function looseBoard(): CanvasState {
  let s = emptyState('b')
  s = {
    ...s,
    seq: 1,
    cards: [{ id: -2, url: link.url, x: 0, y: 0, frame: null, manual: true, private: false }],
    items: { '-2': link }
  }
  const n = addNote(s, { x: 1000, y: 0 })
  return n.state
}

describe('the clip state machine', () => {
  const entries = [tabEntry(1)]
  test('copy and cut hold the entries and the text written out', () => {
    const c = nextClip(null, { type: 'copy', space: 3, entries })!
    expect(c.mode).toBe('copy')
    expect(c.space).toBe(3)
    expect(c.text).toBe('https://site1.com/')
    expect(nextClip(c, { type: 'cut', space: 4, entries })!.mode).toBe('cut')
  })
  test('copying nothing keeps what was held', () => {
    const c = nextClip(null, { type: 'copy', space: 1, entries })
    expect(nextClip(c, { type: 'cut', space: 1, entries: [] })).toBe(c)
    expect(nextClip(null, { type: 'copy', space: 1, entries: [] })).toBeNull()
  })
  test('a paste uses up a cut, not a copy', () => {
    const copy = nextClip(null, { type: 'copy', space: 1, entries })
    const cut = nextClip(null, { type: 'cut', space: 1, entries })
    expect(nextClip(copy, { type: 'pasted' })).toBe(copy)
    expect(nextClip(cut, { type: 'pasted' })).toBeNull()
  })
  test('Esc forgets a cut only', () => {
    const copy = nextClip(null, { type: 'copy', space: 1, entries })
    const cut = nextClip(null, { type: 'cut', space: 1, entries })
    expect(nextClip(copy, { type: 'escape' })).toBe(copy)
    expect(nextClip(cut, { type: 'escape' })).toBeNull()
    expect(nextClip(null, { type: 'escape' })).toBeNull()
  })
})

describe('clipboard text', () => {
  test('addresses one per line, links in html, escaped', () => {
    const r = clipText([
      { kind: 'tab', id: 1, url: 'https://a.com/?x=1&y=2', title: 'A <b> "q"' },
      { kind: 'item', id: -3, item: link, box: { x: 0, y: 0, w: 1, h: 1 } },
      { kind: 'tab', id: 2, url: 'https://b.com/', title: '' }
    ])
    expect(r.text).toBe('https://a.com/?x=1&y=2\nhttps://example.com/a\nhttps://b.com/')
    expect(r.html).toContain('<a href="https://a.com/?x=1&amp;y=2">A &lt;b&gt; &quot;q&quot;</a>')
    expect(r.html).toContain('<a href="https://b.com/">https://b.com/</a>') // no title: the address
  })
  test('a blank tab has no line; a note gives its text', () => {
    const s = looseBoard()
    const r = clipText([
      { kind: 'tab', id: 1, url: '', title: 'New tab' },
      { kind: 'note', note: { ...s.notes[0], text: 'hi\nthere' } },
      { kind: 'note', note: { ...s.notes[0], text: '   ' } }
    ])
    expect(r.text).toBe('hi\nthere')
    expect(r.html).toBe('<p>hi<br>there</p>')
  })
})

describe('parsing addresses', () => {
  test('one per line, blank lines and spaces ignored, bare hosts get https', () => {
    expect(parseUrls('https://a.com/x\r\n\n  example.org/y  \n')).toEqual([
      'https://a.com/x',
      'https://example.org/y'
    ])
  })
  test('any line that is not an address: not a list', () => {
    expect(parseUrls('https://a.com\nhello world')).toBeNull()
    expect(parseUrls('')).toBeNull()
    expect(parseUrls('   \n ')).toBeNull()
  })
  test('too many lines is not a list', () => {
    const many = Array.from({ length: 21 }, (_, i) => `https://s${i}.com`).join('\n')
    expect(parseUrls(many)).toBeNull()
    expect(parseUrls(many, 30)).toHaveLength(21)
  })
})

describe('what a paste means', () => {
  const clip: Clip = nextClip(null, {
    type: 'cut',
    space: 1,
    entries: [tabEntry(1), tabEntry(2)]
  })!
  test('a board payload on the clipboard decides, not its text', () => {
    // the same addresses as text but no payload: copied elsewhere since (another browser), so they are links
    expect(resolvePaste(clip, 'https://site1.com/\nhttps://site2.com/').kind).toBe('urls')
    const held = { ...clip, id: 'x1' }
    const board = readPayload(boardPayload(held), held)
    expect(resolvePaste(clip, 'anything', board)).toEqual({ kind: 'clip', clip: held })
  })
  test('the held tabs when the clipboard cannot be read', () => {
    expect(resolvePaste(clip, null)).toEqual({ kind: 'clip', clip })
  })
  test('something else copied since: addresses open, other text is not ours', () => {
    expect(resolvePaste(clip, 'https://other.com')).toEqual({
      kind: 'urls',
      urls: ['https://other.com']
    })
    expect(resolvePaste(clip, 'just words').kind).toBe('none')
    expect(resolvePaste(clip, '').kind).toBe('none') // a picture copied since
  })
  test('nothing held: addresses or nothing', () => {
    expect(resolvePaste(null, 'a.com\nb.com')).toEqual({
      kind: 'urls',
      urls: ['https://a.com', 'https://b.com']
    })
    expect(resolvePaste(null, null).kind).toBe('none')
  })
})

describe('placement keeping the layout', () => {
  test('boxes without a place go in a row to the right of the rest', () => {
    const b = layoutBoxes([{ x: 10, y: 20, w: CARD_W, h: CARD_H }, undefined, undefined])
    expect(b[1]).toEqual({ x: 10 + CARD_W + GAP, y: 20, w: CARD_W, h: CARD_H })
    expect(b[2].x).toBe(10 + 2 * (CARD_W + GAP))
  })
  test('with no places at all the row starts at 0', () => {
    expect(layoutBoxes([undefined, undefined]).map((b) => b.x)).toEqual([0, CARD_W + GAP])
  })
  test('the offset centres the group on the point', () => {
    const boxes = [
      { x: 0, y: 0, w: 100, h: 100 },
      { x: 200, y: 100, w: 100, h: 100 }
    ]
    expect(pasteOffset(boxes, { x: 1000, y: 1000 })).toEqual({ dx: 850, dy: 900 })
    expect(pasteOffset([], { x: 5, y: 5 })).toEqual({ dx: 0, dy: 0 })
  })
})

describe('pasting on a board', () => {
  test('a copy adds new notes and items at the point, keeping their spacing; tabs are handed back', () => {
    const s = looseBoard()
    const note = s.notes[0]
    const entries: ClipEntry[] = [
      { kind: 'item', id: -2, item: link, box: cardBox(s.cards[0]) },
      { kind: 'note', note },
      tabEntry(9, { x: 0, y: 2000 })
    ]
    const boxes = layoutBoxes(entries.map((e) => (e.kind === 'note' ? e.note : e.box)))
    const at = { x: 5000, y: 5000 }
    const r = pasteOnBoard(s, entries, boxes, pasteOffset(boxes, at), at, false)
    expect(r.state.cards).toHaveLength(2)
    expect(r.state.notes).toHaveLength(2)
    const made = r.state.cards.find((c) => c.id !== -2)!
    const madeNote = r.state.notes.find((n) => n.id !== note.id)!
    expect(r.keys).toEqual([`c:${made.id}`, `n:${madeNote.id}`])
    // the copied item is its own, not shown by the original's tab
    expect(r.state.items[String(made.id)].tab).toBeUndefined()
    expect(r.state.items[String(made.id)].url).toBe(link.url)
    // spacing kept: the note is as far right of the card as before
    expect(madeNote.x - made.x).toBe(note.x - s.cards[0].x)
    expect(r.tabs).toHaveLength(1)
    expect(r.tabs[0].entry.id).toBe(9)
    expect(r.tabs[0].x - made.x).toBe(0 - s.cards[0].x)
    expect(r.tabs[0].y - made.y).toBe(2000 - s.cards[0].y)
    // the originals are untouched
    expect(r.state.cards.find((c) => c.id === -2)).toEqual(s.cards[0])
  })
  test('a cut from this board moves what is here instead', () => {
    const s = looseBoard()
    const entries: ClipEntry[] = [
      { kind: 'item', id: -2, item: link, box: cardBox(s.cards[0]) },
      { kind: 'note', note: s.notes[0] }
    ]
    const boxes = layoutBoxes(entries.map((e) => (e.kind === 'note' ? e.note : e.box)))
    const at = { x: 3000, y: 3000 }
    const d = pasteOffset(boxes, at)
    const r = pasteOnBoard(s, entries, boxes, d, at, true)
    expect(r.state.cards).toHaveLength(1)
    expect(r.state.notes).toHaveLength(1)
    expect(r.state.cards[0].x).toBe(s.cards[0].x + d.dx)
    expect(r.state.notes[0].x).toBe(s.notes[0].x + d.dx)
    expect(r.keys).toEqual(['c:-2', `n:${s.notes[0].id}`])
    expect(r.tabs).toHaveLength(0)
  })
  test('a cut tab with its card here moves; a copied one is handed back', () => {
    const s = tidy(emptyState('b'), [tabLite(1)], [])
    const box = cardBox(s.cards[0])
    const entries: ClipEntry[] = [tabEntry(1, box)]
    const at = { x: 4000, y: 4000 }
    const d = pasteOffset([box], at)
    const moved = pasteOnBoard(s, entries, [box], d, at, true)
    expect(moved.tabs).toHaveLength(0)
    expect(moved.keys).toEqual(['c:1'])
    expect(moved.state.cards[0].frame).toBeNull() // left its section, loose at the point
    expect(moved.state.cards[0].x).toBe(box.x + d.dx)
    const copied = pasteOnBoard(s, entries, [box], d, at, false)
    expect(copied.tabs).toHaveLength(1)
    expect(copied.state.cards).toEqual(s.cards)
  })
  test('pasting over a section puts things in it', () => {
    const s0 = tidy(emptyState('b'), [tabLite(1), tabLite(2)], [{ name: 'G', ids: [1, 2] }])
    const f = s0.frames.find((x) => x.name === 'G')!
    const s = {
      ...s0,
      seq: s0.seq + 1,
      cards: [
        ...s0.cards,
        { id: -50, url: link.url, x: -3000, y: -3000, frame: null, manual: true, private: false }
      ],
      items: { '-50': link }
    }
    const entries: ClipEntry[] = [{ kind: 'item', id: -50, item: link, box: cardBox(s.cards[2]) }]
    const boxes = [cardBox(s.cards[2])]
    const at = { x: f.x + f.w / 2, y: f.y + f.h / 2 }
    const r = pasteOnBoard(s, entries, boxes, pasteOffset(boxes, at), at, false)
    const made = r.state.cards.find((c) => c.id !== -50 && c.id < 0)!
    expect(made.frame).toBe(f.id)
    const r2 = pasteOnBoard(s, entries, boxes, pasteOffset(boxes, at), at, true)
    expect(r2.state.cards.find((c) => c.id === -50)!.frame).toBe(f.id)
  })
  test('placed duplicates do not overlap what is there', () => {
    const s = looseBoard()
    const entries: ClipEntry[] = [{ kind: 'item', id: -2, item: link, box: cardBox(s.cards[0]) }]
    const boxes = [cardBox(s.cards[0])]
    // Ctrl+D: in place, offset a little
    const at = { x: boxes[0].x + boxes[0].w / 2 + 32, y: boxes[0].y + boxes[0].h / 2 + 32 }
    const r = pasteOnBoard(s, entries, boxes, { dx: 32, dy: 32 }, at, false)
    const made = r.state.cards.find((c) => c.id !== -2)!
    expect(intersects(cardBox(made), cardBox(s.cards[0]))).toBe(false)
  })
})

describe('placing tab cards that arrive later', () => {
  test('cards here go to their places; unknown ids are skipped', () => {
    const s = tidy(emptyState('b'), [tabLite(1), tabLite(2)], [])
    const at = { x: 9000, y: 9000 }
    const r = placeCards(
      s,
      [
        { id: 1, x: 9000, y: 9000 },
        { id: 2, x: 9000 + CARD_W + GAP, y: 9000 },
        { id: 99, x: 0, y: 0 }
      ],
      at
    )
    const c1 = r.cards.find((c) => c.id === 1)!
    const c2 = r.cards.find((c) => c.id === 2)!
    expect(c1.x).toBe(9000)
    expect(c2.x - c1.x).toBe(CARD_W + GAP)
    expect(placeCards(s, [{ id: 99, x: 0, y: 0 }], at)).toBe(s)
  })
})

describe('a cut moved to another board', () => {
  test('notes and items leave the source and come back on undo', () => {
    const before = looseBoard()
    const entries: ClipEntry[] = [
      { kind: 'item', id: -2, item: link, box: cardBox(before.cards[0]) },
      { kind: 'note', note: before.notes[0] },
      tabEntry(5)
    ]
    const gone = removeFromBoard(before, entries)
    expect(gone.cards).toHaveLength(0)
    expect(gone.notes).toHaveLength(0)
    expect(gone.items['-2']).toBeUndefined()
    const back = restoreOnBoard(gone, before, entries)
    expect(back.cards).toEqual(before.cards)
    expect(back.notes).toEqual(before.notes)
    expect(back.items['-2']).toEqual(link)
    // nothing doubled when it is already there
    expect(restoreOnBoard(before, before, entries)).toBe(before)
  })
  test('a restored note whose section is gone comes back loose', () => {
    const before = looseBoard()
    const inFrame = { ...before, notes: [{ ...before.notes[0], frame: 'f-gone' }] }
    const entries: ClipEntry[] = [{ kind: 'note', note: inFrame.notes[0] }]
    const back = restoreOnBoard(removeFromBoard(inFrame, entries), inFrame, entries)
    expect(back.notes[0].frame).toBeNull()
  })
})

// ---- every kind of board item (F12) ----

/** A section f1 holding a link card, a tab card, a note, a text drawing; loose: a link, a timer, grouped shapes, a pen
 * line; arrows note->text (in the section), link->timer, tab->link, point->pen. */
function richBoard(): CanvasState {
  const s = emptyState('b')
  return {
    ...s,
    seq: 20,
    frames: [{ id: 'f1', name: 'Work', kind: 'user', pinned: true, x: 0, y: 0, w: 800, h: 600 }],
    cards: [
      { id: -2, url: link.url, x: 40, y: 80, frame: 'f1', manual: true, private: false },
      {
        id: 5,
        url: 'https://site5.com/',
        x: 400,
        y: 80,
        frame: 'f1',
        manual: true,
        private: false
      },
      {
        id: -3,
        url: 'https://loose.com/',
        x: 2000,
        y: 0,
        frame: null,
        manual: true,
        private: false
      }
    ],
    items: { '-2': link, '-3': { ...link, url: 'https://loose.com/' } },
    notes: [
      { id: 'n1', text: 'in', color: 0, x: 40, y: 300, w: 200, h: 120, frame: 'f1' },
      {
        id: 'n2',
        text: 'tea',
        color: 1,
        x: 2000,
        y: 400,
        w: 240,
        h: 176,
        frame: null,
        widget: { kind: 'timer', total: 60_000, since: 123, acc: 5 }
      }
    ],
    marks: [
      {
        id: 'm1',
        kind: 'text',
        x: 300,
        y: 300,
        w: 100,
        h: 30,
        text: 'Hello',
        color: 0,
        frame: 'f1'
      },
      { id: 'm2', kind: 'rect', x: 3000, y: 0, w: 100, h: 100, color: 1, group: 'g1' },
      { id: 'm3', kind: 'ellipse', x: 3200, y: 0, w: 50, h: 50, color: 2, group: 'g1' },
      {
        id: 'm4',
        kind: 'pen',
        x: 3000,
        y: 500,
        w: 20,
        h: 20,
        pts: [3000, 500, 3020, 520],
        color: 0
      }
    ],
    connectors: [
      {
        id: 'k1',
        from: { kind: 'note', id: 'n1' },
        to: { kind: 'mark', id: 'm1' },
        shape: 'straight',
        heads: 'end',
        label: ''
      },
      {
        id: 'k2',
        from: { kind: 'card', id: -3 },
        to: { kind: 'note', id: 'n2' },
        shape: 'curved',
        heads: 'end',
        label: 'x'
      },
      {
        id: 'k3',
        from: { kind: 'card', id: 5 },
        to: { kind: 'card', id: -3 },
        shape: 'straight',
        heads: 'end',
        label: ''
      },
      {
        id: 'k4',
        from: { kind: 'point', x: 0, y: 0 },
        to: { kind: 'mark', id: 'm4' },
        shape: 'straight',
        heads: 'end',
        label: ''
      }
    ]
  }
}
const info = (id: number): { url: string; title: string } => ({
  url: `https://site${id}.com/`,
  title: `Site ${id}`
})
const kinds = (entries: ClipEntry[]): string[] =>
  entries.map((e) =>
    e.kind === 'note'
      ? `n:${e.note.id}`
      : e.kind === 'mark'
        ? `m:${e.mark.id}`
        : e.kind === 'frame'
          ? `f:${e.frame.id}`
          : e.kind === 'connector'
            ? `k:${e.connector.id}`
            : `c:${e.id}`
  )
const entryBox = (e: ClipEntry): { x: number; y: number; w: number; h: number } | undefined =>
  e.kind === 'note'
    ? e.note
    : e.kind === 'mark'
      ? e.mark
      : e.kind === 'frame'
        ? e.frame
        : e.kind === 'connector'
          ? undefined
          : e.box
function pasteAll(
  s: CanvasState,
  entries: ClipEntry[],
  at = { x: 10_000, y: 10_000 },
  move = false
): ReturnType<typeof pasteOnBoard> {
  const boxes = layoutBoxes(entries.filter(isPlaced).map(entryBox))
  return pasteOnBoard(s, entries, boxes, pasteOffset(boxes, at), at, move)
}

describe('what a board selection copies', () => {
  test('a section comes with everything in it and the arrows inside it', () => {
    const e = selectionEntries(richBoard(), ['f:f1'], info)
    expect(kinds(e)).toEqual(['f:f1', 'c:-2', 'c:5', 'n:n1', 'm:m1', 'k:k1'])
    const tab = e.find((x) => x.kind === 'tab')!
    expect(tab.kind === 'tab' && tab.url).toBe('https://site5.com/')
  })
  test('a grouped drawing brings its whole group', () => {
    expect(kinds(selectionEntries(richBoard(), ['m:m2'], info))).toEqual(['m:m2', 'm:m3'])
  })
  test('an arrow comes only with what it joins; a free point end needs nothing', () => {
    const s = richBoard()
    expect(kinds(selectionEntries(s, ['k:k2'], info))).toEqual([])
    expect(kinds(selectionEntries(s, ['k:k4', 'm:m4'], info))).toEqual(['m:m4', 'k:k4'])
    // between copied things it comes without being selected
    expect(kinds(selectionEntries(s, ['c:-3', 'n:n2'], info))).toEqual(['c:-3', 'n:n2', 'k:k2'])
  })
  test('a lone note or drawing out of a section is copied loose', () => {
    const e = selectionEntries(richBoard(), ['n:n1', 'm:m1'], info)
    expect(kinds(e)).toEqual(['n:n1', 'm:m1', 'k:k1'])
    expect(
      e.map((x) => (x.kind === 'note' ? x.note.frame : x.kind === 'mark' ? x.mark.frame : 0))
    ).toEqual([null, undefined, 0])
  })
})

describe('pasting every kind', () => {
  test('a copied section is a new section holding copies at the same offsets, its arrow joined to the copies', () => {
    const s = richBoard()
    const r = pasteAll(s, selectionEntries(s, ['f:f1'], info))
    const f = r.state.frames.find((x) => x.id !== 'f1')!
    expect(f.name).toBe('Work')
    const note = r.state.notes.find((n) => n.frame === f.id)!
    const mark = r.state.marks!.find((m) => m.frame === f.id)!
    const card = r.state.cards.find((c) => c.frame === f.id)!
    expect([note.x - f.x, note.y - f.y]).toEqual([40, 300])
    expect([mark.x - f.x, mark.y - f.y]).toEqual([300, 300])
    expect([card.x - f.x, card.y - f.y]).toEqual([40, 80])
    const k = r.state.connectors!.find((c) => !['k1', 'k2', 'k3', 'k4'].includes(c.id))!
    expect(k.from).toEqual({ kind: 'note', id: note.id })
    expect(k.to).toEqual({ kind: 'mark', id: mark.id })
    // the tab is handed back to be duplicated, going into the copy of its section
    expect(r.tabs.map((t) => [t.entry.id, t.entry.frame])).toEqual([[5, f.id]])
    // the originals are untouched
    expect(r.state.frames.find((x) => x.id === 'f1')).toEqual(s.frames[0])
    expect(r.state.notes.find((n) => n.id === 'n1')).toEqual(s.notes[0])
    expect(r.keys).toContain(`f:${f.id}`)
  })
  test('drawings copy as new ones: new ids, a new group for a copied group, a pen line moved with its points', () => {
    const s = richBoard()
    const r = pasteAll(s, selectionEntries(s, ['m:m2', 'm:m4'], info))
    const made = r.state.marks!.filter((m) => !['m1', 'm2', 'm3', 'm4'].includes(m.id))
    expect(made).toHaveLength(3)
    const [a, b, pen] = made
    expect(a.group).toBe(b.group)
    expect(a.group).not.toBe('g1')
    expect(b.x - a.x).toBe(200)
    expect(pen.pts).toEqual([pen.x, pen.y, pen.x + 20, pen.y + 20])
    expect(new Set(r.state.marks!.map((m) => m.id)).size).toBe(r.state.marks!.length)
  })
  test('a copied timer starts stopped and from zero; a reminder copy is not ticked off', () => {
    const s = richBoard()
    const r = pasteAll(s, selectionEntries(s, ['n:n2'], info))
    const n = r.state.notes.find((x) => x.id !== 'n1' && x.id !== 'n2')!
    expect(n.widget).toEqual({ kind: 'timer', total: 60_000, since: null, acc: 0 })
    expect(freshWidget({ kind: 'reminder', at: 5, done: true })).toEqual({
      kind: 'reminder',
      at: 5,
      done: false
    })
    // the original keeps running
    expect(r.state.notes.find((x) => x.id === 'n2')!.widget).toEqual(s.notes[1].widget)
  })
  test('an arrow to a tab waits for the tab copy, then joins it', () => {
    const s = richBoard()
    const r = pasteAll(s, selectionEntries(s, ['c:5', 'c:-3'], info))
    expect(r.pending).toHaveLength(1)
    const link2 = r.state.cards.find((c) => c.id < 0 && c.id !== -2 && c.id !== -3)!
    expect(r.pending[0].connector.to).toEqual({ kind: 'card', id: link2.id })
    // the tab copy (id 40) arrives as a card
    const withTab = {
      ...r.state,
      cards: [
        ...r.state.cards,
        { id: 40, url: 'https://site5.com/', x: 0, y: 0, frame: null, manual: true, private: false }
      ]
    }
    const linked = linkTabs(withTab, r.pending, new Map([[5, 40]]))
    const k = linked.connectors!.find((c) => c.from.kind === 'card' && c.from.id === 40)!
    expect(k.to).toEqual({ kind: 'card', id: link2.id })
    // not yet arrived: nothing is added
    expect(linkTabs(r.state, r.pending, new Map([[5, 40]]))).toBe(r.state)
  })
  test('a cut section on its own board moves with its contents once', () => {
    const s = richBoard()
    const entries = selectionEntries(s, ['f:f1'], info)
    const r = pasteAll(s, entries, { x: 1400, y: 300 }, true)
    const f = r.state.frames.find((x) => x.id === 'f1')!
    const dx = f.x - s.frames[0].x
    const dy = f.y - s.frames[0].y
    expect(dx).not.toBe(0)
    const n = r.state.notes.find((x) => x.id === 'n1')!
    expect([n.x - s.notes[0].x, n.y - s.notes[0].y]).toEqual([dx, dy])
    const m = r.state.marks!.find((x) => x.id === 'm1')!
    expect([m.x - 300, m.y - 300]).toEqual([dx, dy])
    expect(r.state.frames).toHaveLength(1)
    expect(r.state.connectors).toHaveLength(4)
  })
  test('a mixed selection pastes each kind once, all selected after', () => {
    const s = richBoard()
    const r = pasteAll(s, selectionEntries(s, ['c:-3', 'n:n2', 'm:m4', 'k:k4'], info))
    expect(r.state.cards).toHaveLength(4)
    expect(r.state.notes).toHaveLength(3)
    expect(r.state.marks).toHaveLength(5)
    // k2 (link -> timer) and k4 (point -> pen) copied
    expect(r.state.connectors).toHaveLength(6)
    expect(r.keys.map((k) => k[0]).sort()).toEqual(['c', 'm', 'n'])
  })
})

describe('the payload on the system clipboard', () => {
  test('travels inside HTML, quotes and all', () => {
    const json = JSON.stringify({ a: 'say "hi" & <b>' })
    expect(payloadFromHtml(`<html><body>${payloadHtml('<p>x</p>', json)}</body></html>`)).toBe(json)
    expect(payloadFromHtml('<p>no payload</p>')).toBeNull()
    expect(payloadFromHtml(null)).toBeNull()
  })
  test('the held copy (same id) comes back as it is, a cut included', () => {
    const s = richBoard()
    const held = nextClip(null, {
      type: 'cut',
      space: 1,
      entries: selectionEntries(s, ['f:f1'], info),
      id: 'a1'
    })!
    expect(readPayload(boardPayload(held), held)).toBe(held)
  })
  test('from elsewhere it pastes as a copy, its tabs as link cards, nothing tied to tabs or rooms', () => {
    const s = richBoard()
    const held = nextClip(null, {
      type: 'cut',
      space: 1,
      entries: selectionEntries(s, ['f:f1'], info),
      id: 'a1'
    })!
    const p = readPayload(boardPayload(held), null)!
    expect(p.mode).toBe('copy')
    expect(p.entries.some((e) => e.kind === 'tab')).toBe(false)
    const items = p.entries.filter((e) => e.kind === 'item')
    expect(items.map((e) => e.kind === 'item' && e.item.url)).toEqual([
      link.url,
      'https://site5.com/'
    ])
    for (const e of items) if (e.kind === 'item') expect(e.item.tab).toBeUndefined()
    expect(kinds(p.entries).filter((k) => !k.startsWith('c:'))).toEqual([
      'f:f1',
      'n:n1',
      'm:m1',
      'k:k1'
    ])
  })
  test('bad or foreign data is refused, entry by entry', () => {
    expect(readPayload('not json', null)).toBeNull()
    expect(readPayload(JSON.stringify({ panes: 'other', v: 1, entries: [] }), null)).toBeNull()
    expect(readPayload(JSON.stringify({ panes: 'board', v: 1, entries: [] }), null)).toBeNull()
    const p = readPayload(
      JSON.stringify({
        panes: 'board',
        v: 1,
        id: 'z',
        entries: [
          { kind: 'note', note: { id: 'q', text: 'ok', color: 0, x: 0, y: 0, w: 10, h: 10 } },
          { kind: 'note', note: { id: 'bad', x: 'no' } },
          { kind: 'tab', id: 3, url: 'javascript:alert(1)', title: 't' },
          { kind: 'mark', mark: { id: 'm', kind: 'nope' } },
          { kind: 'evil' }
        ]
      }),
      null
    )!
    expect(kinds(p.entries)).toEqual(['n:q'])
  })
})

describe('a cut of every kind moved to another board', () => {
  test('drawings, sections and arrows leave the source and come back on undo', () => {
    const s = richBoard()
    const entries = selectionEntries(s, ['f:f1', 'm:m2'], info)
    const gone = removeFromBoard(s, entries)
    expect(gone.frames).toHaveLength(0)
    expect(gone.marks!.map((m) => m.id)).toEqual(['m4'])
    expect(gone.connectors!.map((k) => k.id)).not.toContain('k1')
    const back = restoreOnBoard(gone, s, entries)
    expect(back.frames.map((f) => f.id)).toEqual(['f1'])
    expect(back.marks!.map((m) => m.id).sort()).toEqual(['m1', 'm2', 'm3', 'm4'])
    expect(back.marks!.find((m) => m.id === 'm1')!.frame).toBe('f1')
    expect(back.connectors!.map((k) => k.id)).toContain('k1')
    expect(back.notes.find((n) => n.id === 'n1')!.frame).toBe('f1')
  })
})

describe('drawings land as a drop would', () => {
  test('a text cut out of its section and pasted outside it is loose', () => {
    const s = richBoard()
    const r = pasteAll(s, selectionEntries(s, ['m:m1'], info), { x: 1500, y: 1500 }, true)
    const m = r.state.marks!.find((x) => x.id === 'm1')!
    expect(m.x).toBeGreaterThan(1000)
    expect(m.frame).toBeUndefined()
  })
  test('a loose drawing pasted over a section joins it', () => {
    const s = richBoard()
    const r = pasteAll(s, selectionEntries(s, ['m:m4'], info), { x: 400, y: 450 })
    const made = r.state.marks!.find((x) => !['m1', 'm2', 'm3', 'm4'].includes(x.id))!
    expect(made.frame).toBe('f1')
  })
})
