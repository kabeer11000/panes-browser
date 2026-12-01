import { describe, expect, test } from 'bun:test'
import { copyKeys, offlineBanner, offlineFailure } from './offlineCopies'

describe('offlineFailure', () => {
  test('no network, or names not resolving', () => {
    expect(offlineFailure('ERR_INTERNET_DISCONNECTED')).toBe(true)
    expect(offlineFailure('ERR_NETWORK_CHANGED')).toBe(true)
    expect(offlineFailure('ERR_NAME_NOT_RESOLVED')).toBe(true)
    expect(offlineFailure('ERR_NAME_RESOLUTION_FAILED')).toBe(true)
  })
  test("the site's own failures keep their error page", () => {
    expect(offlineFailure('ERR_CONNECTION_REFUSED')).toBe(false)
    expect(offlineFailure('ERR_CERT_AUTHORITY_INVALID')).toBe(false)
    expect(offlineFailure('ERR_BLOCKED_BY_CLIENT')).toBe(false)
    expect(offlineFailure('ERR_TIMED_OUT')).toBe(false)
    expect(offlineFailure('PAGE_CRASHED')).toBe(false)
    expect(offlineFailure('')).toBe(false)
  })
})

describe('offlineBanner', () => {
  const now = new Date(2026, 11, 1, 17, 30).getTime()
  test('saved today: the time only', () => {
    expect(offlineBanner(new Date(2026, 11, 1, 15, 5).getTime(), now)).toBe(
      'Offline, saved at 3:05 pm'
    )
    expect(offlineBanner(new Date(2026, 11, 1, 0, 0).getTime(), now)).toBe(
      'Offline, saved at 12:00 am'
    )
    expect(offlineBanner(new Date(2026, 11, 1, 12, 9).getTime(), now)).toBe(
      'Offline, saved at 12:09 pm'
    )
  })
  test('another day: the day too', () => {
    expect(offlineBanner(new Date(2026, 10, 28, 9, 41).getTime(), now)).toBe(
      'Offline, saved 28 Nov at 9:41 am'
    )
  })
  test('another year: the year too', () => {
    expect(offlineBanner(new Date(2025, 0, 3, 23, 59).getTime(), now)).toBe(
      'Offline, saved 3 Jan 2025 at 11:59 pm'
    )
  })
})

describe('copyKeys', () => {
  test('the address, then without its fragment', () => {
    expect(copyKeys('https://a.org/p')).toEqual(['https://a.org/p'])
    expect(copyKeys('https://a.org/p#s')).toEqual(['https://a.org/p#s', 'https://a.org/p'])
  })
})
