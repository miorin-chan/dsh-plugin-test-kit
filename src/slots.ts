import type { ReadableSource } from './observable.js'

/** Convert a standard-source hook key (e.g. `preferences`) to its React prop name (`usePreferences`). */
export function standardHookPropName(name: string): string {
  return name.length === 0 ? 'use' : `use${name[0]!.toUpperCase()}${name.slice(1)}`
}

/** Structural slot registration metadata matching DSH's `SlotRegistry.register`. */
export interface TestSlotEntryOptions {
  readonly name: string
  readonly id?: string
  readonly key?: string
  readonly order?: number
  readonly priority?: number
  readonly locale?: string
  readonly select?: (props: Record<string, unknown>) => unknown
  readonly inject?: () => Record<string, unknown> & {
    readonly hooks?: Readonly<Record<string, ReadableSource<any>>>
  }
  readonly [extra: string]: unknown
}

/** One entry stored inside {@link TestSlotRegistry}. */
export interface TestStoredSlotEntry<P = any> {
  readonly options: TestSlotEntryOptions
  readonly component: (props: P) => any
}

/** Return value accepted by {@link TestSlotRegistry.inject} callbacks. */
export type SlotInjectionDisposer = void | (() => void) | Iterable<() => void>

/** Options for {@link createTestSlotRegistry}. */
export interface TestSlotRegistryOptions {
  readonly declaredSlots?: 'all' | Iterable<string>
  readonly onChanged?: (slotName: string) => void
}

/** Minimal structural stand-in for DSH's `SlotRegistry`. */
export interface TestSlotRegistry {
  register<P = any>(options: TestSlotEntryOptions, component: (props: P) => any): () => void
  registerFactory<P = any>(options: TestSlotEntryOptions, component: (props: P) => any): () => void
  factory(name: string): TestStoredSlotEntry | undefined
  inject(slotName: string, callback: () => SlotInjectionDisposer): () => void
  declareSlot(slotName: string): void
  undeclareSlot(slotName: string): void
  entries(slotName: string): readonly TestStoredSlotEntry[]
  entriesOfSlot(slotName: string): readonly TestStoredSlotEntry[]
  get(slotName: string): TestStoredSlotEntry | undefined
  require(slotName: string): TestStoredSlotEntry
  has(slotName: string): boolean
  getVersion(slotName: string): number
  subscribe(slotName: string, listener: () => void): () => void
  readonly size: number
  readonly factorySize: number
  readonly pendingInjectCount: number
  readonly listenerCount: number
}

const EMPTY_ENTRIES: readonly TestStoredSlotEntry[] = Object.freeze([])

function runSlotDisposer(disposer: SlotInjectionDisposer): void {
  if (typeof disposer === 'function') {
    disposer()
    return
  }
  if (disposer !== undefined) {
    const cleanups = [...disposer]
    for (let i = cleanups.length - 1; i >= 0; i -= 1) cleanups[i]!()
  }
}

interface SlotWaiter {
  readonly slotName: string
  readonly callback: () => SlotInjectionDisposer
  active: boolean
  mounted: boolean
  disposer: SlotInjectionDisposer
}

/** Create a structural `SlotRegistry` stand-in supporting ordering, deferred declarations, and subscriptions. */
export function createTestSlotRegistry(options?: TestSlotRegistryOptions): TestSlotRegistry {
  const declareAll = options?.declaredSlots === undefined || options.declaredSlots === 'all'
  const declared = new Set<string>(declareAll || options?.declaredSlots === undefined ? [] : options.declaredSlots)
  const slots = new Map<string, TestStoredSlotEntry[]>()
  const factories = new Map<string, TestStoredSlotEntry>()
  const versions = new Map<string, number>()
  const listeners = new Map<string, Set<() => void>>()
  const waiters = new Set<SlotWaiter>()

  const isDeclared = (slotName: string): boolean => declareAll || declared.has(slotName)

  const mountWaiter = (waiter: SlotWaiter): void => {
    if (!waiter.active || waiter.mounted || !isDeclared(waiter.slotName)) return
    waiter.mounted = true
    try {
      waiter.disposer = waiter.callback()
    } catch (error) {
      waiter.mounted = false
      waiter.disposer = undefined
      throw error
    }
  }

  const unmountWaiter = (waiter: SlotWaiter): void => {
    if (!waiter.mounted) return
    waiter.mounted = false
    const current = waiter.disposer
    waiter.disposer = undefined
    runSlotDisposer(current)
  }

  const emitChange = (slotName: string): void => {
    versions.set(slotName, (versions.get(slotName) ?? 0) + 1)
    const set = listeners.get(slotName)
    if (set !== undefined) {
      for (const listener of [...set]) {
        if (set.has(listener)) listener()
      }
    }
    options?.onChanged?.(slotName)
  }

  const entriesOfSlot = (slotName: string): readonly TestStoredSlotEntry[] => {
    const list = slots.get(slotName)
    if (list === undefined || list.length === 0) return EMPTY_ENTRIES
    return [...list].sort((left, right) => {
      const priorityDiff = (left.options.priority ?? 0) - (right.options.priority ?? 0)
      if (priorityDiff !== 0) return priorityDiff
      return (left.options.order ?? 0) - (right.options.order ?? 0)
    })
  }

  return {
    register(entryOptions, component) {
      const slotName = entryOptions.name
      const entry: TestStoredSlotEntry = { options: entryOptions, component }
      const current = slots.get(slotName) ?? []
      slots.set(slotName, [...current, entry])
      emitChange(slotName)
      let active = true
      return () => {
        if (!active) return
        active = false
        const list = slots.get(slotName)
        if (list === undefined) return
        const next = list.filter(item => item !== entry)
        if (next.length === 0) slots.delete(slotName)
        else slots.set(slotName, next)
        emitChange(slotName)
      }
    },
    registerFactory(entryOptions, component) {
      const factoryName = entryOptions.name
      if (factories.has(factoryName)) {
        throw new Error(`slot factory "${factoryName}" already has a definition`)
      }
      const entry: TestStoredSlotEntry = { options: entryOptions, component }
      factories.set(factoryName, entry)
      let active = true
      return () => {
        if (!active) return
        active = false
        if (factories.get(factoryName) === entry) {
          factories.delete(factoryName)
        }
      }
    },
    factory: name => factories.get(name),
    inject(slotName, callback) {
      const waiter: SlotWaiter = {
        slotName,
        callback,
        active: true,
        mounted: false,
        disposer: undefined,
      }
      waiters.add(waiter)
      try {
        mountWaiter(waiter)
      } catch (error) {
        waiter.active = false
        waiters.delete(waiter)
        throw error
      }
      return () => {
        if (!waiter.active) return
        waiter.active = false
        waiters.delete(waiter)
        unmountWaiter(waiter)
      }
    },
    declareSlot(slotName) {
      if (declareAll || declared.has(slotName)) return
      declared.add(slotName)
      for (const waiter of [...waiters]) {
        if (waiter.slotName === slotName) mountWaiter(waiter)
      }
    },
    undeclareSlot(slotName) {
      if (declareAll || !declared.has(slotName)) return
      declared.delete(slotName)
      for (const waiter of [...waiters].reverse()) {
        if (waiter.slotName === slotName) unmountWaiter(waiter)
      }
    },
    entries: slotName => slots.get(slotName) ?? EMPTY_ENTRIES,
    entriesOfSlot,
    get: slotName => entriesOfSlot(slotName)[0],
    require(slotName) {
      const entry = entriesOfSlot(slotName)[0]
      if (entry === undefined) throw new Error(`Expected slot "${slotName}" to have a registered entry`)
      return entry
    },
    has: slotName => (slots.get(slotName)?.length ?? 0) > 0,
    getVersion: slotName => versions.get(slotName) ?? 0,
    subscribe(slotName, listener) {
      let set = listeners.get(slotName)
      if (set === undefined) {
        set = new Set<() => void>()
        listeners.set(slotName, set)
      }
      set.add(listener)
      let active = true
      return () => {
        if (!active) return
        active = false
        const current = listeners.get(slotName)
        if (current === undefined) return
        current.delete(listener)
        if (current.size === 0) listeners.delete(slotName)
      }
    },
    get size() {
      let count = 0
      for (const list of slots.values()) count += list.length
      return count
    },
    get factorySize() {
      return factories.size
    },
    get pendingInjectCount() {
      let count = 0
      for (const waiter of waiters) {
        if (waiter.active && !waiter.mounted) count += 1
      }
      return count
    },
    get listenerCount() {
      let count = 0
      for (const set of listeners.values()) count += set.size
      return count
    },
  }
}
