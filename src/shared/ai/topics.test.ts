import { describe, expect, test } from 'bun:test'
import { hostClusters } from './canvas/geometry'
import { averageLinkage, topicClusters, type TopicTab } from './topics'

// A realistic mixed window: five topics spread over many sites, a few same-site tabs on unrelated things, and loners.
const RAW: Array<[topic: string, url: string, title: string]> = [
  ['rust', 'https://tokio.rs/tokio/tutorial', 'Tutorial | Tokio - An asynchronous Rust runtime'],
  [
    'rust',
    'https://doc.rust-lang.org/book/ch17-00-async-await.html',
    'Async and Await - The Rust Programming Language'
  ],
  [
    'rust',
    'https://stackoverflow.com/questions/52521201/how-do-i-synchronously-return-a-value-calculated-in-an-asynchronous-future',
    'rust - How do I synchronously return a value calculated in an asynchronous Future? - Stack Overflow'
  ],
  [
    'rust',
    'https://github.com/tokio-rs/tokio',
    'GitHub - tokio-rs/tokio: A runtime for writing reliable asynchronous applications with Rust'
  ],
  [
    'rust',
    'https://www.reddit.com/r/rust/comments/abc123/async_rust_is_hard/',
    'Async Rust is hard, but worth it : r/rust'
  ],
  ['rust', 'https://docs.rs/tokio/latest/tokio/', 'tokio - Rust'],
  ['rust', 'https://www.google.com/search?q=rust+async+trait', 'rust async trait - Google Search'],

  [
    'lisbon',
    'https://www.booking.com/city/pt/lisbon.html',
    'The 10 best hotels in Lisbon, Portugal | Booking.com'
  ],
  [
    'lisbon',
    'https://www.airbnb.com/lisbon-portugal/stays',
    'Lisbon Vacation Rentals & Homes - Portugal | Airbnb'
  ],
  [
    'lisbon',
    'https://www.tripadvisor.com/Attractions-g189158-Lisbon.html',
    'THE 15 BEST Things to Do in Lisbon - 2026 (with Photos) - Tripadvisor'
  ],
  ['lisbon', 'https://en.wikipedia.org/wiki/Lisbon', 'Lisbon - Wikipedia'],
  [
    'lisbon',
    'https://www.flytap.com/en-us/flights/flights-to-lisbon',
    'Cheap flights to Lisbon | TAP Air Portugal'
  ],
  [
    'lisbon',
    'https://www.lonelyplanet.com/portugal/lisbon',
    'Lisbon travel - Lonely Planet | Portugal, Europe'
  ],

  [
    'sourdough',
    'https://www.kingarthurbaking.com/recipes/classic-sourdough-bread-recipe',
    'Classic Sourdough Bread Recipe | King Arthur Baking'
  ],
  [
    'sourdough',
    'https://www.reddit.com/r/Sourdough/comments/xyz789/my_starter_wont_rise/',
    'My starter won’t rise, what am I doing wrong? : r/Sourdough'
  ],
  [
    'sourdough',
    'https://www.youtube.com/watch?v=sourdough1',
    'How to Make Sourdough Bread at Home - YouTube'
  ],
  [
    'sourdough',
    'https://www.seriouseats.com/how-to-make-sourdough-starter',
    'How to Make a Sourdough Starter'
  ],
  ['sourdough', 'https://en.wikipedia.org/wiki/Sourdough', 'Sourdough - Wikipedia'],

  [
    'keyboard',
    'https://www.amazon.com/Keychron-Mechanical-Keyboard-Wireless/dp/B07QBPDWLS',
    'Amazon.com: Keychron K2 Wireless Mechanical Keyboard : Electronics'
  ],
  ['keyboard', 'https://www.reddit.com/r/MechanicalKeyboards/', 'r/MechanicalKeyboards'],
  [
    'keyboard',
    'https://www.keychron.com/products/keychron-q1-pro',
    'Keychron Q1 Pro QMK/VIA Wireless Custom Mechanical Keyboard'
  ],
  [
    'keyboard',
    'https://www.rtings.com/keyboard/reviews/best/mechanical',
    'The 6 Best Mechanical Keyboards of 2026 - RTINGS.com'
  ],
  [
    'keyboard',
    'https://www.youtube.com/watch?v=kbd1',
    'Keychron Q1 Pro review: the best mechanical keyboard? - YouTube'
  ],

  ['react', 'https://react.dev/reference/react/useEffect', 'useEffect – React'],
  [
    'react',
    'https://react.dev/learn/synchronizing-with-effects',
    'Synchronizing with Effects – React'
  ],
  [
    'react',
    'https://stackoverflow.com/questions/53120972/how-to-call-loading-function-with-react-useeffect-only-once',
    'javascript - How to call loading function with React useEffect only once - Stack Overflow'
  ],
  [
    'react',
    'https://github.com/facebook/react/issues/24502',
    'useEffect runs twice in development with StrictMode · Issue #24502 · facebook/react'
  ],
  [
    'react',
    'https://nextjs.org/docs/app/building-your-application/data-fetching',
    'Data Fetching: Fetching Data | Next.js'
  ],

  [
    'tax',
    'https://www.irs.gov/forms-pubs/about-form-1040',
    'About Form 1040, U.S. Individual Income Tax Return | Internal Revenue Service'
  ],
  [
    'tax',
    'https://turbotax.intuit.com/',
    'TurboTax® Official Site: File Taxes Online, Tax Return App'
  ],
  [
    'tax',
    'https://www.reddit.com/r/personalfinance/comments/tax111/first_time_filing_taxes/',
    'First time filing taxes, what do I need? : r/personalfinance'
  ],
  [
    'tax',
    'https://www.nerdwallet.com/article/taxes/tax-deductions-tax-breaks',
    '20 Popular Tax Deductions and Tax Breaks for 2026 - NerdWallet'
  ],

  [
    'music',
    'https://www.youtube.com/watch?v=m1',
    'Daft Punk - Something About Us (Official Video) - YouTube'
  ],
  ['music', 'https://www.youtube.com/watch?v=m2', 'Radiohead - Weird Fishes/Arpeggi - YouTube'],

  ['solo', 'https://mail.google.com/mail/u/0/#inbox', 'Inbox (3) - me@example.com - Gmail'],
  [
    'solo',
    'https://calendar.google.com/calendar/u/0/r',
    'Google Calendar - Week of December 1, 2026'
  ],
  ['solo', 'https://www.netflix.com/browse', 'Home - Netflix'],
  ['solo', 'https://weather.com/weather/today/l/Karachi', 'Karachi Weather Today'],
  ['solo', 'https://news.ycombinator.com/', 'Hacker News'],
  ['solo', 'https://www.figma.com/files/recent', 'Recents – Figma']
]

const TABS: TopicTab[] = RAW.map(([, url, title], id) => ({ id, url, title, private: false }))
const topicOf = (id: number): string => RAW[id][0]
const idsOf = (topic: string): number[] => RAW.flatMap(([t], i) => (t === topic ? [i] : []))

/** The group holding most of `topic`'s tabs, and how many of them it holds. */
function home(
  groups: ReturnType<typeof topicClusters>,
  topic: string
): { name: string; ids: number[]; hit: number } {
  const want = new Set(idsOf(topic))
  const best = groups
    .map((g) => ({ ...g, hit: g.ids.filter((i) => want.has(i)).length }))
    .sort((a, b) => b.hit - a.hit)[0]
  return best
}

describe('topicClusters on a mixed window', () => {
  const groups = topicClusters(TABS)

  test.each([
    ['rust', /rust|async|tokio/i],
    ['lisbon', /lisbon/i],
    ['sourdough', /sourdough/i],
    ['keyboard', /keyboard|mechanical|keychron/i],
    ['react', /react|useeffect/i],
    ['tax', /tax/i]
  ])('%s tabs share one well-named section', (topic, name) => {
    const g = home(groups, topic)
    const all = idsOf(topic).length
    // every tab of the topic, or all but one (a title that shares no word with the rest, as Next.js data fetching with React)
    expect(g.hit).toBeGreaterThanOrEqual(all >= 4 ? all - 1 : all)
    // and hardly anything else
    expect(g.ids.length - g.hit).toBeLessThanOrEqual(1)
    expect(g.name).toMatch(name)
  })

  test('no section mixes two topics', () => {
    for (const g of groups) {
      const topics = new Set(g.ids.map(topicOf))
      topics.delete('solo')
      expect(topics.size).toBeLessThanOrEqual(1)
    }
  })

  test('unrelated tabs on one site still share a section, named after it', () => {
    const music = home(groups, 'music')
    expect(music.hit).toBe(2)
    expect(music.name).toBe('Youtube')
  })

  test('loners stay out of every section', () => {
    const grouped = new Set(groups.flatMap((g) => g.ids))
    expect(idsOf('solo').filter((i) => grouped.has(i)).length).toBeLessThanOrEqual(1)
  })

  test('better than grouping by site', () => {
    // the share of topic tabs that end up beside a tab of their own topic
    const score = (gs: ReturnType<typeof topicClusters>): number => {
      const topical = TABS.filter((t) => topicOf(t.id) !== 'solo')
      return (
        topical.filter((t) =>
          gs.some(
            (g) =>
              g.ids.includes(t.id) && g.ids.some((o) => o !== t.id && topicOf(o) === topicOf(t.id))
          )
        ).length / topical.length
      )
    }
    expect(score(groups)).toBeGreaterThan(0.9)
    expect(score(hostClusters(TABS))).toBeLessThan(0.3)
  })

  test('deterministic, and private tabs are never read', () => {
    expect(topicClusters(TABS)).toEqual(groups)
    const priv = TABS.map((t) => (topicOf(t.id) === 'lisbon' ? { ...t, private: true } : t))
    const ids = new Set(topicClusters(priv).flatMap((g) => g.ids))
    for (const i of idsOf('lisbon')) expect(ids.has(i)).toBe(false)
  })
})

describe('topicClusters edge cases', () => {
  test('nothing, one tab, and pages with no words', () => {
    expect(topicClusters([])).toEqual([])
    expect(topicClusters([TABS[0]])).toEqual([])
    const bare = [
      { id: 1, url: 'https://a.com/1', title: '', private: false },
      { id: 2, url: 'https://b.com/2', title: '', private: false }
    ]
    expect(topicClusters(bare)).toEqual([])
  })

  test('non-web tabs are left out', () => {
    const t = [
      { id: 1, url: 'panes://settings', title: 'Settings rust', private: false },
      { id: 2, url: 'file:///c/rust.txt', title: 'rust', private: false }
    ]
    expect(topicClusters(t)).toEqual([])
  })

  test('1000 tabs cluster quickly', () => {
    const many: TopicTab[] = Array.from({ length: 1000 }, (_, i) => {
      const [, url, title] = RAW[i % RAW.length]
      return { id: i, url: `${url}${url.includes('?') ? '&' : '?'}n=${i}`, title, private: false }
    })
    const t0 = performance.now()
    const gs = topicClusters(many)
    const ms = performance.now() - t0
    expect(gs.length).toBeGreaterThan(5)
    expect(ms).toBeLessThan(400)
  })
})

describe('averageLinkage', () => {
  const matrix = (rows: number[][]): Float32Array => Float32Array.from(rows.flat())

  test('joins close pairs and stops at the threshold', () => {
    const sim = matrix([
      [1, 0.9, 0.1, 0],
      [0.9, 1, 0.1, 0],
      [0.1, 0.1, 1, 0.8],
      [0, 0, 0.8, 1]
    ])
    expect(averageLinkage(sim, 4, 0.5)).toEqual([
      [0, 1],
      [2, 3]
    ])
  })

  test('uses the average link, not the closest', () => {
    // 2 is close to 0 but not to 1: once 0 and 1 merge, 2 averages 0.45 against them
    const sim = matrix([
      [1, 0.9, 0.8],
      [0.9, 1, 0.1],
      [0.8, 0.1, 1]
    ])
    expect(averageLinkage(sim, 3, 0.5)).toEqual([[0, 1]])
    expect(
      averageLinkage(
        matrix([
          [1, 0.9, 0.8],
          [0.9, 1, 0.1],
          [0.8, 0.1, 1]
        ]),
        3,
        0.4
      )
    ).toEqual([[0, 1, 2]])
  })

  test('minSize', () => {
    const sim = matrix([
      [1, 0.9, 0],
      [0.9, 1, 0],
      [0, 0, 1]
    ])
    expect(averageLinkage(sim, 3, 0.5, 3)).toEqual([])
  })
})
