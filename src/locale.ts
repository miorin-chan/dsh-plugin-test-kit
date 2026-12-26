import { AssertionError } from 'node:assert'

/** The eight locale IDs maintained across DSH plugins. */
export const DSH_LOCALES = ['en', 'zh', 'ja', 'de', 'es', 'fr', 'pt', 'ru'] as const

/** One built-in DSH locale identifier. */
export type DshLocaleId = (typeof DSH_LOCALES)[number]

/** Flat translation dictionary mapping message keys to template strings. */
export type LocaleDictionary = Readonly<Record<string, string>>

/** Complete eight-locale dictionary table sharing key union `K`. */
export type EightLocaleTable<K extends string = string> = Readonly<Record<DshLocaleId, Readonly<Record<K, string>>>>

/** Validation options for {@link validateEightLocaleParity} and {@link assertEightLocaleParity}. */
export interface LocaleParityOptions {
  readonly allowEmpty?: boolean
  readonly checkPlaceholders?: boolean
}

const PLACEHOLDER_RE = /\{([a-zA-Z0-9_]+)\}/g

/** Extract sorted unique `{placeholder}` names from a localization template string. */
export function extractPlaceholders(template: string): string[] {
  const names = new Set<string>()
  for (const match of template.matchAll(PLACEHOLDER_RE)) {
    const token = match[1]
    if (token !== undefined) names.add(token)
  }
  return [...names].sort()
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function sameStringList(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((item, index) => item === right[index])
}

/**
 * Inspect an eight-locale dictionary table and return all parity diagnostics.
 * Returns an empty array when all eight locales share identical keys, non-blank strings
 * (unless `allowEmpty` is set), and matching `{placeholder}` sets.
 */
export function validateEightLocaleParity(dicts: unknown, options?: LocaleParityOptions): string[] {
  if (!isPlainRecord(dicts)) return ['expected locale table to be a non-null object']
  const allowEmpty = options?.allowEmpty === true
  const checkPlaceholders = options?.checkPlaceholders !== false
  const problems: string[] = []

  const actualLocales = Object.keys(dicts)
  const expectedSet = new Set<string>(DSH_LOCALES)
  for (const locale of DSH_LOCALES) {
    if (!Object.hasOwn(dicts, locale)) problems.push(`missing locale "${locale}"`)
  }
  for (const locale of actualLocales) {
    if (!expectedSet.has(locale)) problems.push(`unexpected locale "${locale}"`)
  }

  const base = dicts.en
  if (!isPlainRecord(base)) {
    problems.push('locale "en" must be a non-null dictionary object')
    return problems
  }
  const baseKeys = Object.keys(base).sort()

  for (const locale of DSH_LOCALES) {
    if (!Object.hasOwn(dicts, locale)) continue
    const table = dicts[locale]
    if (!isPlainRecord(table)) {
      problems.push(`locale "${locale}" must be a non-null dictionary object`)
      continue
    }
    const keys = Object.keys(table).sort()
    for (const key of baseKeys) {
      if (!Object.hasOwn(table, key)) problems.push(`locale "${locale}" is missing key "${key}"`)
    }
    for (const key of keys) {
      if (!Object.hasOwn(base, key)) problems.push(`locale "${locale}" has extra key "${key}"`)
    }
    for (const key of keys) {
      const value = table[key]
      if (typeof value !== 'string') {
        problems.push(`locale "${locale}" key "${key}" must be a string`)
        continue
      }
      if (!allowEmpty && value.trim().length === 0) {
        problems.push(`locale "${locale}" key "${key}" must not be blank`)
      }
      if (checkPlaceholders && Object.hasOwn(base, key) && typeof base[key] === 'string') {
        const expectedTokens = extractPlaceholders(base[key]!)
        const actualTokens = extractPlaceholders(value)
        if (!sameStringList(expectedTokens, actualTokens)) {
          problems.push(
            `locale "${locale}" key "${key}" placeholders [${actualTokens.join(', ')}] `
            + `do not match "en" [${expectedTokens.join(', ')}]`,
          )
        }
      }
    }
  }

  return problems
}

/** Assert that `dicts` is a complete, consistent eight-locale dictionary table. */
export function assertEightLocaleParity<K extends string = string>(
  dicts: unknown,
  options?: LocaleParityOptions,
): asserts dicts is EightLocaleTable<K> {
  const problems = validateEightLocaleParity(dicts, options)
  if (problems.length > 0) {
    throw new AssertionError({
      message: `Eight-locale parity check failed:\n- ${problems.join('\n- ')}`,
      actual: problems,
      expected: [],
      operator: 'assertEightLocaleParity',
    })
  }
}

/** One selectable locale entry in {@link TestLocaleSnapshot}. */
export interface TestLocaleDefinition {
  readonly id: string
  readonly label: string
  readonly fallback?: string
}

/** Immutable locale snapshot matching DSH's `LocaleSnapshot` shape. */
export interface TestLocaleSnapshot {
  readonly active: string
  readonly locales: readonly TestLocaleDefinition[]
  readonly revision: number
}

/** Translate function matching DSH's bound `t(key, params?)` signature. */
export type TestTranslate = (key: string, params?: Readonly<Record<string, unknown>>) => string

/** Minimal structural stand-in for DSH's `LocaleRuntime`. */
export interface TestLocaleRuntime {
  register(ns: string, dicts: Readonly<Record<string, LocaleDictionary>>): () => void
  register(ns: string, locale: string, dict: LocaleDictionary): () => void
  bind(ns: string): TestTranslate
  resolveText(text: string | Readonly<Record<string, string>>): string
  getLocale(): TestLocaleSnapshot
  getSnapshot(): TestLocaleSnapshot
  setLocale(id: string): void
  subscribe(listener: () => void): () => void
  hasNamespace(ns: string): boolean
  getNamespace(ns: string): Readonly<Record<string, LocaleDictionary>> | undefined
  readonly namespaceCount: number
  readonly listenerCount: number
}

/** Options for {@link createTestLocaleRuntime}. */
export interface TestLocaleRuntimeOptions {
  readonly active?: string
  readonly common?: Readonly<Record<string, LocaleDictionary>>
  readonly onActiveChange?: (snapshot: TestLocaleSnapshot) => void
}

const DEFAULT_DEFINITIONS: readonly TestLocaleDefinition[] = DSH_LOCALES.map(id => (
  id === 'en' ? { id, label: id } : { id, label: id, fallback: 'en' }
))

function interpolate(template: string, params?: Readonly<Record<string, unknown>>): string {
  if (params === undefined) return template
  return template.replace(PLACEHOLDER_RE, (_, name: string) => (
    params[name] !== undefined ? String(params[name]) : `{${name}}`
  ))
}

/** Create a structural `LocaleRuntime` stand-in with revision tracking and idempotent cleanup. */
export function createTestLocaleRuntime(options?: TestLocaleRuntimeOptions): TestLocaleRuntime {
  let active = options?.active ?? 'zh'
  let revision = 0
  const registry = new Map<string, Map<string, LocaleDictionary>>()
  const bound = new Map<string, TestTranslate>()
  const listeners = new Set<() => void>()
  let snapshot: TestLocaleSnapshot = { active, locales: DEFAULT_DEFINITIONS, revision }

  const publish = (activeChanged: boolean): void => {
    revision += 1
    snapshot = { active, locales: DEFAULT_DEFINITIONS, revision }
    for (const listener of [...listeners]) {
      if (listeners.has(listener)) listener()
    }
    if (activeChanged) options?.onActiveChange?.(snapshot)
  }

  const lookupIn = (ns: string, key: string): string | undefined => {
    const table = registry.get(ns)
    if (table === undefined) return undefined
    const activeDict = table.get(active)
    if (activeDict !== undefined && Object.hasOwn(activeDict, key)) return activeDict[key]
    if (active !== 'en') {
      const englishDict = table.get('en')
      if (englishDict !== undefined && Object.hasOwn(englishDict, key)) return englishDict[key]
    }
    return undefined
  }

  const registerSingle = (ns: string, locale: string, dict: LocaleDictionary): (() => void) => {
    let table = registry.get(ns)
    if (table === undefined) {
      table = new Map<string, LocaleDictionary>()
      registry.set(ns, table)
    }
    if (table.has(locale)) {
      throw new Error(`Duplicate locale registration for "${ns}" (${locale})`)
    }
    table.set(locale, dict)
    return () => {
      const current = registry.get(ns)
      if (current?.get(locale) !== dict) return
      current.delete(locale)
      if (current.size === 0) registry.delete(ns)
    }
  }

  if (options?.common !== undefined) {
    for (const [locale, dict] of Object.entries(options.common)) {
      registerSingle('common', locale, dict)
    }
  }

  return {
    register(
      ns: string,
      dictsOrLocale: Readonly<Record<string, LocaleDictionary>> | string,
      singleDict?: LocaleDictionary,
    ): () => void {
      const cleanups: Array<() => void> = []
      if (typeof dictsOrLocale === 'string') {
        if (singleDict === undefined) {
          throw new Error(`Missing dictionary object for locale "${dictsOrLocale}" in "${ns}"`)
        }
        cleanups.push(registerSingle(ns, dictsOrLocale, singleDict))
      } else {
        for (const [locale, dict] of Object.entries(dictsOrLocale)) {
          try {
            cleanups.push(registerSingle(ns, locale, dict))
          } catch (error) {
            for (const undo of cleanups.reverse()) undo()
            throw error
          }
        }
      }
      publish(false)
      let activeRegistration = true
      return () => {
        if (!activeRegistration) return
        activeRegistration = false
        for (const undo of cleanups.reverse()) undo()
        publish(false)
      }
    },
    bind(ns) {
      let fn = bound.get(ns)
      if (fn === undefined) {
        fn = (key, params) => {
          const raw = lookupIn(ns, key) ?? lookupIn('common', key) ?? key
          return interpolate(raw, params)
        }
        bound.set(ns, fn)
      }
      return fn
    },
    resolveText(text) {
      if (typeof text === 'string') return text
      if (Object.hasOwn(text, active)) return text[active]!
      if (Object.hasOwn(text, 'en')) return text.en!
      const firstKey = Object.keys(text)[0]
      return firstKey !== undefined ? text[firstKey]! : ''
    },
    getLocale: () => snapshot,
    getSnapshot: () => snapshot,
    setLocale(id) {
      if (active === id) return
      active = id
      publish(true)
    },
    subscribe(listener) {
      listeners.add(listener)
      let subscribed = true
      return () => {
        if (!subscribed) return
        subscribed = false
        listeners.delete(listener)
      }
    },
    hasNamespace: ns => registry.has(ns),
    getNamespace(ns) {
      const table = registry.get(ns)
      if (table === undefined) return undefined
      return Object.fromEntries(table.entries())
    },
    get namespaceCount() {
      return registry.size
    },
    get listenerCount() {
      return listeners.size
    },
  }
}
