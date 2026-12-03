import { spawn, execSync } from 'child_process'
const root = `${process.env.APPDATA}/panes/ai/runtime/`
const model = process.env.MODEL ?? 'E:/models/embeddinggemma-300M-Q8_0.gguf'
const variants: Record<string, [string, string[]]> = {
  vulkan: ['b12211-win-vulkan-x64', ['-ngl', '99']],
  vulkanNoMmap: ['b12211-win-vulkan-x64', ['-ngl', '99', '--no-mmap']],
  cpu: ['b12211-win-cpu-x64', []],
  vk512: ['b12211-win-vulkan-x64', ['-ngl', '99', '-ub', '512', '-b', '512']],
  vk256: ['b12211-win-vulkan-x64', ['-ngl', '99', '-ub', '256', '-b', '256']],
  vkNgl0: ['b12211-win-vulkan-x64', ['-ngl', '0']],
  cpuUb512: ['b12211-win-cpu-x64', ['-ub', '512', '-b', '512']]
}
const only = process.argv[2]
for (const [name, [dir, extra]] of Object.entries(variants)) {
  if (only && name !== only) continue
  const bin = execSync(`find "${root}${dir}" -name llama-server.exe`).toString().trim()
  const port = 51999
  const args = [
    '-m',
    model,
    '--host',
    '127.0.0.1',
    '--port',
    String(port),
    '-c',
    '1024',
    '-np',
    '1',
    '--no-webui',
    '-t',
    '4',
    '-tb',
    '8',
    '--embeddings',
    '-ub',
    '1024',
    '-b',
    '1024',
    '--cache-ram',
    '0',
    ...extra
  ]
  const p = spawn(bin, args, { stdio: 'ignore', windowsHide: true })
  const t0 = Date.now()
  for (;;) {
    try {
      if ((await fetch(`http://127.0.0.1:${port}/health`)).ok) break
    } catch {}
    await Bun.sleep(100)
  }
  const up = Date.now() - t0
  const text = 'lorem ipsum dolor sit amet '.repeat(80)
  const t1 = Date.now()
  for (let i = 0; i < 5; i++)
    await fetch(`http://127.0.0.1:${port}/v1/embeddings`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ input: [text], model: 'x' })
    })
  const per = (Date.now() - t1) / 5
  await Bun.sleep(500)
  const mem = execSync(
    `powershell -NoProfile -c "$p=Get-Process -Id ${p.pid}; '{0:N0} {1:N0}' -f ($p.WorkingSet64/1MB),($p.PrivateMemorySize64/1MB)"`
  )
    .toString()
    .trim()
  console.log(`${name}: start ${up}ms, embed ~${per}ms/req, WS/Priv MB ${mem}`)
  p.kill()
  await Bun.sleep(800)
}
