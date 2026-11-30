import { memo, useEffect, useRef, useState } from 'react'
import type { PDFDocumentProxy } from 'pdfjs-dist'
import { parseMarkdown, type Block, type Inline } from '@shared/ai/markdown'
import type { CanvasReaderDoc } from '@shared/ai/canvasItems'
import { openPdf, pinPdf, reloadPdf, unpinPdf } from './pdf'
import { SiteIcon } from '@renderer/components/SiteIcon'
import type { CardModel } from './model'

// ---- answer text ----

function Inlines({
  nodes,
  onLink
}: {
  nodes: Inline[]
  onLink: (href: string) => void
}): React.JSX.Element {
  return (
    <>
      {nodes.map((n, i) => {
        if (n.t === 'text') return n.text
        if (n.t === 'code') return <code key={i}>{n.text}</code>
        if (n.t === 'strong')
          return (
            <strong key={i}>
              <Inlines nodes={n.children} onLink={onLink} />
            </strong>
          )
        if (n.t === 'em')
          return (
            <em key={i}>
              <Inlines nodes={n.children} onLink={onLink} />
            </em>
          )
        if (n.t === 'u')
          return (
            <u key={i}>
              <Inlines nodes={n.children} onLink={onLink} />
            </u>
          )
        if (n.t === 's')
          return (
            <s key={i}>
              <Inlines nodes={n.children} onLink={onLink} />
            </s>
          )
        return (
          <a
            key={i}
            href={n.href}
            title={n.href}
            onClick={(e) => {
              e.preventDefault()
              onLink(n.href)
            }}
          >
            <Inlines nodes={n.children} onLink={onLink} />
          </a>
        )
      })}
    </>
  )
}

function BlockView({ b, onLink }: { b: Block; onLink: (href: string) => void }): React.JSX.Element {
  switch (b.t) {
    case 'p':
      return (
        <p>
          <Inlines nodes={b.children} onLink={onLink} />
        </p>
      )
    case 'h':
      return (
        <h4>
          <Inlines nodes={b.children} onLink={onLink} />
        </h4>
      )
    case 'quote':
      return (
        <blockquote>
          <Inlines nodes={b.children} onLink={onLink} />
        </blockquote>
      )
    case 'list': {
      const L = b.ordered ? 'ol' : 'ul'
      return (
        <L>
          {b.items.map((it, i) => (
            <li key={i}>
              <Inlines nodes={it} onLink={onLink} />
            </li>
          ))}
        </L>
      )
    }
    case 'code':
      return (
        <pre>
          <code>{b.text}</code>
        </pre>
      )
  }
}

/** A note: its Markdown as it reads, and a way to edit it (kept as the person types). */
export function NoteBody({
  text,
  onText,
  onLink
}: {
  text: string
  onText: (t: string) => void
  onLink: (href: string) => void
}): React.JSX.Element {
  const [editing, setEditing] = useState(false)
  return (
    <>
      <div style={{ marginBottom: 10 }}>
        <button type="button" className="cv-pill small" onClick={() => setEditing((e) => !e)}>
          {editing ? 'Done' : 'Edit'}
        </button>
      </div>
      {editing ? (
        <textarea
          className="cv-note-edit"
          style={{ minHeight: 280 }}
          defaultValue={text}
          maxLength={6000}
          aria-label="Note text"
          autoFocus
          onKeyDown={(e) => e.stopPropagation()}
          onChange={(e) => onText(e.currentTarget.value)}
        />
      ) : (
        <AnswerText text={text} onLink={onLink} />
      )}
    </>
  )
}

/** An answer in Markdown as elements: links open as cards on the board, never as navigation. */
export const AnswerText = memo(function AnswerText({
  text,
  onLink
}: {
  text: string
  onLink: (href: string) => void
}): React.JSX.Element {
  return (
    <div className="cv-md">
      {parseMarkdown(text).map((b, i) => (
        <BlockView key={i} b={b} onLink={onLink} />
      ))}
    </div>
  )
})

const Glyph = ({ d }: { d: string }): React.JSX.Element => (
  <svg
    width={16}
    height={16}
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.4"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d={d} />
  </svg>
)
export const LinkGlyph = (): React.JSX.Element => (
  <Glyph d="M6.6 9.4 9.4 6.6M7.2 4.6l1-1a2.6 2.6 0 0 1 3.7 3.7l-1 1M8.8 11.4l-1 1a2.6 2.6 0 0 1-3.7-3.7l1-1" />
)
export const CheckGlyph = (): React.JSX.Element => <Glyph d="m3.4 8.4 3 3 6.2-6.6" />

// ---- reader view ----

/** A card's kept text as a document to read: one paragraph per blank-line block. */
function storedDoc(text: string | undefined): CanvasReaderDoc | null {
  const blocks = (text ?? '')
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => ({ t: 'p' as const, text: p }))
  return blocks.length ? { title: '', site: '', blocks } : null
}

export function ReaderView({
  tab,
  url,
  stored,
  onEmpty
}: {
  tab?: number
  url?: string
  /** The text kept with the card when it was put on the board: read from it when the page cannot be reached. */
  stored?: string
  onEmpty: () => void
}): React.JSX.Element {
  const [doc, setDoc] = useState<CanvasReaderDoc | null | 'loading'>('loading')
  const [saved, setSaved] = useState(false)
  useEffect(() => {
    let dead = false
    const kept = storedDoc(stored)
    // offline: straight to the saved copy, no wait for a load that cannot work
    const read = navigator.onLine ? window.api.canvas.reader({ tab, url }) : Promise.resolve(null)
    void read.then((d) => {
      if (dead) return
      const use = d ?? kept
      setSaved(!d && !!kept)
      setDoc(use)
      if (!use || use.blocks.filter((b) => b.t === 'p').length < 2) onEmpty()
    })
    return () => {
      dead = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, url])
  if (doc === 'loading') {
    return (
      <div className="cv-reader loading" aria-busy="true">
        <div className="cv-shimmer line w60" />
        <div className="cv-shimmer line" />
        <div className="cv-shimmer line" />
        <div className="cv-shimmer line w80" />
      </div>
    )
  }
  if (!doc)
    return (
      <p className="cv-note-empty pad">
        This page has no article to show. Open it live to see it as it is.
      </p>
    )
  return (
    <article className="cv-reader">
      {saved && <p className="cv-saved">Saved copy. The page could not be reached.</p>}
      {doc.blocks.map((b, i) =>
        b.t === 'img' ? (
          <img key={i} src={b.src} alt={b.alt} loading="lazy" decoding="async" draggable={false} />
        ) : b.t === 'h' ? (
          <h4 key={i}>{b.text}</h4>
        ) : b.t === 'q' ? (
          <blockquote key={i}>{b.text}</blockquote>
        ) : b.t === 'li' ? (
          <p key={i} className="li">
            {b.text}
          </p>
        ) : (
          <p key={i}>{b.text}</p>
        )
      )}
    </article>
  )
}

// ---- picture viewer ----

export function ImageViewer({ src }: { src: string }): React.JSX.Element {
  const box = useRef<HTMLDivElement>(null)
  const img = useRef<HTMLImageElement>(null)
  const view = useRef({ x: 0, y: 0, k: 1 })
  const apply = (): void => {
    const v = view.current
    if (img.current)
      img.current.style.transform = `translate3d(${v.x}px, ${v.y}px, 0) scale(${v.k})`
  }
  useEffect(() => {
    const el = box.current
    if (!el) return
    const wheel = (e: WheelEvent): void => {
      e.preventDefault()
      e.stopPropagation()
      const r = el.getBoundingClientRect()
      const cx = e.clientX - r.left - r.width / 2
      const cy = e.clientY - r.top - r.height / 2
      const v = view.current
      const k = Math.min(
        8,
        Math.max(1, v.k * Math.exp(-Math.max(-40, Math.min(40, e.deltaY)) * 0.0095))
      )
      const f = k / v.k
      view.current =
        k === 1 ? { x: 0, y: 0, k } : { k, x: cx - (cx - v.x) * f, y: cy - (cy - v.y) * f }
      apply()
    }
    let drag: { x: number; y: number } | null = null
    const down = (e: PointerEvent): void => {
      if (view.current.k === 1) return
      drag = { x: e.clientX, y: e.clientY }
      el.setPointerCapture(e.pointerId)
    }
    const move = (e: PointerEvent): void => {
      if (!drag) return
      view.current.x += e.clientX - drag.x
      view.current.y += e.clientY - drag.y
      drag = { x: e.clientX, y: e.clientY }
      apply()
    }
    const up = (): void => {
      drag = null
    }
    el.addEventListener('wheel', wheel, { passive: false })
    el.addEventListener('pointerdown', down)
    el.addEventListener('pointermove', move)
    el.addEventListener('pointerup', up)
    return () => {
      el.removeEventListener('wheel', wheel)
      el.removeEventListener('pointerdown', down)
      el.removeEventListener('pointermove', move)
      el.removeEventListener('pointerup', up)
    }
  }, [])
  return (
    <div
      className="cv-viewer"
      ref={box}
      onDoubleClick={() => {
        view.current = view.current.k === 1 ? { x: 0, y: 0, k: 2.5 } : { x: 0, y: 0, k: 1 }
        apply()
      }}
    >
      <img ref={img} src={src} alt="" decoding="async" draggable={false} />
      <span className="cv-viewer-hint">Scroll to zoom, double-click for 250%</span>
    </div>
  )
}

// ---- PDF reader ----

function PdfPage({
  doc,
  num,
  width,
  root,
  aspect
}: {
  doc: PDFDocumentProxy
  num: number
  width: number
  root: HTMLElement | null
  aspect: number
}): React.JSX.Element {
  const box = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const [near, setNear] = useState(num <= 2)
  const [own, setOwn] = useState(aspect)
  useEffect(() => {
    if (!root || !box.current) return
    const io = new IntersectionObserver(([e]) => setNear(e.isIntersecting), {
      root,
      rootMargin: '700px 0px'
    })
    io.observe(box.current)
    return () => io.disconnect()
  }, [root])
  useEffect(() => {
    const c = canvas.current
    if (!c) return
    if (!near) {
      c.width = c.height = 0 // a page far from the reader gives its pixels back
      return
    }
    let dead = false
    let task: { cancel: () => void; promise: Promise<unknown> } | null = null
    void doc.getPage(num).then(
      (page) => {
        if (dead) return
        const base = page.getViewport({ scale: 1 })
        setOwn(base.width / base.height)
        const viewport = page.getViewport({
          scale: (width / base.width) * Math.min(2, window.devicePixelRatio || 1)
        })
        c.width = Math.floor(viewport.width)
        c.height = Math.floor(viewport.height)
        task = page.render({ canvas: c, viewport })
        task.promise.catch(() => undefined)
      },
      () => undefined
    )
    return () => {
      dead = true
      task?.cancel()
    }
  }, [doc, num, near, width])
  return (
    <div className="cv-pg" ref={box} style={{ width, height: width / own }} data-page={num}>
      <canvas ref={canvas} style={{ width: '100%', height: '100%' }} />
    </div>
  )
}

export function PdfReader({
  src,
  width,
  reloadKey = 0
}: {
  src: { url?: string; file?: string }
  width: number
  /** Bumped to read the document again (its tab reloaded, or Reload). */
  reloadKey?: number
}): React.JSX.Element {
  const [doc, setDoc] = useState<PDFDocumentProxy | null | 'loading'>('loading')
  const [aspect, setAspect] = useState(0.707)
  const [zoom, setZoom] = useState(1)
  const [root, setRoot] = useState<HTMLDivElement | null>(null)
  const stack = useRef<HTMLDivElement>(null)
  const [page, setPage] = useState(1)
  const zoomRef = useRef(1)
  useEffect(() => {
    pinPdf(src)
    return () => unpinPdf(src)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [src.url, src.file])
  useEffect(() => {
    let dead = false
    if (reloadKey > 0) reloadPdf(src)
    void openPdf(src).then(async (d) => {
      if (dead) return
      if (d) {
        const p = await d.getPage(1)
        const v = p.getViewport({ scale: 1 })
        setAspect(v.width / v.height)
      }
      setDoc(d)
    })
    return () => {
      dead = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [src.url, src.file, reloadKey])
  // zoom: the pages scale with a transform at once (soft), and are drawn again at the new size once the wheel rests
  useEffect(() => {
    if (!root) return
    let preview = 1
    let timer = 0
    const wheel = (e: WheelEvent): void => {
      if (!e.ctrlKey && !e.metaKey) return
      e.preventDefault()
      e.stopPropagation()
      preview = Math.min(
        3,
        Math.max(0.5, preview * Math.exp(-Math.max(-40, Math.min(40, e.deltaY)) * 0.0095))
      )
      if (stack.current) stack.current.style.transform = `scale(${preview})`
      window.clearTimeout(timer)
      timer = window.setTimeout(() => {
        const next = Math.min(3, Math.max(0.5, zoomRef.current * preview))
        preview = 1
        if (stack.current) stack.current.style.transform = ''
        zoomRef.current = next
        setZoom(next)
      }, 220)
    }
    const scroll = (): void => {
      const w = (width * zoomRef.current) / aspect + 16
      setPage(Math.max(1, Math.round(root.scrollTop / w) + 1))
    }
    root.addEventListener('wheel', wheel, { passive: false })
    root.addEventListener('scroll', scroll, { passive: true })
    return () => {
      window.clearTimeout(timer)
      root.removeEventListener('wheel', wheel)
      root.removeEventListener('scroll', scroll)
    }
  }, [root, width, aspect])
  if (doc === 'loading')
    return (
      <div className="cv-pdf-loading">
        <div className="cv-shimmer" />
      </div>
    )
  if (!doc) return <p className="cv-note-empty pad">This PDF could not be opened.</p>
  return (
    <div className="cv-pdf-reader" ref={setRoot} tabIndex={0} aria-label="PDF pages">
      <div className="cv-pdf-stack" ref={stack} style={{ width: width * zoom }}>
        {Array.from({ length: doc.numPages }, (_, i) => (
          <PdfPage
            key={`${i}:${zoom}`}
            doc={doc}
            num={i + 1}
            width={width * zoom}
            root={root}
            aspect={aspect}
          />
        ))}
      </div>
      <div className="cv-pdf-tools" role="toolbar" aria-label="PDF">
        <button
          type="button"
          aria-label="Zoom out"
          onClick={() => {
            const z = Math.max(0.5, Math.round((zoomRef.current - 0.25) * 4) / 4)
            zoomRef.current = z
            setZoom(z)
          }}
        >
          -
        </button>
        <span className="cv-pdf-zoom">{Math.round(zoom * 100)}%</span>
        <button
          type="button"
          aria-label="Zoom in"
          onClick={() => {
            const z = Math.min(3, Math.round((zoomRef.current + 0.25) * 4) / 4)
            zoomRef.current = z
            setZoom(z)
          }}
        >
          +
        </button>
        <span className="cv-pdf-sep" aria-hidden="true" />
        <span aria-live="polite">
          {page} / {doc.numPages}
        </span>
      </div>
    </div>
  )
}

/**
 * A site's icon in the header, decoded with the frame it first shows in: the header is made anew when another card
 * takes the preview's place, and an icon decoded a frame late would blink.
 */
export function HeadIcon({ m }: { m: Pick<CardModel, 'favicon'> }): React.JSX.Element {
  return <SiteIcon src={m.favicon} decoding="sync" />
}
