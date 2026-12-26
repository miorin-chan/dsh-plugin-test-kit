/** Read/write fault configuration for {@link MemoryStorage}. */
export interface MemoryStorageFaults {
  readonly read?: boolean
  readonly write?: boolean
}

/** Mutation event delivered by {@link MemoryStorageOptions.onMutate}. */
export interface MemoryStorageMutation {
  readonly key: string | null
  readonly oldValue: string | null
  readonly newValue: string | null
}

/** Options for {@link createMemoryStorage}. */
export interface MemoryStorageOptions {
  readonly onMutate?: (mutation: MemoryStorageMutation) => void
}

/** In-memory `Storage` implementation with fault injection and write counting. */
export interface MemoryStorage extends Storage {
  snapshot(): Record<string, string>
  readonly writes: number
  setBlocked(blocked: boolean | MemoryStorageFaults): void
}

/** Create an isolated in-memory `Storage` stand-in with optional read/write fault injection. */
export function createMemoryStorage(
  initial?: Readonly<Record<string, string>>,
  options?: MemoryStorageOptions,
): MemoryStorage {
  const data = new Map<string, string>(Object.entries(initial ?? {}))
  let readBlocked = false
  let writeBlocked = false
  let writeCount = 0

  const assertReadable = (): void => {
    if (readBlocked) throw new Error('Storage read blocked')
  }

  const assertWritable = (): void => {
    if (writeBlocked) throw new Error('QuotaExceededError')
  }

  const emit = (mutation: MemoryStorageMutation): void => {
    options?.onMutate?.(mutation)
  }

  return {
    get length() {
      assertReadable()
      return data.size
    },
    get writes() {
      return writeCount
    },
    clear() {
      assertWritable()
      if (data.size === 0) return
      data.clear()
      writeCount += 1
      emit({ key: null, oldValue: null, newValue: null })
    },
    getItem(key) {
      assertReadable()
      const k = String(key)
      return data.has(k) ? data.get(k)! : null
    },
    key(index) {
      assertReadable()
      if (!Number.isFinite(index) || index < 0) return null
      const keys = [...data.keys()]
      return index < keys.length ? keys[index]! : null
    },
    removeItem(key) {
      assertWritable()
      const k = String(key)
      if (!data.has(k)) return
      const oldValue = data.get(k)!
      data.delete(k)
      writeCount += 1
      emit({ key: k, oldValue, newValue: null })
    },
    setItem(key, value) {
      assertWritable()
      const k = String(key)
      const v = String(value)
      const oldValue = data.has(k) ? data.get(k)! : null
      data.set(k, v)
      writeCount += 1
      emit({ key: k, oldValue, newValue: v })
    },
    snapshot() {
      return Object.fromEntries(data.entries())
    },
    setBlocked(blocked) {
      if (typeof blocked === 'boolean') {
        readBlocked = blocked
        writeBlocked = blocked
      } else {
        readBlocked = blocked.read === true
        writeBlocked = blocked.write === true
      }
    },
  }
}
