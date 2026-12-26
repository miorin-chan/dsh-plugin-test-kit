import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import { createTestPrimitives, type ReactLike } from './primitives.js'
import {
  createDomRootManager,
  createSlotElement,
  type DomRootManager,
  type DomRootManagerOptions,
  type SlotElementOptions,
} from './react-harness.js'
import { createAnchorRequire, toFilePath } from './resolve.js'
import type { TestStoredSlotEntry } from './slots.js'

/** Default shape exported by a compiled DSH client plugin bundle. */
export interface DefaultClientPluginExport {
  readonly inject?: readonly string[]
  apply(ctx: any): void
  readonly [extra: string]: any
}

/** Options for {@link loadClientBundle}. */
export interface LoadClientBundleOptions {
  readonly expectedId?: string
  readonly react?: ReactLike
  readonly jsxRuntime?: unknown
  readonly primitives?: Record<string, unknown>
  readonly primitiveOverrides?: Readonly<Record<string, unknown>>
  readonly modules?: Readonly<Record<string, unknown>>
  readonly allowExternal?: readonly string[]
}

/** Loaded DSH `client.js` bundle bound to the consumer plugin's React instance. */
export interface LoadedClientBundle<TPlugin = DefaultClientPluginExport> {
  readonly id: string
  readonly plugin: TPlugin
  readonly requiredModules: readonly string[]
  readonly react: ReactLike
  createSlotElement(entry: TestStoredSlotEntry, options?: Omit<SlotElementOptions, 'react' | 'fromUrl'>): any
  createRootManager(options?: Omit<DomRootManagerOptions, 'react' | 'fromUrl'>): DomRootManager
}

interface ModuleLoaderRegistration {
  readonly id: string
  readonly factory: (req: (id: string) => unknown) => unknown
}

const DEFAULT_ALLOWED_EXTERNALS = new Set([
  'react',
  'react/jsx-runtime',
  'react-dom',
  'react-dom/client',
  '@deepseek-ai/dsh-client-ui-primitives',
  '@deepseek-ai/dsh-client-ui-primitives/client',
])

const PRIMITIVE_SPECIFIERS = new Set([
  '@deepseek-ai/dsh-client-ui-primitives',
  '@deepseek-ai/dsh-client-ui-primitives/client',
])

function resolveFromBundle(id: string, anchorRequire: NodeRequire, fallbackRequire: NodeRequire): unknown {
  try {
    return anchorRequire(id)
  } catch {
    return fallbackRequire(id)
  }
}

/**
 * Load a compiled DSH `client.js` classic script in the current realm using `vm.Script`.
 * Captures and restores `window.__ModuleLoader__`, enforces runtime module-table isolation
 * (blocking leaked `@miorin/*` packages and unlisted externals), and guarantees a single React
 * instance shared with the consumer plugin.
 */
export function loadClientBundle<TPlugin = DefaultClientPluginExport>(
  bundleUrlOrPath: URL | string,
  options?: LoadClientBundleOptions,
): LoadedClientBundle<TPlugin> {
  const bundlePath = toFilePath(bundleUrlOrPath)
  const source = readFileSync(bundlePath, 'utf8')
  const anchorRequire = createAnchorRequire(bundlePath)
  const fallbackRequire = createAnchorRequire()

  const react = options?.react ?? (resolveFromBundle('react', anchorRequire, fallbackRequire) as ReactLike)
  const jsxRuntime = options?.jsxRuntime ?? resolveFromBundle('react/jsx-runtime', anchorRequire, fallbackRequire)
  const primitives = options?.primitives ?? createTestPrimitives(react, options?.primitiveOverrides)
  const allowExternal = new Set(options?.allowExternal ?? [])
  const customModules = options?.modules

  let registration: ModuleLoaderRegistration | undefined
  const loader = {
    load(entry: ModuleLoaderRegistration) {
      if (registration !== undefined) {
        throw new Error(`Bundle "${bundlePath}" called __ModuleLoader__.load more than once`)
      }
      registration = entry
    },
  }

  const prevWindowDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'window')
  const existingWindow = (globalThis as { window?: Record<string, any> }).window
  let prevLoaderDescriptor: PropertyDescriptor | undefined

  if (existingWindow !== undefined && typeof existingWindow === 'object') {
    prevLoaderDescriptor = Object.getOwnPropertyDescriptor(existingWindow, '__ModuleLoader__')
    Object.defineProperty(existingWindow, '__ModuleLoader__', {
      value: loader,
      configurable: true,
      writable: true,
    })
  } else {
    Object.defineProperty(globalThis, 'window', {
      value: { __ModuleLoader__: loader },
      configurable: true,
      writable: true,
    })
  }

  try {
    new vm.Script(source, { filename: bundlePath }).runInThisContext()
  } finally {
    if (existingWindow !== undefined && typeof existingWindow === 'object') {
      if (prevLoaderDescriptor !== undefined) {
        Object.defineProperty(existingWindow, '__ModuleLoader__', prevLoaderDescriptor)
      } else {
        Reflect.deleteProperty(existingWindow, '__ModuleLoader__')
      }
    } else if (prevWindowDescriptor !== undefined) {
      Object.defineProperty(globalThis, 'window', prevWindowDescriptor)
    } else {
      Reflect.deleteProperty(globalThis, 'window')
    }
  }

  if (registration === undefined) {
    throw new Error(`Bundle "${bundlePath}" did not call window.__ModuleLoader__.load(...)`)
  }
  if (typeof registration.id !== 'string' || typeof registration.factory !== 'function') {
    throw new Error(`Bundle "${bundlePath}" registered an invalid module entry`)
  }
  if (options?.expectedId !== undefined && registration.id !== options.expectedId) {
    throw new Error(`Expected client bundle id "${options.expectedId}", got "${registration.id}"`)
  }

  const requiredModules: string[] = []
  const factoryRequire = (id: string): unknown => {
    requiredModules.push(id)
    if (id.startsWith('@miorin/') && !allowExternal.has(id)) {
      throw new Error(`Development library "${id}" leaked unbundled into client.js`)
    }
    if (customModules !== undefined && Object.hasOwn(customModules, id)) {
      return customModules[id]
    }
    if (id === 'react') return react
    if (id === 'react/jsx-runtime') return jsxRuntime
    if (PRIMITIVE_SPECIFIERS.has(id)) return primitives
    if (DEFAULT_ALLOWED_EXTERNALS.has(id) || allowExternal.has(id)) {
      return resolveFromBundle(id, anchorRequire, fallbackRequire)
    }
    throw new Error(`Unexpected runtime require in client.js: "${id}"`)
  }

  const plugin = registration.factory(factoryRequire) as TPlugin
  return {
    id: registration.id,
    plugin,
    requiredModules,
    react,
    createSlotElement: (entry, slotOptions) => (
      createSlotElement(entry, { ...slotOptions, react, fromUrl: bundlePath })
    ),
    createRootManager: rootOptions => (
      createDomRootManager({ ...rootOptions, react, fromUrl: bundlePath })
    ),
  }
}
