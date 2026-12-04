import {
  clipboard,
  ClipboardItem,
  net,
  WebContentsView,
  type BrowserWindow,
  type NativeImage,
  type Rectangle,
  type WebContents
} from 'electron'
import { randomBytes } from 'crypto'
import {
  boxOf,
  boxPolygon,
  isTap,
  LENS_UPLOAD,
  multipartFile,
  REGION_TEXT_MAX,
  regionTextInPage,
  scalePts,
  cleanPts,
  INK_MAX,
  type Box,
  type Pt
} from '@shared/circle'
import { raiseViews } from './chromeTheme'
import { hideInPage, UNDO_MS } from '@shared/circleHide'
import type { TabKind } from '@shared/tabkind'

const LENS_TIMEOUT_MS = 20_000
/** Started with the page out of sight for a moment (the command bar closing over it): wait this long for it. */
const TARGET_WAIT_MS = 600
const TARGET_POLL_MS = 40

/** A world of our own in the page: the page's scripts cannot see or change what reads its text. */
const WORLD = 1207

interface Target {
  wc: WebContents
  /** Where the page's view sits in the window. */
  bounds: Rectangle
  kind: TabKind
}

interface Deps {
  win: BrowserWindow
  /** The page on screen (the canvas preview's when it is open), or null. */
  target: () => Target | null
  /** Open a new tab next to this one: an address, or words to search for; of the circled page's kind. */
  open: (input: string, kind: TabKind) => void
  /** Open the chat panel with this in its box. */
  ask: (text: string) => void
  /** AI is on (else the bar has no Ask). */
  aiOn: () => boolean
}

type Action = 'copy' | 'search' | 'lens' | 'ask' | 'hide'
type Offer = { action: Action } | { pts: Pt[] } | null

// The overlay: a page of its own (no bundle, no preload), driven from here with executeJavaScript. Each call that
// waits for the person returns a promise that settles when they act; Esc settles it with null.
const PAGE = `<!doctype html><meta charset="utf-8"><style>
:root{color-scheme:dark;--a:#7aa2ff;--b:#c77dff;--c:#ff7eb6;--d:#ffd166}
html,body{margin:0;height:100%;overflow:hidden;cursor:crosshair;user-select:none;
  font:13px/1.35 system-ui,'Segoe UI',sans-serif;color:#fff}
#shot{position:absolute;inset:0;width:100%;height:100%;object-fit:fill}
#dim{position:absolute;inset:0;background:rgb(8 8 14/.38);transition:background .25s}
body.picked #dim{background:transparent}
svg{position:absolute;inset:0;width:100%;height:100%;overflow:visible}
#veil{fill:rgb(8 8 14/.5);opacity:0;transition:opacity .25s}
body.picked #veil{opacity:1}
#stroke,#glow{fill:none;stroke:url(#g);stroke-linecap:round;stroke-linejoin:round;transition:opacity .2s}
#stroke{stroke-width:3.5}
/* the glow: a wide faint stroke under the ink, not a filter (a filter re-rasterised the whole stroke every frame) */
#glow{stroke-width:16;stroke-opacity:.22}
body.picked #stroke{fill:rgb(255 255 255/.04)}
body.lifted #stroke,body.lifted #glow{opacity:0}
/* what was caught: a ring that springs from the loop onto it, and the page under it lifted a little */
#lift{position:absolute;display:none;overflow:hidden;border-radius:12px;pointer-events:none;
  box-shadow:0 18px 50px rgb(0 0 0/.45),0 2px 8px rgb(0 0 0/.3)}
#lift img{position:absolute;left:0;top:0}
#ring{position:absolute;display:none;pointer-events:none;border-radius:13px;padding:2px;
  background:linear-gradient(120deg,var(--a),var(--b),var(--c),var(--d));
  -webkit-mask:linear-gradient(#000 0 0) content-box,linear-gradient(#000 0 0);-webkit-mask-composite:xor;mask-composite:exclude;
  filter:drop-shadow(0 0 10px rgb(199 125 255/.55))}
#edge{position:absolute;inset:0;pointer-events:none;border-radius:2px;padding:3px;
  background:conic-gradient(from var(--r,0deg),var(--a),var(--b),var(--c),var(--d),var(--a));
  -webkit-mask:linear-gradient(#000 0 0) content-box,linear-gradient(#000 0 0);-webkit-mask-composite:xor;mask-composite:exclude;
  opacity:.9}
body.on #edge{animation:spin 2.4s linear infinite,fade .5s ease-out both}
body.picked #edge{opacity:0;transition:opacity .3s}
@property --r{syntax:'<angle>';inherits:false;initial-value:0deg}
@keyframes spin{to{--r:360deg}}
@keyframes fade{from{opacity:0}}
#hint{position:absolute;left:50%;top:16px;translate:-50% 0;padding:8px 14px;border-radius:999px;
  background:rgb(20 20 28/.86);box-shadow:0 6px 24px rgb(0 0 0/.35),inset 0 0 0 1px rgb(255 255 255/.12);
  pointer-events:none;white-space:nowrap}
body.on #hint{animation:drop .35s cubic-bezier(.2,1.2,.3,1) both}
body.inking #hint{display:none}
body.inking:not(.picked) #dim{background:rgb(8 8 14/.14)}
body.picked #hint{opacity:0;transition:opacity .2s}
@keyframes drop{from{opacity:0;translate:-50% -10px}}
#scan{position:absolute;pointer-events:none;border-radius:10px;overflow:hidden;display:none}
#scan::after{content:'';position:absolute;inset:0;
  background:linear-gradient(100deg,transparent 30%,rgb(255 255 255/.28) 50%,transparent 70%);
  background-size:250% 100%;animation:sweep 1s linear infinite}
@keyframes sweep{from{background-position:120% 0}to{background-position:-120% 0}}
#bar{position:absolute;display:none;width:min(420px,calc(100% - 24px));padding:10px;border-radius:14px;
  background:rgb(22 22 30/.97);box-shadow:0 12px 40px rgb(0 0 0/.45),inset 0 0 0 1px rgb(255 255 255/.12);
  cursor:default}
#text{max-height:3.9em;overflow:hidden;color:rgb(255 255 255/.82);margin:0 2px 10px;white-space:pre-wrap;
  display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical}
#text:empty{display:none}
#acts{display:flex;gap:6px;flex-wrap:wrap}
button{font:inherit;color:#fff;border:0;border-radius:9px;padding:7px 12px;cursor:pointer;
  background:rgb(255 255 255/.09);box-shadow:inset 0 0 0 1px rgb(255 255 255/.1);transition:background .12s}
button:hover,button:focus-visible{background:rgb(255 255 255/.18);outline:none}
button.main{background:linear-gradient(120deg,var(--a),var(--b));box-shadow:none}
button.main:hover,button.main:focus-visible{filter:brightness(1.12)}
button[hidden]{display:none}
#x{margin-left:auto;padding:7px 10px}
#toast{position:absolute;left:50%;bottom:28px;translate:-50% 0;padding:8px 14px;border-radius:999px;
  background:rgb(20 20 28/.92);display:none;animation:drop .25s ease-out both}
@media (prefers-reduced-motion:reduce){*{animation:none!important;transition:none!important}}
</style>
<img id="shot" alt=""><div id="dim"></div>
<svg><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
<stop offset="0" stop-color="#7aa2ff"/><stop offset=".35" stop-color="#c77dff"/><stop offset=".7" stop-color="#ff7eb6"/><stop offset="1" stop-color="#ffd166"/>
<animateTransform attributeName="gradientTransform" type="rotate" from="0 .5 .5" to="360 .5 .5" dur="3s" repeatCount="indefinite"/>
</linearGradient><mask id="m"><rect width="100%" height="100%" fill="#fff"/><path id="hole" fill="#000"/></mask></defs>
<rect id="veil" width="100%" height="100%" mask="url(#m)"/><path id="glow"/><path id="stroke"/></svg>
<div id="lift"><img alt=""></div><div id="ring"></div>
<div id="edge"></div><div id="hint">Circle, scribble or tap anything &middot; Esc to close</div>
<div id="scan"></div>
<div id="bar" role="dialog" aria-label="Circle to search"><div id="text"></div><div id="acts">
<button class="main" data-a="search">Search</button><button data-a="lens">Search image</button>
<button data-a="copy">Copy</button><button data-a="hide">Hide</button><button data-a="ask">Ask AI</button>
<button id="x" data-a="close" aria-label="Close">&#x2715;</button></div></div>
<div id="toast"></div>
<script>
const $=(id)=>document.getElementById(id)
let pts=[],drawing=false,waiter=null,pd='',loopBox=null
const reduce=matchMedia('(prefers-reduced-motion: reduce)').matches
const SPRING='cubic-bezier(.2,1.15,.3,1)'
const f=(q)=>q.x.toFixed(1)+' '+q.y.toFixed(1)
const d=(p,close)=>p.length?'M'+p.map(f).join('L')+(close?'Z':''):''
// the ink, built a point at a time (rebuilt whole each move, a long stroke cost more every frame): curves through
// the midpoints, so it is smooth however the pointer jerked; points under 1.5 px apart add nothing
const inkTo=(q)=>{
  const p=pts[pts.length-1]
  if(!p){pts.push(q);pd='M'+f(q);return}
  if(Math.abs(q.x-p.x)+Math.abs(q.y-p.y)<1.5)return
  pts.push(q);pd+='Q'+f(p)+' '+f({x:(p.x+q.x)/2,y:(p.y+q.y)/2})
}
const drawInk=(close)=>{const v=close&&pts.length?pd+'L'+f(pts[pts.length-1])+'Z':pd;$('stroke').setAttribute('d',v);$('glow').setAttribute('d',v)}
const unlift=()=>{document.body.classList.remove('lifted');for(const id of['lift','ring']){const el=$(id);el.style.display='none';for(const an of el.getAnimations())an.cancel()}}
const settle=(v)=>{const w=waiter;waiter=null;if(w)w(v)}
window.setShot=(url)=>{$('shot').src=url;$('lift').firstChild.src=url}
addEventListener('pointerdown',(e)=>{
  if(e.button!==0||e.target.closest('#bar'))return
  drawing=true;pts=[];loopBox=null;inkTo({x:e.clientX,y:e.clientY})
  document.body.classList.remove('picked');unlift();$('bar').style.display='none';$('scan').style.display='none'
  drawInk(false);document.body.setPointerCapture?.(e.pointerId)
})
addEventListener('pointermove',(e)=>{
  if(!drawing)return
  for(const c of e.getCoalescedEvents?.()??[e])inkTo({x:c.clientX,y:c.clientY})
  drawInk(false)
})
addEventListener('pointerup',()=>{
  if(!drawing)return
  drawing=false
  drawInk(true);$('hole').setAttribute('d',d(pts,true))
  document.body.classList.add('picked')
  settle({pts})
})
addEventListener('keydown',(e)=>{
  if(e.key==='Escape'){e.preventDefault();settle(null)}
  else if(e.key==='Enter'&&$('bar').style.display==='block'&&!e.target.closest('button')){e.preventDefault();settle({action:'search'})}
  else if((e.ctrlKey||e.metaKey)&&e.key==='c'&&$('bar').style.display==='block'){e.preventDefault();settle({action:'copy'})}
  else if((e.key==='Delete'||e.key==='Backspace')&&$('bar').style.display==='block'){e.preventDefault();settle({action:'hide'})}
})
$('acts').addEventListener('click',(e)=>{
  const a=e.target.closest('button')?.dataset.a;if(!a)return
  settle(a==='close'?null:{action:a})
})
window.lasso=()=>new Promise((r)=>{waiter=r})
// drawn with the right button over the page itself (preload/circleGesture.ts): its points come from main
window.ink=(p,first)=>{if(first){pts=[];pd='';document.body.classList.add('inking')}for(const q of p)inkTo(q);drawInk(false)}
window.inkClose=()=>{drawInk(true);$('hole').setAttribute('d',d(pts,true));document.body.classList.add('picked');return{pts}}
// shown again: its entrance plays anew
window.show=()=>{document.body.classList.remove('on');void document.body.offsetWidth;document.body.classList.add('on')}
// put away: nothing of this use is left for the next, and whatever waited on the person hears no
window.reset=()=>{settle(null);pts=[];pd='';loopBox=null;drawing=false;unlift();document.body.className=''
  $('shot').removeAttribute('src');$('lift').firstChild.removeAttribute('src')
  for(const id of['stroke','glow','hole'])$(id).setAttribute('d','');for(const id of['bar','scan','toast'])$(id).style.display='none'}
// under the selection if it fits, else above it; says which, for the side it grows from
const place=(el,b,w,h)=>{
  const W=innerWidth,H=innerHeight
  const left=Math.max(12,Math.min(W-w-12,b.x+b.width/2-w/2))
  const below=b.y+b.height+12
  const down=below+h<H-12
  el.style.left=left+'px'
  el.style.top=(down?below:Math.max(12,b.y-h-12))+'px'
  return{left,down}
}
const at=(el,b)=>Object.assign(el.style,{display:'block',left:b.x+'px',top:b.y+'px',width:b.width+'px',height:b.height+'px'})
// a box with rounded corners, as a path (the veil's hole round what was caught)
const rr=(b,r)=>{const x=b.x,y=b.y,w=b.width,h=b.height;r=Math.min(r,w/2,h/2)
  return'M'+(x+r)+' '+y+'H'+(x+w-r)+'A'+r+' '+r+' 0 0 1 '+(x+w)+' '+(y+r)+'V'+(y+h-r)+'A'+r+' '+r+' 0 0 1 '+(x+w-r)+' '+(y+h)
    +'H'+(x+r)+'A'+r+' '+r+' 0 0 1 '+x+' '+(y+h-r)+'V'+(y+r)+'A'+r+' '+r+' 0 0 1 '+(x+r)+' '+y+'Z'}
// what was caught: the ink gives way to a ring that springs from the loop onto it, and that part of the page lifts
window.outline=(b)=>{
  const pad=4,o={x:b.x-pad,y:b.y-pad,width:b.width+pad*2,height:b.height+pad*2}
  $('hole').setAttribute('d',rr(o,12))
  const lift=$('lift'),img=lift.firstChild
  at(lift,o);Object.assign(img.style,{left:-o.x+'px',top:-o.y+'px',width:innerWidth+'px',height:innerHeight+'px'})
  const ring=$('ring');at(ring,{x:o.x-2,y:o.y-2,width:o.width+4,height:o.height+4})
  document.body.classList.add('picked','lifted')
  if(reduce)return
  ring.style.transformOrigin='0 0'
  const from=loopBox||{x:o.x+o.width*.03,y:o.y+o.height*.03,width:o.width*.94,height:o.height*.94}
  ring.animate([{transform:'translate('+(from.x-o.x)+'px,'+(from.y-o.y)+'px) scale('+Math.max(.2,from.width/o.width)+','+Math.max(.2,from.height/o.height)+')',opacity:.4},{transform:'none',opacity:1}],
    {duration:440,easing:SPRING})
  lift.animate([{transform:'scale(1)'},{transform:'scale(1.015)'}],{duration:380,easing:SPRING,fill:'forwards'})
}
window.scan=(b)=>{loopBox=b;at($('scan'),b)}
window.offer=(b,text,canAsk,canSearch,lensFirst)=>{
  $('scan').style.display='none'
  $('text').textContent=text
  document.querySelector('[data-a=ask]').hidden=!canAsk||!text
  document.querySelector('[data-a=search]').hidden=!canSearch||!text
  document.querySelector('[data-a=lens]').classList.toggle('main',lensFirst)
  document.querySelector('[data-a=search]').classList.toggle('main',!lensFirst)
  const bar=$('bar');bar.style.display='block'
  const p=place(bar,b,bar.offsetWidth,bar.offsetHeight)
  // grows out of the selection's edge, from the point nearest it
  bar.style.transformOrigin=(b.x+b.width/2-p.left)+'px '+(p.down?'0':'100%')
  if(!reduce)bar.animate([{opacity:0,transform:'translateY('+(p.down?-8:8)+'px) scale(.9)'},{opacity:1,transform:'none'}],
    {duration:340,easing:SPRING})
  ;(bar.querySelector('button.main:not([hidden])')||bar.querySelector('button:not([hidden])')).focus()
  return new Promise((r)=>{waiter=r})
}
window.toast=(t)=>{$('bar').style.display='none';const s=$('toast');s.textContent=t;s.style.display='block'}
</script>`

/**
 * Circle to interact (a loop drawn with the right button held, Ctrl+Shift+S, the command bar or the page menu): an
 * overlay over the live page to draw a lasso on; once something is caught, a picture of the page holds it still.
 * What is circled (or tapped) is read from the page's own text and offered: search it, copy it, ask the assistant
 * about it, or send the picture of it to Google Lens. Nothing leaves Panes until one of those is chosen.
 */
export class CircleSearch {
  /** The overlay: made once (ahead of the first use) and kept, hidden between uses, so it is up the moment asked. */
  private ov: { view: WebContentsView; ready: Promise<unknown> } | null = null
  /** Each use's number: a use that was closed (or replaced) does nothing more, nor closes the next one. */
  private gen = 0
  private running = false
  /** A loop being drawn with the right button over the page (preload/circleGesture.ts). */
  private ink: {
    gen: number
    t: Target
    zoom: number
    pts: Pt[]
    shown: Promise<boolean>
  } | null = null

  constructor(private d: Deps) {
    d.win.on('resize', () => this.close())
    // ponytail: one small renderer kept for the overlay (as the menu's), so it never loads at the moment it is wanted
    setTimeout(() => this.overlay(), 5000)
  }

  get open(): boolean {
    return this.running
  }

  private overlay(): { view: WebContentsView; ready: Promise<unknown> } {
    if (this.ov && !this.ov.view.webContents.isDestroyed()) return this.ov
    const view = new WebContentsView({
      // hidden until used: unthrottled, so its first frame is drawn at once (the menu's view found ~500 ms otherwise)
      webPreferences: { sandbox: true, javascript: true, backgroundThrottling: false }
    })
    view.setBackgroundColor('#00000000')
    view.setVisible(false)
    const ready = view.webContents
      .loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(PAGE)}`)
      .catch(() => undefined)
    view.webContents.on('render-process-gone', () => {
      if (this.ov?.view !== view) return
      this.ov = null
      this.close()
    })
    this.ov = { view, ready }
    return this.ov
  }

  private js<T>(code: string): Promise<T> {
    const v = this.ov?.view
    if (!v || v.webContents.isDestroyed()) return Promise.reject(new Error('no overlay'))
    return v.webContents.executeJavaScript(code) as Promise<T>
  }

  /** The overlay over the page, transparent, the live page under it; false if this use ended meanwhile. */
  private async showOver(t: Target, gen: number): Promise<boolean> {
    const { view, ready } = this.overlay()
    await ready
    if (gen !== this.gen || this.d.win.isDestroyed()) return false
    view.setBounds(t.bounds)
    raiseViews(this.d.win, view)
    await this.js('show()')
    if (gen !== this.gen) return false
    view.setVisible(true)
    view.webContents.focus()
    return true
  }

  /** Ctrl+Shift+S, the command bar, the page menu: the overlay over the live page, drawn on with the left button. */
  async start(): Promise<void> {
    if (this.running || this.d.win.isDestroyed()) return
    const gen = ++this.gen
    this.running = true // a second start while this one waits for the page does nothing
    const t = await this.targetSoon()
    if (gen !== this.gen) return
    if (!t || t.wc.isDestroyed() || t.bounds.width < 40 || t.bounds.height < 40) {
      this.running = false
      return
    }
    await this.session(t, gen, null)
  }

  /** The right button held and moved off over the page: the overlay comes up and draws the stroke as it comes. */
  inkBegin(sender: WebContents, pts: unknown): void {
    const clean = cleanPts(pts)
    if (this.running || !clean || this.d.win.isDestroyed()) return
    const t = this.d.target()
    if (!t || t.wc !== sender || t.bounds.width < 40 || t.bounds.height < 40) return
    const gen = ++this.gen
    this.running = true
    const zoom = t.wc.getZoomFactor() || 1
    const first = scalePts(clean, zoom)
    const shown = this.showOver(t, gen)
      .then(async (ok) => {
        if (ok) await this.js(`ink(${JSON.stringify(first)}, true)`)
        return ok
      })
      .catch(() => false)
    this.ink = { gen, t, zoom, pts: first, shown }
  }

  inkMore(sender: WebContents, pts: unknown): void {
    const k = this.ink
    const clean = cleanPts(pts)
    if (!k || k.t.wc !== sender || !clean || k.pts.length + clean.length > INK_MAX) return
    const more = scalePts(clean, k.zoom)
    k.pts.push(...more)
    // after the overlay is up, in order (each waits on the same promise, run in the order they were added)
    void k.shown.then((ok) => {
      if (ok && this.ink === k) void this.js(`ink(${JSON.stringify(more)})`).catch(() => undefined)
    })
  }

  /** Let go: a loop is circle to interact on what it went round; anything less puts the overlay away. */
  inkEnd(sender: WebContents, loop: unknown): void {
    const k = this.ink
    if (!k || k.t.wc !== sender) return
    this.ink = null
    if (loop !== true) {
      if (k.gen === this.gen) this.close()
      return
    }
    void k.shown.then((ok) => {
      if (ok && k.gen === this.gen) void this.session(k.t, k.gen, k.pts)
      else if (k.gen === this.gen) this.close()
    })
  }

  /** One use, from the overlay being up to it being put away. `inked`: the loop drawn already, else drawn here. */
  private async session(t: Target, gen: number, inked: Pt[] | null): Promise<void> {
    const stop = (): void => {
      if (gen === this.gen) this.close()
    }
    // the page leaving: not a same-document change (a hash, a history push), which a page makes on its own
    const left = (d: { isMainFrame: boolean; isSameDocument: boolean }): void => {
      if (d.isMainFrame && !d.isSameDocument) stop()
    }
    t.wc.on('did-start-navigation', left)
    t.wc.once('destroyed', stop)
    try {
      if (inked || (await this.showOver(t, gen))) await this.run(t, gen, inked !== null)
    } catch {
      // the overlay or the page went away: nothing to finish
    } finally {
      t.wc.removeListener('did-start-navigation', left)
      t.wc.removeListener('destroyed', stop)
      stop()
    }
  }

  /**
   * The page to circle, or null. Started from the command bar, the page is still out of sight under it for a moment
   * (the bar closes, then the page comes back): it is waited for, up to TARGET_WAIT_MS.
   */
  private async targetSoon(): Promise<Target | null> {
    for (let waited = 0; ; waited += TARGET_POLL_MS) {
      const t = this.d.target()
      if (t || waited >= TARGET_WAIT_MS || this.d.win.isDestroyed()) return t
      await new Promise((r) => setTimeout(r, TARGET_POLL_MS))
    }
  }

  close(): void {
    this.gen++
    this.running = false
    this.ink = null
    const view = this.ov?.view
    if (!view || view.webContents.isDestroyed() || !view.getVisible()) return
    view.setVisible(false)
    void view.webContents.executeJavaScript('reset()').catch(() => undefined)
    if (!this.d.win.isDestroyed()) this.d.win.webContents.focus()
  }

  private async run(t: Target, gen: number, inked: boolean): Promise<void> {
    const live = (): boolean => gen === this.gen
    const js = <T>(code: string): Promise<T> => this.js<T>(code)
    const zoom = t.wc.getZoomFactor() || 1
    const canAsk = t.kind === 'normal' && this.d.aiOn()
    let picked = await js<{ pts: Pt[] } | null>(inked ? 'inkClose()' : 'lasso()')
    // the page is caught as it is once something is picked: what was circled holds still from here (the same pixels
    // as the live page under it, so nothing visibly changes)
    let shot: NativeImage | null = null
    while (picked && live()) {
      if (!shot) {
        shot = await t.wc.capturePage()
        if (!live()) return
        await js(
          `setShot(${JSON.stringify(`data:image/jpeg;base64,${shot.toJPEG(88).toString('base64')}`)})`
        )
      }
      const pts = picked.pts
      const tap = isTap(pts)
      let box = boxOf(pts)
      if (!tap) await js(`scan(${JSON.stringify(box)})`)
      const poly = scalePts(tap ? boxPolygon(box) : pts, 1 / zoom)
      const at = tap
        ? { x: (box.x + box.width / 2) / zoom, y: (box.y + box.height / 2) / zoom }
        : null
      const found = await t.wc
        .executeJavaScriptInIsolatedWorld(WORLD, [
          {
            code: `(${regionTextInPage.toString()})(${JSON.stringify(poly)}, ${JSON.stringify(at)}, ${REGION_TEXT_MAX})`
          }
        ])
        .catch(() => ({ text: '', box: null }) as ReturnType<typeof regionTextInPage>)
      if (!live()) return
      if (found.box) {
        box = {
          x: found.box.x * zoom,
          y: found.box.y * zoom,
          width: found.box.width * zoom,
          height: found.box.height * zoom
        }
        await js(`outline(${JSON.stringify(box)})`)
      }
      const text = found.text.trim()
      const offer = await js<Offer>(
        `offer(${JSON.stringify(box)}, ${JSON.stringify(text.slice(0, 600))}, ${canAsk}, true, ${!!found.media || !text})`
      )
      if (!offer || !live()) return
      if ('pts' in offer) {
        picked = offer
        continue
      }
      await this.act(offer.action, text, crop(shot, box, t.bounds), t, js, { poly, at })
      return
    }
  }

  private async act(
    action: Action,
    text: string,
    image: NativeImage,
    t: Target,
    js: <T>(code: string) => Promise<T>,
    where: { poly: Pt[]; at: Pt | null }
  ): Promise<void> {
    if (action === 'hide') {
      this.close()
      // the page back in front with the keyboard, for the Undo pill's Ctrl+Z
      t.wc.focus()
      await t.wc
        .executeJavaScriptInIsolatedWorld(WORLD, [
          {
            code: `(${hideInPage.toString()})(${JSON.stringify(where.poly)}, ${JSON.stringify(where.at)}, ${UNDO_MS})`
          }
        ])
        .catch(() => 0)
    } else if (action === 'copy') {
      if (text) await clipboard.writeText(text)
      else
        await clipboard.write([
          new ClipboardItem({
            'image/png': new Blob([new Uint8Array(image.toPNG())], { type: 'image/png' })
          })
        ])
      await js(`toast(${JSON.stringify(text ? 'Text copied' : 'Picture copied')})`)
      await new Promise((r) => setTimeout(r, 650))
    } else if (action === 'search') {
      this.close()
      // a Tor page's search stays in Tor, a private page's in a private tab
      this.d.open(text.replace(/\s+/g, ' ').slice(0, 300), t.kind)
    } else if (action === 'ask') {
      this.close()
      this.d.ask(text)
    } else {
      await js(`toast('Searching the picture...')`)
      const url = await lens(t.wc, image)
      this.close()
      // the picture went up through the page's own session (Tor's for a Tor page); its results open in a tab of
      // that same kind, never the normal one, which would tie the upload to the normal profile's Google sign-in
      if (url) this.d.open(url, t.kind)
    }
  }
}

/** The part of the page picture inside `box` (window pixels of the view), at the picture's own resolution. */
function crop(shot: NativeImage, box: Box, bounds: Rectangle): NativeImage {
  const size = shot.getSize()
  const k = size.width / Math.max(1, bounds.width)
  const x = Math.max(0, Math.floor(box.x * k))
  const y = Math.max(0, Math.floor(box.y * k))
  const width = Math.max(1, Math.min(size.width - x, Math.ceil(box.width * k)))
  const height = Math.max(1, Math.min(size.height - y, Math.ceil(box.height * k)))
  return shot.crop({ x, y, width, height })
}

/**
 * Upload a picture to Google Lens from the page's own session (its proxy, Tor's for a Tor tab, and its cookies) and
 * return the results page it redirects to, or null.
 */
async function lens(wc: WebContents, image: NativeImage): Promise<string | null> {
  const boundary = `----panes${randomBytes(12).toString('hex')}`
  const body = multipartFile(
    'encoded_image',
    'circle.jpg',
    'image/jpeg',
    image.toJPEG(90),
    boundary
  )
  // net.request, not fetch: Electron's fetch either refuses a redirect it is told not to follow or, following it,
  // does not say where it went; the results page's address is all that is needed
  return new Promise((resolve) => {
    const done = (url: string | null): void => {
      clearTimeout(timer)
      resolve(url && /^https:\/\/(www\.)?google\.[a-z.]+\//.test(url) ? url : null)
    }
    const timer = setTimeout(() => {
      req.abort()
      done(null)
    }, LENS_TIMEOUT_MS)
    const req = net.request({
      method: 'POST',
      url: LENS_UPLOAD,
      session: wc.session,
      redirect: 'manual'
    })
    req.setHeader('Content-Type', `multipart/form-data; boundary=${boundary}`)
    req.on('redirect', (_status, _method, url) => {
      req.abort()
      done(url)
    })
    req.on('response', () => done(null))
    req.on('error', () => done(null))
    req.end(Buffer.from(body))
  })
}
