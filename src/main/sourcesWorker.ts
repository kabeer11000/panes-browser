import { parentPort, workerData } from 'node:worker_threads'
import { spawn } from 'child_process'
import { parseAnswer } from '@shared/sourceHelper'
import type { ScreenSource } from '@shared/types'

/**
 * Starts the screen-listing helper (see shared/sourceHelper.ts) and reads its answer, off the main thread: starting a
 * process on Windows takes 40-90 ms of the thread that starts it. One job per worker.
 */

export interface SourcesJob {
  exe: string
  args: string[]
  env: Record<string, string | undefined>
  timeoutMs: number
  maxOutput: number
}

/** The helper's sources, or null when it failed, said nothing usable or ran out of time. */
export type SourcesReply = ScreenSource[] | null

function run({ exe, args, env, timeoutMs, maxOutput }: SourcesJob): Promise<SourcesReply> {
  return new Promise((resolve) => {
    let out = ''
    let settled = false
    const child = spawn(exe, args, { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true, env })
    const finish = (value: SourcesReply): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(value)
    }
    const timer = setTimeout(() => {
      child.kill()
      finish(null)
    }, timeoutMs)
    child.stdout?.setEncoding('utf8')
    child.stdout?.on('data', (chunk: string) => {
      out += chunk
      if (out.length > maxOutput) {
        child.kill()
        finish(null)
      }
    })
    child.on('error', () => finish(null))
    // 'close', not 'exit': the answer may still be in the pipe when the process has gone.
    child.on('close', (code) => finish(code === 0 ? parseAnswer(out) : null))
  })
}

run(workerData as SourcesJob).then(
  (reply) => parentPort?.postMessage(reply satisfies SourcesReply),
  () => parentPort?.postMessage(null satisfies SourcesReply)
)
