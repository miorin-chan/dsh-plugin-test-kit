import { createObservableSource } from './observable.js'

/** Sync status mirroring DSH's `ConfigFormSnapshot['status']`. */
export type TestConfigFormStatus = 'loading' | 'ready' | 'unavailable'

/** Immutable snapshot matching DSH's `ConfigFormSnapshot<T>`. */
export interface TestConfigFormSnapshot<T> {
  readonly status: TestConfigFormStatus
  readonly value: T | undefined
  readonly base: unknown
  readonly user: Readonly<Record<string, unknown>>
  readonly revision: number | undefined
  readonly writable: boolean
}

/** One recorded mutation operation on a {@link TestConfigForm}. */
export interface ConfigFormWriteRecord {
  readonly kind: 'set' | 'unset' | 'mutate'
  readonly field?: string
  readonly value?: unknown
  readonly ops?: readonly unknown[]
  readonly expectedRevision?: number
}

/** Path operation matching DSH's `SettingsPathOpView` structurally. */
export interface TestConfigPathOp {
  readonly path: readonly string[]
  readonly value?: unknown
  readonly unset?: boolean
}

/** Options for {@link createTestConfigForm}. */
export interface TestConfigFormOptions<T> {
  readonly status?: TestConfigFormStatus
  readonly writable?: boolean
  readonly base?: unknown
  readonly user?: Readonly<Record<string, unknown>>
  readonly revision?: number
  readonly rejectWrites?: boolean
  readonly onSet?: (field: string, value: unknown, form: TestConfigForm<T>) => boolean | Promise<boolean>
}

/** Minimal structural stand-in for DSH's `ConfigForm<T>`. */
export interface TestConfigForm<T = Record<string, unknown>> {
  getSnapshot(): TestConfigFormSnapshot<T>
  subscribe(listener: () => void): () => void
  set(field: string, value: unknown): Promise<boolean>
  unset(field: string): Promise<boolean>
  mutate(ops: readonly TestConfigPathOp[], expectedRevision?: number): Promise<boolean>
  publish(next: Partial<TestConfigFormSnapshot<T>> | ((previous: TestConfigFormSnapshot<T>) => TestConfigFormSnapshot<T>)): void
  replaceValue(value: T | undefined): void
  setWritable(writable: boolean): void
  setStatus(status: TestConfigFormStatus): void
  setRejectWrites(reject: boolean): void
  clearWrites(): void
  readonly writes: readonly ConfigFormWriteRecord[]
  readonly setCalls: ReadonlyArray<readonly [string, unknown]>
  readonly listenerCount: number
}

/** Registry stand-in for DSH's `configForms` service. */
export interface TestConfigForms {
  get<T = Record<string, unknown>>(namespace: string): TestConfigForm<T>
  register<T = Record<string, unknown>>(namespace: string, form: TestConfigForm<T>): TestConfigForm<T>
  has(namespace: string): boolean
  readonly listenerCount: number
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function cloneRecord(value: unknown): Record<string, unknown> {
  return isPlainObject(value) ? { ...value } : {}
}

function applyPathOp(target: Record<string, unknown>, op: TestConfigPathOp): Record<string, unknown> {
  const [head, ...rest] = op.path
  if (head === undefined) return target
  const next = { ...target }
  if (rest.length === 0) {
    if (op.unset === true) delete next[head]
    else next[head] = op.value
    return next
  }
  const child = cloneRecord(next[head])
  next[head] = applyPathOp(child, { ...op, path: rest })
  return next
}

function readPath(source: unknown, path: readonly string[]): unknown {
  let current = source
  for (const segment of path) {
    if (!isPlainObject(current) || !Object.hasOwn(current, segment)) return undefined
    current = current[segment]
  }
  return current
}

/** Create a structural `ConfigForm<T>` stand-in with write recording and rejection controls. */
export function createTestConfigForm<T = Record<string, unknown>>(
  initialValue?: T,
  options?: TestConfigFormOptions<T>,
): TestConfigForm<T> {
  let rejectWrites = options?.rejectWrites === true
  const writes: ConfigFormWriteRecord[] = []
  const setCalls: Array<readonly [string, unknown]> = []

  const initialSnapshot: TestConfigFormSnapshot<T> = {
    status: options?.status ?? (initialValue === undefined ? 'loading' : 'ready'),
    value: initialValue,
    base: options?.base ?? initialValue,
    user: { ...(options?.user ?? {}) },
    revision: options?.revision ?? (initialValue === undefined ? undefined : 1),
    writable: options?.writable ?? true,
  }
  const source = createObservableSource<TestConfigFormSnapshot<T>>(initialSnapshot)

  const form: TestConfigForm<T> = {
    getSnapshot: () => source.getSnapshot(),
    subscribe: listener => source.subscribe(listener),
    async set(field, value) {
      writes.push({ kind: 'set', field, value })
      setCalls.push([field, value])
      if (options?.onSet !== undefined) return options.onSet(field, value, form)
      const current = source.getSnapshot()
      if (rejectWrites || !current.writable || current.status !== 'ready') return false
      const nextValue = { ...cloneRecord(current.value), [field]: value } as T
      const nextUser = { ...current.user, [field]: value }
      source.publish({
        ...current,
        value: nextValue,
        user: nextUser,
        revision: (current.revision ?? 0) + 1,
      })
      return true
    },
    async unset(field) {
      writes.push({ kind: 'unset', field })
      const current = source.getSnapshot()
      if (rejectWrites || !current.writable || current.status !== 'ready') return false
      const nextUser = { ...current.user }
      delete nextUser[field]
      const nextValue = cloneRecord(current.value)
      if (isPlainObject(current.base) && Object.hasOwn(current.base, field)) {
        nextValue[field] = current.base[field]
      } else {
        delete nextValue[field]
      }
      source.publish({
        ...current,
        value: nextValue as T,
        user: nextUser,
        revision: (current.revision ?? 0) + 1,
      })
      return true
    },
    async mutate(ops, expectedRevision) {
      writes.push({ kind: 'mutate', ops: [...ops], expectedRevision })
      const current = source.getSnapshot()
      if (rejectWrites || !current.writable || current.status !== 'ready') return false
      if (expectedRevision !== undefined && current.revision !== expectedRevision) return false
      let nextValue = cloneRecord(current.value)
      let nextUser = { ...current.user }
      for (const op of ops) {
        if (op.unset === true) {
          nextUser = applyPathOp(nextUser, op)
          const fallback = readPath(current.base, op.path)
          nextValue = fallback !== undefined
            ? applyPathOp(nextValue, { path: op.path, value: fallback })
            : applyPathOp(nextValue, op)
        } else {
          nextUser = applyPathOp(nextUser, op)
          nextValue = applyPathOp(nextValue, op)
        }
      }
      source.publish({
        ...current,
        value: nextValue as T,
        user: nextUser,
        revision: (current.revision ?? 0) + 1,
      })
      return true
    },
    publish(next) {
      const current = source.getSnapshot()
      const resolved = typeof next === 'function' ? next(current) : { ...current, ...next }
      source.publish(resolved)
    },
    replaceValue(value) {
      const current = source.getSnapshot()
      source.publish({ ...current, value })
    },
    setWritable(writable) {
      const current = source.getSnapshot()
      source.publish({ ...current, writable })
    },
    setStatus(status) {
      const current = source.getSnapshot()
      source.publish({ ...current, status })
    },
    setRejectWrites(reject) {
      rejectWrites = reject
    },
    clearWrites() {
      writes.length = 0
      setCalls.length = 0
    },
    get writes() {
      return writes
    },
    get setCalls() {
      return setCalls
    },
    get listenerCount() {
      return source.listenerCount
    },
  }

  return form
}

/** Create a structural `configForms` service stand-in backed by {@link TestConfigForm} instances. */
export function createTestConfigForms(
  initial?: Readonly<Record<string, TestConfigForm<any>>>,
  options?: { readonly strict?: boolean },
): TestConfigForms {
  const forms = new Map<string, TestConfigForm<any>>(Object.entries(initial ?? {}))
  const strict = options?.strict === true

  return {
    get<T = Record<string, unknown>>(namespace: string): TestConfigForm<T> {
      const existing = forms.get(namespace)
      if (existing !== undefined) return existing as TestConfigForm<T>
      if (strict) throw new Error(`Unknown configForm namespace "${namespace}"`)
      const created = createTestConfigForm<T>()
      forms.set(namespace, created)
      return created
    },
    register<T = Record<string, unknown>>(namespace: string, form: TestConfigForm<T>): TestConfigForm<T> {
      forms.set(namespace, form)
      return form
    },
    has: namespace => forms.has(namespace),
    get listenerCount() {
      let count = 0
      for (const form of forms.values()) count += form.listenerCount
      return count
    },
  }
}
