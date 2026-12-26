import type { TestLocaleRuntime } from './locale.js'
import type { ReactLike } from './primitives.js'
import { createAnchorRequire } from './resolve.js'
import { standardHookPropName, type TestStoredSlotEntry } from './slots.js'

/** Options for {@link createSlotElement}. */
export interface SlotElementOptions {
  readonly react?: ReactLike
  readonly fromUrl?: URL | string
  readonly locale?: Pick<TestLocaleRuntime, 'bind' | 'subscribe' | 'getSnapshot'>
  readonly ownerProps?: Readonly<Record<string, unknown>>
}

/** Mounted React DOM root handle returned by {@link DomRootManager}. */
export interface MountedRoot {
  readonly container: HTMLDivElement
  readonly root: { render(node: unknown): void; unmount(): void }
  rerender(node: unknown): void
  unmount(): void
  unmountAsync(): Promise<void>
}

/** Options for {@link createDomRootManager}. */
export interface DomRootManagerOptions {
  readonly react?: ReactLike
  readonly reactDomClient?: { createRoot(container: Element): { render(node: unknown): void; unmount(): void } }
  readonly fromUrl?: URL | string
}

/** Helper managing real `react-dom/client` roots inside a JSDOM document. */
export interface DomRootManager {
  act<T>(callback: () => T): T
  mount(element: unknown): MountedRoot
  mountAsync(element: unknown): Promise<MountedRoot>
  mountSlot(entry: TestStoredSlotEntry, options?: Omit<SlotElementOptions, 'react' | 'fromUrl'>): MountedRoot
  mountSlotAsync(entry: TestStoredSlotEntry, options?: Omit<SlotElementOptions, 'react' | 'fromUrl'>): Promise<MountedRoot>
  unmountAll(): void
  unmountAllAsync(): Promise<void>
}

function resolveReact(explicit?: ReactLike, fromUrl?: URL | string): ReactLike {
  if (explicit !== undefined) return explicit
  try {
    return createAnchorRequire(fromUrl)('react') as ReactLike
  } catch (error) {
    if (fromUrl === undefined) {
      throw new Error('Could not resolve "react". Pass options.react or install react in devDependencies.', { cause: error })
    }
    return createAnchorRequire()('react') as ReactLike
  }
}

function resolveReactDomClient(
  explicit?: { createRoot(container: Element): { render(node: unknown): void; unmount(): void } },
  fromUrl?: URL | string,
): { createRoot(container: Element): { render(node: unknown): void; unmount(): void } } {
  if (explicit !== undefined) return explicit
  try {
    return createAnchorRequire(fromUrl)('react-dom/client') as {
      createRoot(container: Element): { render(node: unknown): void; unmount(): void }
    }
  } catch (error) {
    if (fromUrl === undefined) {
      throw new Error('Could not resolve "react-dom/client". Install react-dom in devDependencies.', { cause: error })
    }
    return createAnchorRequire()('react-dom/client') as {
      createRoot(container: Element): { render(node: unknown): void; unmount(): void }
    }
  }
}

/**
 * Wrap a registered slot entry in a real React host component that binds `options.inject().hooks`
 * to `use<Name>` selector hooks via `useSyncExternalStore`, and re-derives `t` whenever `locale`
 * bumps its revision.
 */
export function createSlotElement(entry: TestStoredSlotEntry, options?: SlotElementOptions): any {
  const react = resolveReact(options?.react, options?.fromUrl)
  const injected = entry.options.inject?.() ?? {}
  const { hooks, ...rest } = injected
  const locale = options?.locale
  const namespace = entry.options.locale
  const ownerProps = options?.ownerProps

  function SlotEntryHost(): any {
    const hookProps: Record<string, unknown> = {}
    if (hooks !== undefined) {
      for (const [name, source] of Object.entries(hooks)) {
        hookProps[standardHookPropName(name)] = (select?: (snapshot: any) => any) => {
          const snapshot = react.useSyncExternalStore(source.subscribe, source.getSnapshot)
          return typeof select === 'function' ? select(snapshot) : snapshot
        }
      }
    }
    let translateProp: Record<string, unknown> = {}
    if (locale !== undefined && typeof namespace === 'string' && ownerProps?.t === undefined) {
      const localeSnapshot = react.useSyncExternalStore(locale.subscribe, locale.getSnapshot)
      const bind = locale.bind(namespace)
      const t = (key: string, params?: Readonly<Record<string, unknown>>) => bind(key, params)
      void localeSnapshot.revision
      translateProp = { t }
    }
    return react.createElement(entry.component, {
      ...rest,
      ...hookProps,
      ...translateProp,
      ...ownerProps,
    })
  }

  return react.createElement(SlotEntryHost)
}

/**
 * Create a root manager using `react-dom/client`'s `createRoot` and `react.act`.
 * Resolves `react-dom/client` lazily so `installDomEnvironment()` can run first.
 */
export function createDomRootManager(options?: DomRootManagerOptions): DomRootManager {
  const react = resolveReact(options?.react, options?.fromUrl)
  const actImpl = typeof react.act === 'function'
    ? react.act.bind(react)
    : <T>(callback: () => T): T => callback()
  const active = new Set<MountedRoot>()

  const createMounted = (element: unknown, isAsync: boolean): MountedRoot | Promise<MountedRoot> => {
    const { createRoot } = resolveReactDomClient(options?.reactDomClient, options?.fromUrl)
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    let unmounted = false

    const handle: MountedRoot = {
      container,
      root,
      rerender(node) {
        actImpl(() => { root.render(node) })
      },
      unmount() {
        if (unmounted) return
        unmounted = true
        active.delete(handle)
        actImpl(() => { root.unmount() })
        container.remove()
      },
      async unmountAsync() {
        if (unmounted) return
        unmounted = true
        active.delete(handle)
        await actImpl(async () => { root.unmount() })
        container.remove()
      },
    }

    active.add(handle)
    if (isAsync) {
      return Promise.resolve(actImpl(async () => { root.render(element) })).then(() => handle)
    }
    actImpl(() => { root.render(element) })
    return handle
  }

  return {
    act: actImpl,
    mount: element => createMounted(element, false) as MountedRoot,
    mountAsync: element => createMounted(element, true) as Promise<MountedRoot>,
    mountSlot: (entry, slotOptions) => (
      createMounted(createSlotElement(entry, { ...slotOptions, react, fromUrl: options?.fromUrl }), false) as MountedRoot
    ),
    mountSlotAsync: (entry, slotOptions) => (
      createMounted(createSlotElement(entry, { ...slotOptions, react, fromUrl: options?.fromUrl }), true) as Promise<MountedRoot>
    ),
    unmountAll() {
      for (const handle of [...active].reverse()) handle.unmount()
    },
    async unmountAllAsync() {
      for (const handle of [...active].reverse()) await handle.unmountAsync()
    },
  }
}
