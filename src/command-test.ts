/**
 * Headless slash-command pipeline test harness executing the consuming project's
 * published DSH client command modules without a DSH process, DOM, or global `window`.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { setImmediate as flush } from 'node:timers/promises'

/** Structural view of a Host slash-command descriptor returned by `command.list`. */
export interface CommandDescriptorLike {
  readonly definitionId?: string
  readonly name: string
  readonly description: string
  readonly input?: {
    readonly hint: string
    readonly attachments?: boolean
  }
}

/** Structural view of a browser-submitted slash-command attachment. */
export type SubmitAttachmentLike =
  | {
      readonly type: 'image'
      readonly mediaType: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif'
      readonly data: string
      readonly name?: string
    }
  | {
      readonly type: 'file'
      readonly receiptId: string
    }

/** Captured request passed to `CommandTestOptions.execute`. */
export interface CommandExecutionRequest {
  readonly sessionId: string
  readonly line: string
  readonly attachments: readonly SubmitAttachmentLike[]
}

/** Normalized slash-command execution result. */
export type CommandExecutionResult =
  | { readonly kind: 'success'; readonly text?: string }
  | { readonly kind: 'error'; readonly text: string }

/** Pick-time draft span guarded by `draftRev`. */
export interface TokenSpanLike {
  readonly start: number
  readonly end: number
  readonly draftRev: number
}

/** Structural view of a command-mode claim produced by an input-trigger source. */
export interface CommandClaimLike {
  readonly name: string
  readonly token: string
  readonly hint?: string
  readonly attachments?: boolean
  submit(
    args: string,
    actx: unknown,
    attachments: readonly SubmitAttachmentLike[],
  ): Promise<CommandExecutionResult>
}

/** Keyboard keys intercepted by an open trigger menu. */
export type ArbitrateKeyLike = 'up' | 'down' | 'enter' | 'escape' | 'tab' | 'tabBack'

/** Structural view of an input-trigger source registered with `inputTriggers`. */
export interface InputTriggerSourceLike {
  readonly trigger: '/' | '@'
  readonly name: string
  readonly order?: number
  readonly showGroupTitle?: boolean
  candidates(
    session: { readonly sessionId: string },
    req: Record<string, unknown>,
  ): Promise<readonly {
    readonly name: string
    readonly label?: string
    readonly description?: string
    readonly icon?: unknown
    readonly hint?: string
    readonly section?: string
    readonly value?: string
    readonly drill?: boolean
  }[]>
  header?(
    session: { readonly sessionId: string },
    req: Record<string, unknown>,
  ): readonly unknown[] | undefined
  onPick(pick: Record<string, unknown>): unknown
  matchSpace?(session: { readonly sessionId: string }, token: string): unknown
  matchEnter?(
    session: { readonly sessionId: string },
    line: string,
    signal: AbortSignal,
    envelope: { readonly attachments: number },
  ): Promise<unknown>
  matchClaim?(
    session: { readonly sessionId: string },
    token: string,
    signal: AbortSignal,
  ): Promise<CommandClaimLike | undefined>
  warm?(session: { readonly sessionId: string }): void
  lexicon?(session: { readonly sessionId: string }): readonly string[] | undefined
  subscribeLexicon?(session: { readonly sessionId: string }, listener: () => void): () => void
  openReference?(
    session: { readonly sessionId: string },
    reference: { readonly ref: string; readonly appearance?: string },
  ): boolean
  readonly codec?: {
    clipboardText(ref: string): string
    serialize(ref: string, signal: AbortSignal): Promise<string>
  }
}

/** Structural view of the trigger menu snapshot store value. */
export interface MenuStateLike {
  readonly open: boolean
  readonly hit: {
    readonly trigger: '/' | '@'
    readonly query: string
    readonly quoted: boolean
    readonly position: 'leading' | 'inline'
    readonly span: TokenSpanLike
  } | null
  readonly generation: number
  readonly groups: readonly {
    readonly source: string
    readonly showGroupTitle?: boolean
    readonly status: 'pending' | 'ready'
    readonly items: readonly {
      readonly name: string
      readonly label?: string
      readonly description?: string
      readonly icon?: unknown
      readonly hint?: string
      readonly section?: string
      readonly value?: string
      readonly drill?: boolean
    }[]
  }[]
  readonly highlight: {
    readonly source: string
    readonly index: number
  } | null
}

/** Structural view of the popupSelect shell state snapshot. */
export interface PopupStateLike {
  readonly open: boolean
  readonly command: string | null
  readonly status: 'pending' | 'ready' | 'failed'
  readonly options: readonly {
    readonly id: string
    readonly label: string
    readonly badge?: string
    readonly detail?: string
    readonly group?: { readonly name: string; readonly label: string }
    readonly active?: boolean
    readonly confirmation?: {
      readonly title: string
      readonly description: string
      readonly acknowledgeLabel: string
      readonly cancelLabel: string
      readonly confirmLabel: string
    }
  }[]
  readonly search: string
  readonly searchLabels: {
    readonly placeholder: string
    readonly empty: string
    readonly noResults: string
  } | null
  readonly active: number
  readonly submitting: boolean
  readonly confirming: PopupStateLike['options'][number] | null
  readonly acknowledged: boolean
  readonly error: string | null
}

/** Flattened menu row returned by `CommandTestHarness.rows()`. */
export interface CommandMenuRow {
  readonly name: string
  readonly label?: string
  readonly description?: string
  readonly icon?: unknown
  readonly hint?: string
  readonly section?: string
  readonly value?: string
  readonly drill?: boolean
  readonly source: string
  readonly index: number
  readonly highlighted: boolean
}

/** Options for {@link createCommandTest}. */
export interface CommandTestOptions {
  /** Project with matching DSH client packages installed. Relative paths start at `process.cwd()`. */
  readonly resolveFrom?: string
  readonly sessionId?: string
  readonly locale?: string
  readonly catalog?:
    | readonly CommandDescriptorLike[]
    | (() => readonly CommandDescriptorLike[] | Promise<readonly CommandDescriptorLike[]>)
  /** Return `undefined` for an unmatched command. Throw to simulate transport failure. */
  readonly execute?: (
    request: CommandExecutionRequest,
  ) => CommandExecutionResult | undefined | Promise<CommandExecutionResult | undefined>
}

/** Headless harness returned by {@link createCommandTest}. */
export interface CommandTestHarness {
  readonly version: string
  readonly commandUi: {
    register(contribution: {
      readonly name: string
      readonly label?: () => string
      readonly description?: () => string
      readonly icon?: unknown
      available(session: { readonly sessionId: string }): boolean
      readonly ui: unknown
    }): () => void
    decorate(decoration: {
      readonly name: string
      available(session: { readonly sessionId: string }): boolean
      readonly ui: unknown
    }): () => void
    dismiss(name: string): void
    popupFor(actx: unknown): CommandTestHarness['popup']
  }
  readonly inputTriggers: {
    registerSource(source: InputTriggerSourceLike): () => void
    sessionOf(actx: unknown): CommandTestHarness['controller']
  }
  readonly sources: Set<InputTriggerSourceLike>
  readonly locale: {
    getLocale(): { readonly active: string }
    register(
      namespace: string,
      dict: Readonly<Record<string, Readonly<Record<string, string>>>>,
    ): () => void
    bind(namespace: string): (key: string, params?: Readonly<Record<string, unknown>>) => string
  }
  readonly controller: {
    readonly menu: {
      getSnapshot(): MenuStateLike
      subscribe(fn: () => void): () => void
    }
    track(
      draft: string,
      caret: number,
      guard: { readonly tier: 'plain' | 'claimed' | 'frozen' },
      draftRev: number,
    ): void
    toggleSource(source: string, hit: NonNullable<MenuStateLike['hit']>): void
    pick(source: string, index: number, action?: 'pick' | 'drill'): void
    pickCrumb(source: string, index: number): void
    hover(source: string, index: number): void
    arbitrate(key: ArbitrateKeyLike, composing: boolean): 'consumed' | 'pick-highlighted' | 'pass'
    onSpace(): boolean
    adjudicate(
      line: string,
      signal: AbortSignal,
      envelope: { readonly attachments: number },
    ): Promise<
      | { readonly claim: CommandClaimLike }
      | {
          readonly insert: {
            readonly source: string
            readonly ref: string
            readonly label: string
            readonly appearance?: 'session' | 'file' | 'folder' | 'browser-tab'
            readonly clipboardText: string
          }
        }
      | { readonly text: string; readonly continue?: boolean }
      | 'handled'
      | undefined
    >
    resolveClaim(token: string, signal: AbortSignal): Promise<CommandClaimLike | undefined>
    dismiss(): void
    refreshOpenMenu(): void
    dispose(): void
  }
  readonly input: {
    readonly state: {
      getSnapshot(): {
        readonly draft: string
        readonly draftRev: number
        readonly attachmentIds: readonly string[]
        readonly phase: string
        readonly occurrences: readonly unknown[]
        readonly queue: readonly unknown[]
      }
      set(next: {
        readonly draft: string
        readonly draftRev: number
        readonly attachmentIds: readonly string[]
        readonly phase: string
        readonly occurrences: readonly unknown[]
        readonly queue: readonly unknown[]
      }): void
      subscribe(fn: () => void): () => void
    }
    setDraft(text: string): void
    focus(): void
    notify(level: string, text: string): void
    submit(): never
  }
  readonly actx: unknown
  readonly requests: CommandExecutionRequest[]
  readonly results: CommandExecutionResult[]
  readonly notices: string[]
  readonly errors: unknown[][]
  edit(draft: string, attachmentIds?: readonly string[], caret?: number): Promise<void>
  rows(): CommandMenuRow[]
  menu(): MenuStateLike
  readonly popup: {
    readonly state: {
      getSnapshot(): PopupStateLike
      subscribe(fn: () => void): () => void
    }
    setSearch(search: string): void
    move(dir: 1 | -1): void
    highlight(index: number): void
    select(index: number): Promise<void>
    acknowledge(acknowledged: boolean): void
    cancelConfirmation(): void
    confirm(): Promise<void>
    dismiss(opts?: { readonly focusComposer?: boolean }): void
    retry(): void
    dispose(): void
  }
  popupState(): PopupStateLike
  flush(): Promise<void>
  readonly claim: CommandClaimLike | undefined
  setLocale(id: string): Promise<void>
  refreshCatalog(): Promise<void>
  key(key: ArbitrateKeyLike, composing?: boolean): 'consumed' | 'pick-highlighted' | 'pass'
  pick(name: string, source?: string): void
  adjudicate(): Promise<
    | { readonly claim: CommandClaimLike }
    | {
        readonly insert: {
          readonly source: string
          readonly ref: string
          readonly label: string
          readonly appearance?: 'session' | 'file' | 'folder' | 'browser-tab'
          readonly clipboardText: string
        }
      }
    | { readonly text: string; readonly continue?: boolean }
    | 'handled'
    | undefined
  >
  dispose(): void
}

type Dispose = () => void
type CommandsModule = {
  readonly CommandUiRuntime: abstract new (...args: never[]) => CommandTestHarness['commandUi']
  apply(ctx: unknown): void
}
type TriggersModule = {
  readonly InputTriggerService: new (ctx: unknown) => {
    registerSource(source: InputTriggerSourceLike): () => void
    sessionOf(actx: unknown): CommandTestHarness['controller']
  }
  readonly InputTriggerController: abstract new (...args: never[]) => CommandTestHarness['controller']
}

interface EditorEventRequest {
  readonly claim?: CommandClaimLike
  readonly text?: string
  readonly span?: TokenSpanLike
  readonly guard?:
    | { readonly kind: 'span'; readonly span: TokenSpanLike }
    | { readonly kind: 'bare-token'; readonly token: string }
}

function snapshotStore<T>(value: T) {
  const listeners = new Set<() => void>()
  return {
    getSnapshot: () => value,
    set(next: T) {
      value = next
      for (const notify of listeners) notify()
    },
    subscribe(fn: () => void): () => void {
      listeners.add(fn)
      return () => { listeners.delete(fn) }
    },
  }
}

/** Run the published `/client` entries through their own module factories. */
function loadClients(root: string, errors: unknown[][]) {
  const require = createRequire(resolve(root, 'package.json'))
  const names = [
    '@deepseek-ai/dsh-client-commands',
    '@deepseek-ai/dsh-client-ui-commands',
    '@deepseek-ai/dsh-client-input-trigger',
  ] as const
  const versions = names.map(name => {
    try {
      return (require(`${name}/package.json`) as { version: string }).version
    } catch (cause) {
      throw new Error(
        `Cannot load ${name}. Set resolveFrom or DSH_COMMAND_TEST_ROOT to a project with the DSH client packages and React.`,
        { cause },
      )
    }
  })
  assert.ok(versions.every(v => v === versions[0]), `DSH client versions differ: ${versions.join(' / ')}`)
  const modules: Record<string, unknown> = {
    react: require('react'),
    'react/jsx-runtime': require('react/jsx-runtime'),
    '@deepseek-ai/dsh-client-ui-primitives/client': {},
    '@deepseek-ai/dsh-client-store': { createSnapshotStore: snapshotStore },
    '@deepseek-ai/cordis': {
      Service: class {
        ctx: unknown
        constructor(ctx: { provide?: (name: string, value: unknown) => void }, name?: string) {
          this.ctx = ctx
          if (typeof name === 'string') ctx.provide?.(name, this)
        }
      },
    },
  }
  function load<T>(name: string): T {
    let client: T | undefined
    const loader = {
      load({ factory }: { factory: (get: (id: string) => unknown) => T }) {
        client = factory(id => {
          assert.ok(Object.hasOwn(modules, id), `Missing test module: ${id}`)
          return modules[id]
        })
      },
    }
    const source = readFileSync(require.resolve(`${name}/client`), 'utf8')
    const logger = Object.create(console, {
      error: { value: (...args: unknown[]) => errors.push(args) },
    }) as Console
    new Function('window', 'console', source)({ __ModuleLoader__: loader }, logger)
    assert.ok(client, `${name} did not register its client factory`)
    return client
  }
  modules['@deepseek-ai/dsh-client-commands/client'] = load(names[0])
  return {
    commands: load<CommandsModule>(names[1]),
    triggers: load<TriggersModule>(names[2]),
    version: versions[0],
  }
}

/**
 * Create a headless slash-command test harness backed by the DSH client command
 * packages installed under `options.resolveFrom`, `DSH_COMMAND_TEST_ROOT`, or `process.cwd()`.
 */
export function createCommandTest(options: CommandTestOptions = {}): CommandTestHarness {
  const resolveFrom = options.resolveFrom ?? process.env.DSH_COMMAND_TEST_ROOT ?? process.cwd()
  const { sessionId = 'session-1', catalog = [] } = options
  const errors: unknown[][] = []
  const { commands, triggers, version } = loadClients(resolveFrom, errors)

  const effects = new Set<Dispose>()
  function effect(install: () => Dispose): Dispose {
    const cleanup = install()
    const off = () => {
      if (effects.delete(off)) cleanup()
    }
    effects.add(off)
    return off
  }

  const listeners = new Map<string, () => void>()
  const on = (name: string, fn: () => void) => { listeners.set(name, fn) }

  let active = options.locale ?? 'en'
  const dictionaries = new Map<string, Readonly<Record<string, Readonly<Record<string, string>>>>>()
  const locale: CommandTestHarness['locale'] = {
    getLocale: () => ({ active }),
    register(namespace, dict) {
      dictionaries.set(namespace, dict)
      return () => { dictionaries.delete(namespace) }
    },
    bind: namespace => (key, params) => {
      const dict = dictionaries.get(namespace)
      const baseLocale = active.split('-')[0] ?? active
      const text = dict?.[active]?.[key] ?? dict?.[baseLocale]?.[key] ?? dict?.en?.[key] ?? key
      return text.replace(/\{(\w+)\}/g, (part, name: string) => String(params?.[name] ?? part))
    },
  }

  const notices: string[] = []
  const requests: CommandExecutionRequest[] = []
  const results: CommandExecutionResult[] = []
  const remote = {
    $on: on,
    commands: {
      list: async () => ({ ok: true, value: typeof catalog === 'function' ? await catalog() : catalog }),
      async execute(id: string, line: string, attachments: readonly SubmitAttachmentLike[]) {
        const request: CommandExecutionRequest = { sessionId: id, line, attachments }
        requests.push(request)
        const result = await options.execute?.(request)
        if (result) results.push(result)
        return { ok: true, value: result && { commandId: `cmd-${requests.length}`, result } }
      },
    },
  }

  const state = snapshotStore<{
    readonly draft: string
    readonly draftRev: number
    readonly attachmentIds: readonly string[]
    readonly phase: string
    readonly occurrences: readonly unknown[]
    readonly queue: readonly unknown[]
  }>({
    draft: '',
    draftRev: 0,
    attachmentIds: [],
    phase: 'plain',
    occurrences: [],
    queue: [],
  })

  let claim: CommandClaimLike | undefined
  let keyboard = false
  let disposed = false

  function edit(draft: string, attachmentIds: readonly string[] = [], caret = draft.length): Promise<void> {
    assert.ok(!disposed, 'command test disposed')
    claim = undefined
    const draftRev = state.getSnapshot().draftRev + 1
    state.set({ ...state.getSnapshot(), draft, draftRev, attachmentIds, phase: 'plain' })
    controller.track(draft, caret, { tier: 'plain' }, draftRev)
    return flush()
  }

  function replace(span: TokenSpanLike, text: string, next?: CommandClaimLike): boolean {
    const { draft, draftRev, attachmentIds } = state.getSnapshot()
    if (draftRev !== span.draftRev) return false
    const commit = () => {
      if (disposed || state.getSnapshot().draftRev !== draftRev) return
      void edit(draft.slice(0, span.start) + text + draft.slice(span.end), attachmentIds, span.start + text.length)
      claim = next
    }
    // A keyboard pick can run inside an uncommitted editor transaction.
    if (keyboard) queueMicrotask(commit)
    else commit()
    return true
  }

  const input: CommandTestHarness['input'] = {
    state,
    setDraft: text => { void edit(text, state.getSnapshot().attachmentIds) },
    focus() {},
    notify: (_level, text) => { notices.push(text) },
    submit: () => assert.fail('Unexpected ordinary chat submission'),
  }

  const actx = {
    effect,
    get: (key: string) => (key === 'conversation' ? { input: { for: () => input } } : undefined),
    bail(_: unknown, event: string, request: EditorEventRequest) {
      if (event === 'slash/input-begin-command' && request.claim !== undefined && request.span !== undefined) {
        return replace(request.span, request.claim.token, request.claim)
      }
      if (event === 'slash/input-insert-text' && request.text !== undefined && request.span !== undefined) {
        return replace(request.span, request.text)
      }
      if (event !== 'slash/input-consume-token' || request.guard === undefined) {
        assert.fail(`Unsupported editor event: ${event}`)
      }
      if (request.guard.kind === 'span') return replace(request.guard.span, '')
      const { draft, attachmentIds } = state.getSnapshot()
      if (draft.trim() !== request.guard.token) return false
      void edit('', attachmentIds)
      return true
    },
  }

  const binding = {
    sessionId,
    ctx: actx,
    session: { sessionId, getSnapshot: () => ({ openState: 'open' }) },
  }
  const sessions = {
    sessionOf: () => binding.session,
    binding: () => binding,
    scope: () => actx,
    subagentAddress: () => undefined,
    using: (_id: string, _opts: unknown, run: (ref: { binding: typeof binding }) => unknown) => run({ binding }),
  }

  const services: Record<string, unknown> = { locale, sessions }
  const lifetime = new AbortController()
  const ctx: Record<string, unknown> = {
    locale,
    sessions,
    effect,
    on,
    remote,
    fiber: { signal: lifetime.signal },
    plugin() {},
    inject() {},
    provide: (name: string, value: unknown) => {
      services[name] = value
      ctx[name] = value
    },
    get: (key: string) => services[key],
    events: { dispatch: () => [] },
  }

  const registry = new triggers.InputTriggerService(ctx)
  const sources = new Set<InputTriggerSourceLike>()
  const inputTriggers: CommandTestHarness['inputTriggers'] = {
    registerSource(source) {
      const unregister = registry.registerSource(source)
      sources.add(source)
      return effect(() => () => {
        unregister()
        sources.delete(source)
      })
    },
    sessionOf: registry.sessionOf.bind(registry),
  }
  services.inputTriggers = inputTriggers
  ctx.inputTriggers = inputTriggers

  // Register the real built-in command dictionary and CommandUiRuntime without mounting React slots.
  commands.apply(ctx)
  const commandUi = services.commandUi as CommandTestHarness['commandUi']
  assert.ok(commandUi instanceof commands.CommandUiRuntime)
  const controller = registry.sessionOf(actx)
  assert.ok(controller instanceof triggers.InputTriggerController)
  const popup = commandUi.popupFor(actx)
  const menu = (): MenuStateLike => controller.menu.getSnapshot()
  const popupState = (): PopupStateLike => popup.state.getSnapshot()

  function rows(): CommandMenuRow[] {
    const { groups, highlight } = menu()
    return groups.flatMap(group => group.items.map((item, index) => ({
      ...item,
      source: group.source,
      index,
      highlighted: highlight?.source === group.source && highlight.index === index,
    })))
  }

  return {
    version,
    commandUi,
    inputTriggers,
    sources,
    locale,
    controller,
    input,
    actx,
    requests,
    results,
    notices,
    errors,
    edit,
    rows,
    menu,
    popup,
    popupState,
    flush,
    get claim() { return claim },
    async setLocale(id) {
      active = id
      listeners.get('locale/change')?.()
      await flush()
    },
    async refreshCatalog() {
      listeners.get('commands/change')?.()
      await flush()
      controller.refreshOpenMenu()
      await flush()
    },
    key(key, composing = false) {
      keyboard = true
      try {
        return controller.arbitrate(key, composing)
      } finally {
        keyboard = false
      }
    },
    pick(name, source) {
      const matches = rows().filter(row => row.name === name && (source === undefined || row.source === source))
      assert.equal(matches.length, 1, `Expected one menu item named ${name}`)
      controller.pick(matches[0].source, matches[0].index)
    },
    async adjudicate() {
      const before = state.getSnapshot()
      state.set({ ...before, phase: 'adjudicating' })
      try {
        return await controller.adjudicate(
          before.draft.trim(),
          new AbortController().signal,
          { attachments: before.attachmentIds.length },
        )
      } finally {
        if (state.getSnapshot().draftRev === before.draftRev) state.set(before)
      }
    },
    dispose() {
      disposed = true
      lifetime.abort()
      for (const off of [...effects].reverse()) off()
      listeners.clear()
      assert.deepEqual(
        errors,
        [],
        'Unhandled DSH diagnostic. Assert and remove expected entries with errors.splice(0).',
      )
    },
  }
}
