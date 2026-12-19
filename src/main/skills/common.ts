const warned = new Set<string>()

/** Logs `message` once per `key` for this process, so a skill read on every turn does not repeat its warning. */
export function warnOnce(key: string, message: string, log: (message: string) => void = console.warn): void {
  if (warned.has(key)) return
  if (warned.size >= 1_000) warned.clear()
  warned.add(key)
  log(`[orbit] ${message}`)
}

/** Maps `items` through `fn`, at most `limit` at once, keeping their order. */
export async function mapLimited<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length)
  let next = 0
  const worker = async () => {
    while (next < items.length) {
      const i = next++
      out[i] = await fn(items[i]!)
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
  return out
}
