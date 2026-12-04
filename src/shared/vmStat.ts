/**
 * The memory macOS can hand out now, from `vm_stat`'s output, in bytes; null if it cannot be read. macOS keeps memory
 * busy as file cache and compressed pages, so the truly free pages (os.freemem() there) are a fraction of what is
 * available: a 16 GB Mac at rest reported well under 3 GB "free". Free, inactive, speculative and purgeable pages are
 * all given up on demand (about what Activity Monitor counts as not under pressure).
 */
export function vmStatAvailable(out: string): number | null {
  const page = Number(/page size of (\d+) bytes/.exec(out)?.[1])
  if (!page) return null
  const pages = (name: string): number =>
    Number(new RegExp('Pages ' + name + ':\\s+(\\d+)').exec(out)?.[1] ?? 0)
  const free = pages('free')
  if (!free && !pages('inactive')) return null
  return (free + pages('inactive') + pages('speculative') + pages('purgeable')) * page
}
