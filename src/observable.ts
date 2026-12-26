/** Minimal read-only snapshot source compatible with `useSyncExternalStore`. */
export interface ReadableSource<T> {
  getSnapshot(): T
  subscribe(listener: () => void): () => void
}

/** Mutable snapshot source for driving plugin state and subscriptions in unit tests. */
export interface ObservableSource<T> extends ReadableSource<T> {
  set(next: T | ((previous: T) => T)): void
  publish(next: T): void
  readonly listenerCount: number
}

/**
 * Create an immutable-snapshot observable source.
 * Uses `Object.is` to skip duplicate notifications and guards listener iteration against
 * unsubscribe-during-emit.
 */
export function createObservableSource<T>(initial: T): ObservableSource<T> {
  let current = initial
  const listeners = new Set<() => void>()

  const notify = (): void => {
    for (const listener of [...listeners]) {
      if (listeners.has(listener)) listener()
    }
  }

  const set = (next: T | ((previous: T) => T)): void => {
    const resolved = typeof next === 'function'
      ? (next as (previous: T) => T)(current)
      : next
    if (Object.is(current, resolved)) return
    current = resolved
    notify()
  }

  return {
    getSnapshot: () => current,
    subscribe(listener) {
      listeners.add(listener)
      let active = true
      return () => {
        if (!active) return
        active = false
        listeners.delete(listener)
      }
    },
    set,
    publish(next) {
      set(() => next)
    },
    get listenerCount() {
      return listeners.size
    },
  }
}
