import { describe, expect, test } from 'bun:test'
import { filesIn, hasFiles } from './dropFiles'

const file = (name: string): File => new File(['x'], name)
type Item = Pick<DataTransferItem, 'kind' | 'getAsFile' | 'webkitGetAsEntry'>
const item = (f: File | null, dir = false, kind = 'file'): Item => ({
  kind,
  getAsFile: () => f,
  webkitGetAsEntry: () => ({ isDirectory: dir }) as FileSystemEntry
})
const dt = (items: Item[], files: File[] = []): Pick<DataTransfer, 'items' | 'files'> => ({
  items: items as unknown as DataTransferItemList,
  files: files as unknown as FileList
})

describe('filesIn', () => {
  test('keeps files, leaves folders out', () => {
    const a = file('a.txt')
    const b = file('b.png')
    expect(filesIn(dt([item(a), item(file('folder'), true), item(b)]))).toEqual([a, b])
  })
  test('ignores text items beside the files', () => {
    const a = file('a.txt')
    expect(filesIn(dt([item(null, false, 'string'), item(a)]))).toEqual([a])
  })
  test('only folders: nothing', () => {
    expect(filesIn(dt([item(file('f'), true)]))).toEqual([])
  })
  test('no items to go by: the file list as it is', () => {
    const a = file('a.txt')
    expect(filesIn(dt([], [a]))).toEqual([a])
  })
  test('an item that gives no file is skipped', () => {
    expect(filesIn(dt([item(null)]))).toEqual([])
  })
  test('nothing', () => {
    expect(filesIn(null)).toEqual([])
  })
})

describe('hasFiles', () => {
  test('a drag of files', () => {
    expect(hasFiles({ types: ['Files'] })).toBe(true)
  })
  test('a drag of text or a card', () => {
    expect(hasFiles({ types: ['text/plain'] })).toBe(false)
    expect(hasFiles(null)).toBe(false)
  })
})
