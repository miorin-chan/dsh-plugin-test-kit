import { createAnchorRequire } from './resolve.js'
import { createMemoryStorage, type MemoryStorage } from './storage.js'

/** Options for {@link installDomEnvironment}. */
export interface DomEnvironmentOptions {
  readonly url?: string
  readonly html?: string
  readonly fromUrl?: URL | string
  readonly initialStorage?: Readonly<Record<string, string>>
}

/** Init shape accepted by {@link DomEnvironment.dispatchStorageEvent}. */
export interface StorageEventDispatchInit {
  readonly key?: string | null
  readonly oldValue?: string | null
  readonly newValue?: string | null
  readonly url?: string
}

/** Installed JSDOM environment handle with idempotent teardown. */
export interface DomEnvironment {
  readonly dom: any
  readonly window: Window & typeof globalThis
  readonly document: Document
  readonly localStorage: MemoryStorage
  dispatchStorageEvent(init: StorageEventDispatchInit): void
  restore(): void
}

const DOM_GLOBALS = [
  'window',
  'document',
  'navigator',
  'localStorage',
  'HTMLElement',
  'HTMLButtonElement',
  'HTMLInputElement',
  'HTMLTextAreaElement',
  'HTMLSpanElement',
  'HTMLDivElement',
  'SVGElement',
  'Element',
  'Node',
  'Event',
  'CustomEvent',
  'MouseEvent',
  'KeyboardEvent',
  'FocusEvent',
  'StorageEvent',
  'MutationObserver',
  'ResizeObserver',
  'CSS',
  'getComputedStyle',
  'requestAnimationFrame',
  'cancelAnimationFrame',
  'IS_REACT_ACT_ENVIRONMENT',
] as const

class NoopResizeObserver {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

function createMatchMediaStub() {
  return (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener() {},
    removeListener() {},
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent: () => false,
  })
}

function loadJsdomConstructor(fromUrl?: URL | string): new (html?: string, options?: Record<string, unknown>) => any {
  const req = createAnchorRequire(fromUrl)
  let mod: { JSDOM?: new (html?: string, options?: Record<string, unknown>) => any }
  try {
    mod = req('jsdom')
  } catch (primaryError) {
    if (fromUrl === undefined) {
      throw new Error('Could not resolve "jsdom". Install it in devDependencies to use installDomEnvironment().', {
        cause: primaryError,
      })
    }
    mod = createAnchorRequire()('jsdom')
  }
  if (typeof mod.JSDOM !== 'function') {
    throw new Error('Resolved "jsdom" module does not export JSDOM')
  }
  return mod.JSDOM
}

/**
 * Install an isolated JSDOM environment on `globalThis` with an in-memory `localStorage`,
 * lightweight `ResizeObserver` / `matchMedia` / `CSS` shims, and `IS_REACT_ACT_ENVIRONMENT = true`.
 * Uses `Object.defineProperty` so Node 22+ getter-only `navigator` is replaced and restored safely.
 */
export function installDomEnvironment(options?: DomEnvironmentOptions): DomEnvironment {
  const JSDOM = loadJsdomConstructor(options?.fromUrl)
  const html = options?.html ?? '<!doctype html><html><head></head><body></body></html>'
  const url = options?.url ?? 'http://localhost/'
  const dom = new JSDOM(html, { url, pretendToBeVisual: true })
  const win = dom.window as Window & typeof globalThis & Record<string, any>
  const localStorage = createMemoryStorage(options?.initialStorage)

  if (typeof win.ResizeObserver === 'undefined') {
    win.ResizeObserver = NoopResizeObserver
  }
  if (typeof win.matchMedia !== 'function') {
    win.matchMedia = createMatchMediaStub()
  }
  if (typeof win.CSS === 'undefined') {
    Object.defineProperty(win, 'CSS', {
      value: {
        supports: () => true,
        escape: (value: string) => String(value),
      },
      configurable: true,
      writable: true,
    })
  }
  Object.defineProperty(win, 'localStorage', {
    value: localStorage,
    configurable: true,
    writable: true,
  })

  const saved = new Map<string, PropertyDescriptor | undefined>()
  const installGlobal = (key: string, value: unknown): void => {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key))
    Object.defineProperty(globalThis, key, {
      value,
      configurable: true,
      writable: true,
    })
  }

  for (const key of DOM_GLOBALS) {
    if (key === 'window') installGlobal(key, win)
    else if (key === 'document') installGlobal(key, win.document)
    else if (key === 'localStorage') installGlobal(key, localStorage)
    else if (key === 'IS_REACT_ACT_ENVIRONMENT') installGlobal(key, true)
    else if (key in win) installGlobal(key, win[key])
  }

  let restored = false
  return {
    dom,
    window: win,
    document: win.document,
    localStorage,
    dispatchStorageEvent(init) {
      const StorageEventCtor = win.StorageEvent ?? win.Event
      const event = new StorageEventCtor('storage', {
        key: init.key ?? null,
        oldValue: init.oldValue ?? null,
        newValue: init.newValue ?? null,
        url: init.url ?? url,
      })
      win.dispatchEvent(event)
    },
    restore() {
      if (restored) return
      restored = true
      for (const [key, descriptor] of saved) {
        if (descriptor !== undefined) Object.defineProperty(globalThis, key, descriptor)
        else Reflect.deleteProperty(globalThis, key)
      }
      win.close()
    },
  }
}
