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
import { writeFile } from 'fs/promises'
import { basename } from 'path'
import {
  boxOf,
  boxPolygon,
  frameAtInPage,
  isTap,
  LENS_UPLOAD,
  LoopGesture,
  multipartFile,
  REGION_TEXT_MAX,
  regionTextInPage,
  scalePts,
  INK_MAX,
  type Box,
  type Pt
} from '@shared/circle'
import { raiseViews } from './chromeTheme'
import GLOW_CSS from '@shared/glow.css?raw'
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
  /** A free path for a new file of this name in the download folder. */
  savePath: (name: string) => string
}

/** The interface's tokens the overlay is drawn with (shell.css), read live as it opens. */
const THEME_VARS = [
  '--popover-bg',
  '--fg',
  '--fg-dim',
  '--fg-faint',
  '--accent',
  '--accent-fg',
  '--field',
  '--field-hover',
  '--surface-hover',
  '--surface-active',
  '--float-shadow',
  '--shadow-3',
  '--glass-alpha',
  '--glass-blur',
  '--tip-bg',
  '--tip-fg',
  '--font'
]

type Action = 'copy' | 'shot' | 'save' | 'search' | 'lens' | 'ask' | 'hide'
/** `box`: drawn as a rectangle in Box mode, kept exactly as drawn (a screenshot), not snapped to what it caught. */
type Picked = { pts: Pt[]; box?: boolean }
type Offer = { action: Action; q?: string } | Picked | null

// The overlay: a page of its own (no bundle, no preload), driven from here with executeJavaScript. Each call that
// waits for the person returns a promise that settles when they act; Esc settles it with null.
const PAGE = `<!doctype html><meta charset="utf-8"><style>
/* Panes' own design tokens (shell.css), dark by default; theme() puts the window's live values over these (the space's
   colour, light or dark, frosted glass on or off), so the overlay is the same material as every menu and popover */
:root{color-scheme:dark;--popover-bg:rgb(30 30 38);--fg:#f2f2f4;--fg-dim:rgb(242 242 244/.64);--fg-faint:rgb(242 242 244/.4);
  --accent:#8b8bff;--accent-fg:#fff;--field:rgb(255 255 255/.06);--field-hover:rgb(255 255 255/.09);
  --surface-hover:rgb(255 255 255/.085);--surface-active:rgb(255 255 255/.12);
  --float-shadow:0 0 0 1px rgb(255 255 255/.1),0 1px 2px rgb(0 0 0/.2),0 3px 10px -2px rgb(0 0 0/.32);
  --shadow-3:0 4px 14px rgb(0 0 0/.26),0 30px 80px -16px rgb(0 0 0/.66);
  --glass-alpha:100%;--glass-blur:none;--tip-bg:rgb(52 52 58/.96);--tip-fg:#f5f5f7;
  --font:Inter,'Inter Variable','Segoe UI Variable Text','SF Pro Text',system-ui,sans-serif;
  --spring:cubic-bezier(.3,1.3,.5,1);--smooth:cubic-bezier(.22,1,.36,1)}
html,body{margin:0;height:100%;overflow:hidden;cursor:crosshair;user-select:none;
  font:13px/1.35 var(--font);letter-spacing:-.011em;color:var(--fg);-webkit-font-smoothing:antialiased}
#shot{position:absolute;inset:0;width:100%;height:100%;object-fit:fill}
/* no picture yet (a right-button loop brings the overlay up before one is taken): nothing, not a broken-image icon */
img:not([src]){visibility:hidden}
/* the page stays itself while drawing: a faint shade only, never a dark wash */
#dim{position:absolute;inset:0;background:rgb(0 0 0/.06);transition:background .25s var(--smooth)}
body.picked #dim,body.boxing #dim{background:transparent}
#ink{position:absolute;inset:0;width:100%;height:100%;overflow:visible;pointer-events:none}
/* round what was caught, the rest of the page steps back */
#veil{fill:rgb(0 0 0/.34);opacity:0;transition:opacity .25s var(--smooth)}
body.picked #veil,body.boxing #veil{opacity:1}
/* the ink: the accent, on a thin light halo so it reads over any page; a stroke, never a filter (re-rasterised the
   whole stroke every frame) */
#stroke,#glow{fill:none;stroke-linecap:round;stroke-linejoin:round;transition:opacity .2s}
#stroke{stroke:var(--accent);stroke-width:3}
#glow{stroke:#fff;stroke-width:6;stroke-opacity:.85}
body.picked #stroke{fill:color-mix(in srgb,var(--accent) 8%,transparent)}
body.lifted #stroke,body.lifted #glow{opacity:0}
/* what was caught: lifted a little off the page, an accent rim springing from the loop onto it */
#lift{position:absolute;display:none;overflow:hidden;border-radius:12px;pointer-events:none;box-shadow:var(--shadow-3)}
#lift img{position:absolute;left:0;top:0}
#ring{position:absolute;display:none;pointer-events:none;border-radius:14px;
  box-shadow:inset 0 0 0 2px var(--accent),0 0 0 4px color-mix(in srgb,var(--accent) 22%,transparent)}
/* Box mode is a screenshot: square corners, kept exactly as drawn */
body.box #lift{border-radius:3px}
body.box #ring{border-radius:5px}
/* the window says what mode it is in: the board's AI light round the page (shared/glow.css, the same as Tidy's),
   gliding in from beyond the edge; quieter once something is being drawn or was caught. Under the bars. */
${GLOW_CSS}
#glowedge{z-index:0;--radius-m:12px}
body:not(.on) #glowedge{display:none}
/* over the shaded page the wide haze turned milky: caught, only the line and a soft glow stay */
body.picked #glowedge>i:nth-child(3){opacity:0}
body.picked #glowedge>i:nth-child(2){opacity:.3}
#hint,#bar,#toast,#rect,#scan,#lift,#ring{z-index:1}
/* the material: Panes' frosted island, one hairline edge, one soft shadow */
.mat{background:color-mix(in srgb,var(--popover-bg) var(--glass-alpha),transparent);backdrop-filter:var(--glass-blur);box-shadow:var(--float-shadow)}
.ico{width:16px;height:16px;flex:none;fill:none;stroke:currentColor;stroke-width:1.5;stroke-linecap:round;stroke-linejoin:round}
#hint{position:absolute;left:50%;top:14px;translate:-50% 0;display:flex;align-items:center;gap:10px;
  padding:4px 4px 4px 12px;border-radius:999px;white-space:nowrap;cursor:default;transition:opacity .15s}
#hint>.ico{color:var(--accent)}
#hl{font-weight:500;color:var(--fg)}
#modes{display:flex;padding:2px;border-radius:999px;background:var(--field)}
#modes button{padding:4px 11px;border-radius:999px;font-size:12px;font-weight:500;color:var(--fg-dim)}
#modes button:hover{background:transparent;color:var(--fg)}
#modes button[aria-pressed=true]{background:var(--surface-active);color:var(--fg);box-shadow:0 1px 2px rgb(0 0 0/.18)}
#hint kbd{font:500 11px/1 var(--font);color:var(--fg-faint);padding:5px 8px;margin-right:2px;border-radius:999px;background:var(--field)}
body.on #hint{animation:drop .42s var(--spring) both}
body.inking #hint,body.drawing #hint,body.picked #hint{opacity:0;pointer-events:none}
@keyframes drop{from{opacity:0;translate:-50% -8px;scale:.96}}
#rect{position:absolute;display:none;pointer-events:none;border-radius:3px;
  box-shadow:inset 0 0 0 1.5px var(--accent),0 0 0 1px rgb(255 255 255/.5)}
#rect b{position:absolute;right:0;top:calc(100% + 8px);font:500 11px/1 var(--font);font-variant-numeric:tabular-nums;
  padding:5px 7px;border-radius:6px;background:var(--tip-bg);color:var(--tip-fg);white-space:nowrap}
/* reading what was caught: a soft sheen of the accent passing over it */
#scan{position:absolute;pointer-events:none;border-radius:12px;overflow:hidden;display:none}
#scan::after{content:'';position:absolute;top:0;bottom:0;left:0;width:300%;will-change:transform;
  background:linear-gradient(100deg,transparent 38%,color-mix(in srgb,var(--accent) 22%,transparent) 50%,transparent 62%);
  animation:sweep 1.1s cubic-bezier(.45,0,.55,1) infinite}
@keyframes sweep{from{transform:translateX(-66%)}to{transform:none}}
#bar{position:absolute;display:none;width:max-content;min-width:min(320px,calc(100% - 24px));max-width:min(620px,calc(100% - 24px));
  box-sizing:border-box;padding:6px;border-radius:16px;cursor:default}
#text{max-height:2.8em;overflow:hidden;color:var(--fg-dim);margin:6px 10px 8px;white-space:pre-wrap;font-size:12px;line-height:1.4;
  display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical}
#text:empty{display:none}
#q{display:flex;align-items:center;gap:9px;padding:0 4px 0 11px;height:36px;margin-bottom:4px;border-radius:10px;
  background:var(--field);transition:background .15s,box-shadow .15s}
#q:hover{background:var(--field-hover)}
#q:focus-within{background:var(--field-hover);box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--accent) 65%,transparent)}
#q[hidden]{display:none}
#q>.ico{color:var(--accent)}
#q input{flex:1;min-width:0;background:none;border:0;outline:none;color:var(--fg);font:inherit;font-size:13px;caret-color:var(--accent)}
#q input::placeholder{color:var(--fg-faint)}
/* empty, it asks about what was caught; with a question, it fills with the accent */
#go{width:28px;height:28px;padding:0;border-radius:8px;justify-content:center;color:var(--fg-dim);background:var(--field-hover);
  transition:background .15s,color .15s,scale .2s var(--spring)}
#go:hover{background:var(--surface-active);color:var(--fg)}
#q.typed #go,#q.typed #go:hover{background:var(--accent);color:var(--accent-fg)}
#acts{display:flex;gap:2px;flex-wrap:wrap;align-items:center}
button{font:inherit;color:var(--fg);border:0;border-radius:8px;padding:7px 10px;cursor:pointer;
  display:inline-flex;align-items:center;gap:7px;background:transparent;transition:background .12s,scale .2s var(--spring)}
button .ico{color:var(--fg-dim)}
button:hover{background:var(--surface-hover)}
button:hover .ico{color:var(--fg)}
button:active{scale:.96}
button:focus-visible{outline:none;box-shadow:inset 0 0 0 1.5px color-mix(in srgb,var(--accent) 80%,transparent)}
button.main:focus-visible{box-shadow:none}
/* the likely next step: the accent, quietly */
button.main{background:color-mix(in srgb,var(--accent) 20%,transparent)}
button.main:hover{background:color-mix(in srgb,var(--accent) 28%,transparent)}
button.main .ico{color:var(--accent)}
button[hidden]{display:none}
#x{margin-left:auto;width:30px;height:30px;padding:0;justify-content:center}
#toast{position:absolute;left:50%;bottom:28px;translate:-50% 0;display:none;align-items:center;gap:8px;
  padding:9px 14px 9px 11px;border-radius:999px;font-weight:500;animation:rise .36s var(--spring) both}
#toast .ico{color:var(--accent);stroke-width:1.8}
@keyframes rise{from{opacity:0;translate:-50% 10px;scale:.96}}
@media (prefers-reduced-motion:reduce){*{animation:none!important;transition:none!important}}
/* Panes' own animations setting off: the same */
[data-motion=off] *{animation:none!important;transition:none!important}
</style>
<img id="shot" alt=""><div id="dim"></div>
<svg id="ink"><defs><mask id="m"><rect width="100%" height="100%" fill="#fff"/><path id="hole" fill="#000"/></mask></defs>
<rect id="veil" width="100%" height="100%" mask="url(#m)"/><path id="glow"/><path id="stroke"/></svg>
<div id="lift"><img alt=""></div><div id="ring"></div>
<div id="glowedge" class="cv-glow" aria-hidden="true"><i><b></b></i><i><b></b></i><i><b></b></i></div>
<div id="hint" class="mat"><svg class="ico" viewBox="0 0 16 16"><path d="M8 3c3.3 0 5.5 1.6 5.5 3.6S11.3 10.2 8 10.2 2.5 8.6 2.5 6.6 4.7 3 8 3z"/><path d="M5.4 9.8c-.6.9-.5 2 .3 2.6.9.6 1.4 1.4 1.1 2.1"/></svg><span id="hl">Circle or tap anything</span><div id="modes" role="group" aria-label="Selection"><button data-m="loop" aria-pressed="true">Circle</button><button data-m="box" aria-pressed="false">Box</button></div><kbd>Esc</kbd></div><div id="rect"><b></b></div>
<div id="scan"></div>
<div id="bar" class="mat" role="dialog" aria-label="Circle to interact"><div id="text"></div>
<div id="q"><svg class="ico" viewBox="0 0 16 16"><path d="M8 2c.3 2.6 1.6 4 4.2 4.3v.4C9.6 7 8.3 8.4 8 11h-.4C7.3 8.4 6 7 3.4 6.7v-.4C6 6 7.3 4.6 7.6 2zM12.3 10.5c.1 1 .6 1.6 1.7 1.7-1.1.2-1.6.7-1.7 1.8-.2-1.1-.7-1.6-1.8-1.8 1.1-.1 1.6-.7 1.8-1.7z"/></svg><input id="qi" placeholder="Ask about this…" aria-label="Ask about this" spellcheck="false"><button id="go" aria-label="Ask"><svg class="ico" viewBox="0 0 16 16" style="color:inherit"><path d="M8 12.5v-9M4 7l4-4 4 4"/></svg></button></div>
<div id="acts"><button class="main" data-a="search"><svg class="ico" viewBox="0 0 16 16"><circle cx="7" cy="7" r="4.6"/><path d="m10.4 10.4 3.4 3.4"/></svg>Search</button><button data-a="lens"><svg class="ico" viewBox="0 0 16 16"><path d="M2.5 5.5v-2a1 1 0 0 1 1-1h2M10.5 2.5h2a1 1 0 0 1 1 1v2M13.5 10.5v2a1 1 0 0 1-1 1h-2M5.5 13.5h-2a1 1 0 0 1-1-1v-2"/><circle cx="8" cy="8" r="2.2"/></svg>Search image</button><button data-a="copy"><svg class="ico" viewBox="0 0 16 16"><rect x="5.5" y="5.5" width="8" height="8" rx="2"/><path d="M10.5 3.2A1.8 1.8 0 0 0 8.8 2H4a2 2 0 0 0-2 2v4.8a1.8 1.8 0 0 0 1.2 1.7"/></svg>Copy text</button><button data-a="shot"><svg class="ico" viewBox="0 0 16 16"><rect x="2" y="3" width="12" height="10" rx="2"/><circle cx="6" cy="6.5" r="1.2"/><path d="m3 12 3.5-3.5 2.5 2.5 1.5-1.5L13.5 12"/></svg>Copy image</button><button data-a="save"><svg class="ico" viewBox="0 0 16 16"><path d="M8 2.5v7.5M4.8 7 8 10.2 11.2 7M3 12.5h10"/></svg>Save</button><button data-a="hide"><svg class="ico" viewBox="0 0 16 16"><path d="M2 8s2.2-4.5 6-4.5S14 8 14 8s-2.2 4.5-6 4.5S2 8 2 8z"/><circle cx="8" cy="8" r="1.8"/><path d="m2.5 13.5 11-11"/></svg>Hide</button><button id="x" data-a="close" aria-label="Close"><svg class="ico" viewBox="0 0 16 16"><path d="m4.5 4.5 7 7M11.5 4.5l-7 7"/></svg></button></div></div>
<div id="toast" class="mat"><svg class="ico" viewBox="0 0 16 16"><path d="m3.5 8.5 3 3 6-7"/></svg><span id="tt"></span></div>
<script>
const $=(id)=>document.getElementById(id)
let pts=[],drawing=false,waiter=null,pd='',loopBox=null,boxMode=false,o0=null
const osReduce=matchMedia('(prefers-reduced-motion: reduce)').matches
let reduce=osReduce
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
// the Panes window's own tokens (CircleSearch.theme): the space's colour, light or dark, glass on or off
window.theme=(v,scheme,fx,motion)=>{document.documentElement.dataset.fx=fx;document.documentElement.dataset.motion=motion;reduce=osReduce||motion==='off';const r=document.documentElement.style;for(const k in v)if(v[k])r.setProperty(k,v[k]);r.colorScheme=scheme;document.documentElement.dataset.scheme=scheme}
// drawing or caught: the light calms (glow.css's .calm)
new MutationObserver(()=>$('glowedge').classList.toggle('calm',/inking|drawing|picked/.test(document.body.className))).observe(document.body,{attributes:true,attributeFilter:['class']})
window.setShot=(url)=>{$('shot').src=url;$('lift').firstChild.src=url}
// Circle (a loop, snapped to what it caught) or Box (an exact rectangle: a screenshot of just that)
const setMode=(b)=>{boxMode=b;document.body.classList.toggle('box',b)
  for(const el of document.querySelectorAll('#modes button'))el.setAttribute('aria-pressed',String((el.dataset.m==='box')===b))
  $('hl').textContent=b?'Drag over an area':'Circle or tap anything'}
$('modes').addEventListener('click',(e)=>{const m=e.target.closest('button')?.dataset.m;if(m)setMode(m==='box')})
const rectOf=(a,b)=>({x:Math.min(a.x,b.x),y:Math.min(a.y,b.y),width:Math.abs(a.x-b.x),height:Math.abs(a.y-b.y)})
const drawRect=(r)=>{at($('rect'),r);$('rect').firstChild.textContent=Math.round(r.width*devicePixelRatio)+' × '+Math.round(r.height*devicePixelRatio)}
addEventListener('pointerdown',(e)=>{
  if(e.button!==0||e.target.closest('#bar,#hint'))return
  drawing=true;pts=[];loopBox=null
  document.body.classList.remove('picked');document.body.classList.add('drawing');unlift();$('bar').style.display='none';$('scan').style.display='none'
  $('rect').style.display='none';$('hole').setAttribute('d','')
  if(boxMode){o0={x:e.clientX,y:e.clientY};pd='';drawInk(false)}else{inkTo({x:e.clientX,y:e.clientY});drawInk(false)}
  document.body.setPointerCapture?.(e.pointerId)
})
addEventListener('pointermove',(e)=>{
  if(!drawing)return
  if(boxMode){const r=rectOf(o0,{x:e.clientX,y:e.clientY});drawRect(r);$('hole').setAttribute('d',rr(r,2));document.body.classList.add('boxing');return}
  for(const c of e.getCoalescedEvents?.()??[e])inkTo({x:c.clientX,y:c.clientY})
  drawInk(false)
})
addEventListener('pointerup',(e)=>{
  if(!drawing)return
  drawing=false;document.body.classList.remove('drawing','boxing')
  if(boxMode){
    const r=rectOf(o0,{x:e.clientX,y:e.clientY})
    // a click in Box mode picks the thing under it, as a tap does
    if(r.width<6&&r.height<6){$('rect').style.display='none';settle({pts:[o0]});return}
    pts=[{x:r.x,y:r.y},{x:r.x+r.width,y:r.y},{x:r.x+r.width,y:r.y+r.height},{x:r.x,y:r.y+r.height}]
    $('hole').setAttribute('d',rr(r,2));document.body.classList.add('picked')
    settle({pts,box:true});return
  }
  drawInk(true);$('hole').setAttribute('d',d(pts,true))
  document.body.classList.add('picked')
  settle({pts})
})
// typed into the ask box: Enter asks; empty, Enter searches. Outside it: Delete hides, Ctrl+C copies
const ask=()=>{const q=$('qi').value.trim();settle(q?{action:'ask',q}:{action:'search'})}
addEventListener('keydown',(e)=>{
  const open=$('bar').style.display==='block',inBox=e.target===$('qi')
  if(e.key==='Escape'){e.preventDefault();settle(null)}
  else if((e.ctrlKey||e.metaKey)&&e.key==='s')e.preventDefault()
  else if(!open)return
  else if(e.key==='Enter'&&inBox){e.preventDefault();ask()}
  else if(e.key==='Enter'&&!e.target.closest('button')){e.preventDefault();settle({action:'search'})}
  else if(inBox)return
  else if((e.ctrlKey||e.metaKey)&&e.key==='c'){e.preventDefault();settle({action:document.querySelector('[data-a=copy]').hidden?'shot':'copy'})}
  else if((e.ctrlKey||e.metaKey)&&e.key==='s'){e.preventDefault();settle({action:'save'})}
  else if(e.key==='Delete'||e.key==='Backspace'){e.preventDefault();settle({action:'hide'})}
  // a letter typed anywhere in the bar goes to the box
  else if(e.key.length===1&&!e.ctrlKey&&!e.metaKey&&!e.altKey&&!$('q').hidden)$('qi').focus()
})
$('qi').addEventListener('input',()=>$('q').classList.toggle('typed',!!$('qi').value.trim()))
// the arrow asks, with the question if one was typed, else about what was caught
$('go').addEventListener('click',()=>{const q=$('qi').value.trim();settle(q?{action:'ask',q}:{action:'ask'})})
$('acts').addEventListener('click',(e)=>{
  const a=e.target.closest('button')?.dataset.a;if(!a)return
  settle(a==='close'?null:{action:a})
})
window.lasso=()=>new Promise((r)=>{waiter=r})
// drawn with the right button over the page itself (CircleSearch.watch): its points come from main
window.ink=(p,first)=>{if(first){pts=[];pd='';document.body.classList.add('inking')}for(const q of p)inkTo(q);drawInk(false)}
window.inkClose=()=>{drawInk(true);$('hole').setAttribute('d',d(pts,true));document.body.classList.add('picked');return{pts}}
// shown again: its entrance plays anew
window.show=()=>{document.body.classList.remove('on');void document.body.offsetWidth;document.body.classList.add('on')}
// put away: nothing of this use is left for the next, and whatever waited on the person hears no
window.reset=()=>{settle(null);pts=[];pd='';loopBox=null;drawing=false;unlift();document.body.className='';setMode(boxMode);$('rect').style.display='none'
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
window.outline=(b,pad=4)=>{
  $('rect').style.display='none'
  const o={x:b.x-pad,y:b.y-pad,width:b.width+pad*2,height:b.height+pad*2}
  $('hole').setAttribute('d',rr(o,pad?12:2))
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
window.offer=(b,text,canAsk,canSearch,lensFirst,boxed)=>{
  $('scan').style.display='none'
  $('text').textContent=text
  $('q').hidden=!canAsk||!text;$('qi').value='';$('q').classList.remove('typed')
  document.querySelector('[data-a=search]').hidden=!canSearch||!text
  document.querySelector('[data-a=copy]').hidden=!text
  const first=boxed?'shot':lensFirst?'lens':'search'
  for(const el of $('acts').querySelectorAll('button[data-a]'))el.classList.toggle('main',el.dataset.a===first)
  const bar=$('bar');bar.style.display='block'
  const p=place(bar,b,bar.offsetWidth,bar.offsetHeight)
  // grows out of the selection's edge, from the point nearest it
  bar.style.transformOrigin=(b.x+b.width/2-p.left)+'px '+(p.down?'0':'100%')
  if(!reduce){
    bar.animate([{opacity:0,transform:'translateY('+(p.down?-10:10)+'px) scale(.88)'},{opacity:1,transform:'none'}],
      {duration:420,easing:SPRING})
    // its parts follow, one after another
    let i=0;for(const el of bar.querySelectorAll('#text,#q,#acts>button:not([hidden])'))
      el.animate([{opacity:0,transform:'translateY(6px)'},{opacity:1,transform:'none'}],{duration:320,delay:60+i++*28,easing:SPRING,fill:'backwards'})
  }
  ;($('q').hidden?bar.querySelector('button.main:not([hidden])')||bar.querySelector('button:not([hidden])'):$('qi')).focus()
  return new Promise((r)=>{waiter=r})
}
window.toast=(t)=>{$('bar').style.display='none';$('tt').textContent=t;$('toast').style.display='flex'}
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
  /** The page the overlay is up over, as it was placed (follow). */
  private over: Target | null = null
  /** A loop being drawn with the right button over the page (watch). */
  private ink: {
    gen: number
    t: Target
    pts: Pt[]
    shown: Promise<boolean>
  } | null = null

  constructor(private d: Deps) {
    d.win.on('resize', () => this.close())
    // ponytail: one small renderer kept for the overlay (as the menu's), so it never loads at the moment it is wanted
    setTimeout(() => this.overlay(), 5000)
  }

  /**
   * A loop drawn with the right button held over a page (Windows only: elsewhere the menu opens as the button goes
   * down). Seen here, before the page has the mouse, so it works over any frame in the page (a site inside a frame)
   * and whatever the page does with the right button. The points are the view's (zoom included). A loop let go of
   * keeps the button's release from the page, so no menu opens (Panes' nor the site's); anything less is a
   * right-click as ever.
   */
  watch(wc: WebContents): void {
    if (process.platform !== 'win32') return
    const g = new LoopGesture()
    let batch: Pt[] = []
    let timer: ReturnType<typeof setTimeout> | undefined
    // the stroke's points go to the overlay about once a frame, not once per mouse event
    const flush = (): void => {
      timer = undefined
      if (batch.length) this.inkMore(wc, batch)
      batch = []
    }
    const finish = (loop: boolean): void => {
      clearTimeout(timer)
      flush()
      this.inkEnd(wc, loop)
    }
    wc.on('before-mouse-event', (e, m) => {
      const p = { x: m.x, y: m.y }
      if (m.type === 'mouseDown') {
        // another button pressed mid-stroke: it was not a loop
        if (m.button !== 'right' && g.drawing) finish(false)
        if (m.button === 'right') g.start(p)
        else g.reset()
      } else if (m.type === 'mouseMove') {
        // let go outside the page (no release seen here): over as the pointer comes back without the button
        if (m.modifiers && !m.modifiers.includes('rightbuttondown')) {
          if (g.drawing) finish(false)
          g.reset()
          return
        }
        const s = g.move(p)
        if (s === 'begin') this.inkBegin(wc, [...g.points])
        else if (s === 'draw') {
          batch.push(p)
          timer ??= setTimeout(flush, 16)
        }
      } else if (m.type === 'mouseUp' && m.button === 'right') {
        const drawing = g.drawing
        const { loop } = g.end()
        if (!drawing) return
        finish(loop)
        if (loop) e.preventDefault()
      }
    })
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

  /**
   * The window's design tokens as they are now (the space's colour, light or dark, glass on or off, efficient mode), read from its
   * interface so the overlay is drawn in the same material as Panes' menus and popovers; null if it cannot say.
   */
  private async theme(): Promise<{
    vars: Record<string, string>
    scheme: string
    fx: string
    motion: string
  } | null> {
    const ui = this.d.win.webContents
    if (ui.isDestroyed()) return null
    return (
      ui.executeJavaScript(
        `(() => { const s = getComputedStyle(document.body), vars = {}
          for (const k of ${JSON.stringify(THEME_VARS)}) vars[k] = s.getPropertyValue(k).trim()
          const d = document.documentElement.dataset
          return { vars, scheme: d.scheme === 'light' ? 'light' : 'dark', fx: d.fx === 'low' ? 'low' : '', motion: d.motion === 'off' ? 'off' : 'on' } })()`
      ) as Promise<{ vars: Record<string, string>; scheme: string; fx: string; motion: string }>
    ).catch(() => null)
  }

  /** The overlay over the page, transparent, the live page under it; false if this use ended meanwhile. */
  private async showOver(t: Target, gen: number): Promise<boolean> {
    const { view, ready } = this.overlay()
    const [, theme] = await Promise.all([ready, this.theme()])
    if (gen !== this.gen || this.d.win.isDestroyed()) return false
    view.setBounds(t.bounds)
    raiseViews(this.d.win, view)
    this.over = t
    if (theme)
      await this.js(
        `theme(${JSON.stringify(theme.vars)}, ${JSON.stringify(theme.scheme)}, ${JSON.stringify(theme.fx)}, ${JSON.stringify(theme.motion)})`
      )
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
  private inkBegin(sender: WebContents, first: Pt[]): void {
    if (this.running || this.d.win.isDestroyed()) return
    const t = this.d.target()
    if (!t || t.wc !== sender || t.bounds.width < 40 || t.bounds.height < 40) return
    const gen = ++this.gen
    this.running = true
    const shown = this.showOver(t, gen)
      .then(async (ok) => {
        if (ok) await this.js(`ink(${JSON.stringify(first)}, true)`)
        return ok
      })
      .catch(() => false)
    this.ink = { gen, t, pts: first, shown }
  }

  private inkMore(sender: WebContents, more: Pt[]): void {
    const k = this.ink
    if (!k || k.t.wc !== sender || k.pts.length + more.length > INK_MAX) return
    k.pts.push(...more)
    // after the overlay is up, in order (each waits on the same promise, run in the order they were added)
    void k.shown.then((ok) => {
      if (ok && this.ink === k) void this.js(`ink(${JSON.stringify(more)})`).catch(() => undefined)
    })
  }

  /** Let go: a loop is circle to interact on what it went round; anything less puts the overlay away. */
  private inkEnd(sender: WebContents, loop: boolean): void {
    const k = this.ink
    if (!k || k.t.wc !== sender) return
    this.ink = null
    if (!loop) {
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

  /**
   * After every change of what the window shows (TabManager.onRefresh): the page the overlay is over went away, moved
   * or changed size (the board's preview closed, another tab or a split came up, the sidebar slid), so the overlay,
   * placed and pictured for it, is put away rather than left over whatever is there now.
   */
  follow(): void {
    const was = this.over
    if (!was || !this.running) return
    const t = this.d.target()
    const a = t?.bounds
    const b = was.bounds
    if (
      !t ||
      !a ||
      t.wc !== was.wc ||
      a.x !== b.x ||
      a.y !== b.y ||
      a.width !== b.width ||
      a.height !== b.height
    )
      this.close()
  }

  close(): void {
    this.gen++
    this.running = false
    this.ink = null
    this.over = null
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
    let picked = await js<Picked | null>(inked ? 'inkClose()' : 'lasso()')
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
      const boxed = !!picked.box && !tap
      let box = boxOf(pts)
      if (!tap && !boxed) await js(`scan(${JSON.stringify(box)})`)
      const poly = scalePts(tap ? boxPolygon(box) : pts, 1 / zoom)
      const at = tap
        ? { x: (box.x + box.width / 2) / zoom, y: (box.y + box.height / 2) / zoom }
        : null
      const where = await framed(t.wc, poly, at)
      if (!live()) return
      const found = await where
        .run<ReturnType<typeof regionTextInPage>>(
          `(${regionTextInPage.toString()})(${JSON.stringify(where.poly)}, ${JSON.stringify(where.at)}, ${REGION_TEXT_MAX})`
        )
        .catch(() => ({ text: '', box: null }) as ReturnType<typeof regionTextInPage>)
      if (!live()) return
      if (boxed) await js(`outline(${JSON.stringify(box)}, 0)`)
      else if (found.box) {
        box = {
          x: (found.box.x + where.dx) * zoom,
          y: (found.box.y + where.dy) * zoom,
          width: found.box.width * zoom,
          height: found.box.height * zoom
        }
        await js(`outline(${JSON.stringify(box)})`)
      }
      const text = found.text.trim()
      const offer = await js<Offer>(
        `offer(${JSON.stringify(box)}, ${JSON.stringify(text.slice(0, 600))}, ${canAsk}, true, ${!!found.media || !text}, ${boxed})`
      )
      if (!offer || !live()) return
      if ('pts' in offer) {
        picked = offer
        continue
      }
      await this.act(offer.action, text, crop(shot, box, t.bounds), t, js, where, offer.q)
      return
    }
  }

  private async act(
    action: Action,
    text: string,
    image: NativeImage,
    t: Target,
    js: <T>(code: string) => Promise<T>,
    where: Framed,
    /** What was typed into the bar's box, asked about what was circled. */
    q?: string
  ): Promise<void> {
    if (action === 'hide') {
      this.close()
      // the page back in front with the keyboard, for the Undo pill's Ctrl+Z
      t.wc.focus()
      await where
        .run(
          `(${hideInPage.toString()})(${JSON.stringify(where.poly)}, ${JSON.stringify(where.at)}, ${UNDO_MS})`
        )
        .catch(() => 0)
    } else if (action === 'copy' || action === 'shot') {
      const asText = action === 'copy' && !!text
      if (asText) await clipboard.writeText(text)
      else
        await clipboard.write([
          new ClipboardItem({
            'image/png': new Blob([new Uint8Array(image.toPNG())], { type: 'image/png' })
          })
        ])
      await js(`toast(${JSON.stringify(asText ? 'Text copied' : 'Image copied')})`)
      await new Promise((r) => setTimeout(r, 650))
    } else if (action === 'save') {
      const path = this.d.savePath(shotName(new Date()))
      const ok = await writeFile(path, image.toPNG()).then(
        () => true,
        () => false
      )
      await js(
        `toast(${JSON.stringify(ok ? `Saved ${basename(path)}` : 'Could not save the image')})`
      )
      await new Promise((r) => setTimeout(r, 900))
    } else if (action === 'search') {
      this.close()
      // a Tor page's search stays in Tor, a private page's in a private tab
      this.d.open(text.replace(/\s+/g, ' ').slice(0, 300), t.kind)
    } else if (action === 'ask') {
      this.close()
      this.d.ask(q ? `"${text}"\n\n${q}` : text)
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

/** Where what was circled lives: the top frame, or the frame whose content is under it (a site inside an iframe). */
interface Framed {
  /** Runs a script there (the top frame's in Panes' own world; a frame's in its page's, all WebFrameMain offers). */
  run: <T>(code: string) => Promise<T>
  /** The lasso and the tap, in that frame's CSS px. */
  poly: Pt[]
  at: Pt | null
  /** Where that frame's content starts in the page (CSS px). */
  dx: number
  dy: number
}

// ponytail: one frame deep (a frame inside a frame inside the page is read as the outer one's iframe)
async function framed(wc: WebContents, poly: Pt[], at: Pt | null): Promise<Framed> {
  const top: Framed = {
    run: <T>(code: string) => wc.executeJavaScriptInIsolatedWorld(WORLD, [{ code }]) as Promise<T>,
    poly,
    at,
    dx: 0,
    dy: 0
  }
  const c = at ?? {
    x: boxOf(poly).x + boxOf(poly).width / 2,
    y: boxOf(poly).y + boxOf(poly).height / 2
  }
  const f = await top
    .run<ReturnType<typeof frameAtInPage>>(`(${frameAtInPage.toString()})(${c.x}, ${c.y})`)
    .catch(() => null)
  const frame = f ? wc.mainFrame.frames[f.index] : undefined
  if (!f || !frame || frame.isDestroyed()) return top
  const shift = (p: Pt): Pt => ({ x: p.x - f.x, y: p.y - f.y })
  return {
    run: <T>(code: string) => frame.executeJavaScript(code) as Promise<T>,
    poly: poly.map(shift),
    at: at && shift(at),
    dx: f.x,
    dy: f.y
  }
}

/** "Screenshot 2026-12-12 at 01.03.27.png": sorts by time, no characters a file name cannot hold. */
export function shotName(d: Date): string {
  const p = (n: number): string => String(n).padStart(2, '0')
  return `Screenshot ${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} at ${p(d.getHours())}.${p(d.getMinutes())}.${p(d.getSeconds())}.png`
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
