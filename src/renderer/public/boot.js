// Runs before the first paint. The window's colours, light or dark, and its scale are only worked out once the app has
// started and asked which space it is in, so until then the page would be the default dark one, then jump. This puts the
// last theme back at once: App.tsx saves it here (see the effect that sets the theme variables).
try {
  var boot = JSON.parse(localStorage.getItem('panes:boot') || 'null')
  if (boot && boot.vars && typeof boot.vars === 'object') {
    var root = document.documentElement
    for (var name in boot.vars) root.style.setProperty(name, String(boot.vars[name]))
    if (boot.scheme === 'dark' || boot.scheme === 'light') root.dataset.scheme = boot.scheme
  }
  // the effects mode main sets once the page has loaded (efficient mode has an opaque window and no layout animation)
  var fx = localStorage.getItem('panes:fx')
  if (fx === 'low' || fx === 'full') document.documentElement.dataset.fx = fx
  // frosted glass (Settings), set by main on every Panes page (main/uiFx.ts)
  if (localStorage.getItem('panes:glass') === 'on') document.documentElement.dataset.glass = 'on'
  // animations off (Settings), from the first paint
  if (localStorage.getItem('panes:motion') === 'off')
    document.documentElement.dataset.motion = 'off'
  if (localStorage.getItem('panes:tips') === 'off') document.documentElement.dataset.tips = 'off'
  if (localStorage.getItem('panes:keys') === 'on') document.documentElement.dataset.keys = 'on'
  // closed on the canvas board: the app opens straight onto it, without painting the tabs first (App.tsx, BOOT_BOARD)
  if (localStorage.getItem('panes:board') === '1') document.documentElement.dataset.board = '1'
} catch {
  // no saved theme, or storage is not available: the app sets it as soon as it has started
}
