import { afterAll, describe, expect, mock, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { DEFAULT_SETTINGS } from '@shared/settings'

const dir = mkdtempSync(join(tmpdir(), 'panes-settings-'))
mock.module('electron', () => ({ app: { getPath: () => dir } }))
const { sanitize } = await import('./settings')

afterAll(() => rmSync(dir, { recursive: true, force: true }))

describe('paneHeadsOnHover', () => {
  test('is on by default', () => {
    expect(DEFAULT_SETTINGS.paneHeadsOnHover).toBe(true)
  })

  test('a boolean is kept', () => {
    expect(sanitize({ paneHeadsOnHover: false }).paneHeadsOnHover).toBe(false)
    expect(sanitize({ paneHeadsOnHover: true }).paneHeadsOnHover).toBe(true)
  })

  test('anything else is dropped', () => {
    for (const v of ['false', 0, 1, null, {}, []]) {
      const out = sanitize({ paneHeadsOnHover: v as unknown as boolean })
      expect('paneHeadsOnHover' in out).toBe(false)
    }
  })
})
