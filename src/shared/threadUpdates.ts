import { sessionKey, type SessionRef, type SessionThread, type Thread, type ThreadItem } from './thread'
import { threadChanges, type ThreadChanges } from './threadChanges'

/** Only recorded rows can be omitted. Everything else, including the question and queue, is current on every read. */
export type ThreadUpdate =
  | { revision: number; data: SessionThread }
  | { revision: number; base: number; data: Omit<SessionThread, 'thread'>; thread: Omit<Thread, 'items'>; changes: ThreadChanges }

let sequence = 0

/** One window's last read. Hold references to the record's immutable rows, never a copy or a list of past sessions. */
export class ThreadUpdates {
  private latest?: { key: string; revision: number }
  private previous?: { key: string; resolved: string; revision: number; items: ThreadItem[] }

  clear(ref?: SessionRef) {
    const key = ref && sessionKey(ref)
    if (!key || this.previous?.key === key) this.previous = undefined
    if (!key || this.latest?.key === key) this.latest = undefined
  }

  async read(ref: SessionRef, base: number | null, load: () => Promise<SessionThread>): Promise<ThreadUpdate> {
    const revision = ++sequence
    const key = sessionKey(ref)
    this.latest = { key, revision }
    if (this.previous?.key !== key || base === null) this.previous = undefined
    const data = await load()
    // A slower read finishing after a switch or unwatch must not repopulate the slot.
    if (revision !== this.latest?.revision) return { revision, data }
    const previous = this.previous
    const resolved = sessionKey(data.ref)
    const { thread, ...rest } = data
    this.previous = thread ? { key, resolved, revision, items: thread.items } : undefined
    // An outside session can become a run under the same requested ref.
    if (!thread || !previous || previous.resolved !== resolved || previous.revision !== base) {
      return { revision, data }
    }
    const { items, ...fields } = thread
    return { revision, base, data: rest, thread: fields, changes: threadChanges(previous.items, items) }
  }
}
