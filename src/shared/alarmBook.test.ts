import { describe, expect, test } from 'bun:test'
import { AlarmBook } from './alarmBook'
import type { Alarm } from './widgets'

const alarm = (spaceId: number, at: number): Alarm => ({
  key: `${spaceId}:n:${at}`,
  spaceId,
  noteId: 'n',
  at,
  title: 'Reminder',
  body: 'A reminder on your board'
})

/** A book over boards held in a map, counting how often each board is read. */
function setup(): { book: AlarmBook; boards: Map<number, Alarm[]>; reads: Map<number, number> } {
  const boards = new Map<number, Alarm[]>([
    [1, [alarm(1, 100)]],
    [2, [alarm(2, 200), alarm(2, 300)]]
  ])
  const reads = new Map<number, number>()
  const book = new AlarmBook((id) => {
    reads.set(id, (reads.get(id) ?? 0) + 1)
    return boards.get(id) ?? []
  })
  return { book, boards, reads }
}

describe('AlarmBook', () => {
  test('the first look reads every board', () => {
    const { book, reads } = setup()
    expect(book.all([1, 2]).map((a) => a.at)).toEqual([100, 200, 300])
    expect(reads).toEqual(
      new Map([
        [1, 1],
        [2, 1]
      ])
    )
  })

  test('a look without a change reads nothing again', () => {
    const { book, reads } = setup()
    book.all([1, 2])
    expect(book.all([1, 2]).map((a) => a.at)).toEqual([100, 200, 300])
    expect(reads).toEqual(
      new Map([
        [1, 1],
        [2, 1]
      ])
    )
  })

  test('a saved board is read again, and only that one', () => {
    const { book, boards, reads } = setup()
    book.all([1, 2])
    boards.set(2, [alarm(2, 250)])
    boards.set(1, [alarm(1, 999)]) // not saved: the kept copy stands
    expect(book.all([1, 2], 2).map((a) => a.at)).toEqual([100, 250])
    expect(reads).toEqual(
      new Map([
        [1, 1],
        [2, 2]
      ])
    )
  })

  test('a new space is read when it first shows up', () => {
    const { book, boards, reads } = setup()
    book.all([1])
    boards.set(3, [alarm(3, 50)])
    expect(book.all([1, 3]).map((a) => a.at)).toEqual([100, 50])
    expect(reads.get(1)).toBe(1)
    expect(reads.get(3)).toBe(1)
  })

  test('a space gone is forgotten, and read afresh if it comes back', () => {
    const { book, reads } = setup()
    book.all([1, 2])
    expect(book.all([1]).map((a) => a.at)).toEqual([100])
    book.all([1, 2])
    expect(reads.get(2)).toBe(2)
  })

  test('a change to a space not listed reads nothing', () => {
    const { book, reads } = setup()
    book.all([1])
    expect(book.all([1], 7).map((a) => a.at)).toEqual([100])
    expect(reads.has(7)).toBe(false)
  })
})
