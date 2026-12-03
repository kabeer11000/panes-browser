/**
 * Windows: a process's private memory (what it alone holds, as Task Manager's "Memory" column shows), for processes
 * Chromium's own metrics do not cover (the local AI servers, see ai/runtime.ts). Uses koffi, like trim.ts. Elsewhere,
 * or when the call fails: 0.
 */
type Fn = (...args: unknown[]) => unknown
let api: { open: Fn; info: Fn; close: Fn; size: number } | null | undefined

interface Counters {
  cb: number
  PrivateUsage: number | bigint
}

export function privateBytes(pid: number): number {
  if (process.platform !== 'win32' || pid <= 0) return 0
  if (api === undefined) {
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const koffi = require('koffi')
      const k32 = koffi.load('kernel32.dll')
      // PROCESS_MEMORY_COUNTERS_EX
      const counters = koffi.struct('PANES_PMC_EX', {
        cb: 'uint32',
        PageFaultCount: 'uint32',
        PeakWorkingSetSize: 'size_t',
        WorkingSetSize: 'size_t',
        QuotaPeakPagedPoolUsage: 'size_t',
        QuotaPagedPoolUsage: 'size_t',
        QuotaPeakNonPagedPoolUsage: 'size_t',
        QuotaNonPagedPoolUsage: 'size_t',
        PagefileUsage: 'size_t',
        PeakPagefileUsage: 'size_t',
        PrivateUsage: 'size_t'
      })
      api = {
        open: k32.func('void * __stdcall OpenProcess(uint32 access, int inherit, uint32 pid)'),
        info: k32.func(
          'int __stdcall K32GetProcessMemoryInfo(void *h, _Out_ PANES_PMC_EX *c, uint32 cb)'
        ),
        close: k32.func('int __stdcall CloseHandle(void *h)'),
        size: koffi.sizeof(counters)
      }
    } catch {
      api = null
    }
  }
  if (!api) return 0
  // PROCESS_QUERY_LIMITED_INFORMATION: all GetProcessMemoryInfo needs
  const h = api.open(0x1000, 0, pid)
  if (!h) return 0
  try {
    const c: Counters = { cb: api.size, PrivateUsage: 0 }
    if (api.info(h, c, api.size) === 0) return 0
    return Number(c.PrivateUsage)
  } catch {
    return 0
  } finally {
    api.close(h)
  }
}
