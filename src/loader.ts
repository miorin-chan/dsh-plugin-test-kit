import { readFileSync } from 'node:fs'
import { dirname, isAbsolute, relative, resolve } from 'node:path'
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
  readonly chunks?: Readonly<Record<string, URL | string>>
}

/** Loaded DSH `client.js` bundle bound to the consumer plugin's React instance. */
export interface LoadedClientBundle<TPlugin = DefaultClientPluginExport> {
  readonly id: string
  readonly plugin: TPlugin
  readonly requiredModules: readonly string[]
  readonly requiredAsyncModules: readonly string[]
  readonly loadedChunks: readonly string[]
  readonly react: ReactLike
  createSlotElement(entry: TestStoredSlotEntry, options?: Omit<SlotElementOptions, 'react' | 'fromUrl'>): any
  createRootManager(options?: Omit<DomRootManagerOptions, 'react' | 'fromUrl'>): DomRootManager
}

type FactoryRequire = ((id: string) => unknown) & {
  async(specifier: string): Promise<unknown>
}

interface ModuleLoaderRegistration {
  readonly id: string
  readonly chunk?: string
  readonly factory: (req: FactoryRequire) => unknown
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

function runWithModuleLoader(
  loader: { load(entry: ModuleLoaderRegistration): void },
  fn: () => void,
): void {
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
    fn()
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
}

function resolveChunkPath(
  bundlePath: string,
  specifier: string,
  chunkName: string,
  chunks: Readonly<Record<string, URL | string>> | undefined,
): string {
  if (chunks !== undefined) {
    if (Object.hasOwn(chunks, specifier)) return toFilePath(chunks[specifier]!)
    if (Object.hasOwn(chunks, chunkName)) return toFilePath(chunks[chunkName]!)
  }
  const segments = chunkName.split(/[\\/]+/)
  if (chunkName === '' || isAbsolute(chunkName) || segments.includes('..')) {
    throw new Error(`Invalid lazy client chunk specifier "${specifier}"`)
  }
  const bundleDir = dirname(bundlePath)
  const candidate = resolve(bundleDir, chunkName)
  const rel = relative(bundleDir, candidate)
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) {
    throw new Error(`Lazy client chunk specifier "${specifier}" escapes bundle directory "${bundleDir}"`)
  }
  return candidate
}

/**
 * Load a compiled DSH `client.js` classic script in the current realm using `vm.Script`.
 * Captures and restores `window.__ModuleLoader__`, enforces runtime module-table isolation
 * (blocking leaked `@miorin/*` packages and unlisted externals), resolves React lazily so
 * non-React bundles need no `react` dependency, and supports package-local `require.async` chunks.
 */
export function loadClientBundle<TPlugin = DefaultClientPluginExport>(
  bundleUrlOrPath: URL | string,
  options?: LoadClientBundleOptions,
): LoadedClientBundle<TPlugin> {
  const bundlePath = toFilePath(bundleUrlOrPath)
  const source = readFileSync(bundlePath, 'utf8')
  const anchorRequire = createAnchorRequire(bundlePath)
  const fallbackRequire = createAnchorRequire()

  let cachedReact = options?.react
  let hasJsxRuntime = options !== undefined && Object.hasOwn(options, 'jsxRuntime') && options.jsxRuntime !== undefined
  let cachedJsxRuntime = options?.jsxRuntime
  let cachedPrimitives = options?.primitives

  const getReact = (): ReactLike => {
    cachedReact ??= resolveFromBundle('react', anchorRequire, fallbackRequire) as ReactLike
    return cachedReact
  }
  const getJsxRuntime = (): unknown => {
    if (!hasJsxRuntime) {
      cachedJsxRuntime = resolveFromBundle('react/jsx-runtime', anchorRequire, fallbackRequire)
      hasJsxRuntime = true
    }
    return cachedJsxRuntime
  }
  const getPrimitives = (): Record<string, unknown> => {
    cachedPrimitives ??= createTestPrimitives(getReact(), options?.primitiveOverrides)
    return cachedPrimitives
  }

  const allowExternal = new Set(options?.allowExternal ?? [])
  const customModules = options?.modules

  let registration: ModuleLoaderRegistration | undefined
  const chunkRegistrations = new Map<string, ModuleLoaderRegistration>()
  const chunkExports = new Map<string, unknown>()
  const loader = {
    load(entry: ModuleLoaderRegistration) {
      if (entry.chunk !== undefined) {
        if (typeof entry.chunk !== 'string' || entry.chunk.length === 0) {
          throw new Error(`Bundle "${bundlePath}" registered an invalid chunk name`)
        }
        if (typeof entry.id !== 'string' || typeof entry.factory !== 'function') {
          throw new Error(`Chunk "${entry.chunk}" registered an invalid module entry`)
        }
        if (chunkRegistrations.has(entry.chunk)) {
          throw new Error(`Chunk "${entry.chunk}" called __ModuleLoader__.load more than once`)
        }
        chunkRegistrations.set(entry.chunk, entry)
        return
      }
      if (registration !== undefined) {
        throw new Error(`Bundle "${bundlePath}" called __ModuleLoader__.load more than once`)
      }
      registration = entry
    },
  }

  runWithModuleLoader(loader, () => {
    new vm.Script(source, { filename: bundlePath }).runInThisContext()
  })

  if (registration === undefined) {
    throw new Error(`Bundle "${bundlePath}" did not call window.__ModuleLoader__.load(...)`)
  }
  if (typeof registration.id !== 'string' || typeof registration.factory !== 'function') {
    throw new Error(`Bundle "${bundlePath}" registered an invalid module entry`)
  }
  if (options?.expectedId !== undefined && registration.id !== options.expectedId) {
    throw new Error(`Expected client bundle id "${options.expectedId}", got "${registration.id}"`)
  }
  const rootId = registration.id
  for (const [chunkName, entry] of chunkRegistrations) {
    if (entry.id !== rootId) {
      throw new Error(`Chunk "${chunkName}" id "${entry.id}" does not match bundle id "${rootId}"`)
    }
  }

  const requiredModules: string[] = []
  const requiredAsyncModules: string[] = []
  const loadedChunks: string[] = []

  const factoryRequire: FactoryRequire = Object.assign(
    (id: string): unknown => {
      requiredModules.push(id)
      if (id.startsWith('@miorin/') && !allowExternal.has(id)) {
        throw new Error(`Development library "${id}" leaked unbundled into client.js`)
      }
      if (customModules !== undefined && Object.hasOwn(customModules, id)) {
        return customModules[id]
      }
      if (id === 'react') return getReact()
      if (id === 'react/jsx-runtime') return getJsxRuntime()
      if (PRIMITIVE_SPECIFIERS.has(id)) return getPrimitives()
      if (DEFAULT_ALLOWED_EXTERNALS.has(id) || allowExternal.has(id)) {
        return resolveFromBundle(id, anchorRequire, fallbackRequire)
      }
      throw new Error(`Unexpected runtime require in client.js: "${id}"`)
    },
    {
      async: async (specifier: string): Promise<unknown> => {
        requiredAsyncModules.push(specifier)
        const chunkName = specifier.startsWith('./') ? specifier.slice(2) : specifier
        if (chunkExports.has(chunkName)) return chunkExports.get(chunkName)
        const chunkPath = resolveChunkPath(bundlePath, specifier, chunkName, options?.chunks)
        if (!chunkRegistrations.has(chunkName)) {
          const chunkSource = readFileSync(chunkPath, 'utf8')
          runWithModuleLoader(loader, () => {
            new vm.Script(chunkSource, { filename: chunkPath }).runInThisContext()
          })
        }
        const chunkEntry = chunkRegistrations.get(chunkName)
        if (chunkEntry === undefined) {
          throw new Error(`Chunk "${chunkPath}" did not call window.__ModuleLoader__.load for "${chunkName}"`)
        }
        if (chunkEntry.id !== rootId) {
          throw new Error(`Chunk "${chunkName}" id "${chunkEntry.id}" does not match bundle id "${rootId}"`)
        }
        const exportsValue = chunkEntry.factory(factoryRequire)
        chunkExports.set(chunkName, exportsValue)
        loadedChunks.push(chunkName)
        return exportsValue
      },
    },
  )

  const plugin = registration.factory(factoryRequire) as TPlugin
  return {
    id: rootId,
    plugin,
    requiredModules,
    requiredAsyncModules,
    loadedChunks,
    get react(): ReactLike {
      return getReact()
    },
    createSlotElement: (entry, slotOptions) => (
      createSlotElement(entry, { ...slotOptions, react: getReact(), fromUrl: bundlePath })
    ),
    createRootManager: rootOptions => (
      createDomRootManager({ ...rootOptions, react: getReact(), fromUrl: bundlePath })
    ),
  }
}
