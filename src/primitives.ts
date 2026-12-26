/** Structural subset of React needed by the test kit without leaking `@types/react`. */
export interface ReactLike {
  readonly Fragment?: unknown
  createElement(type: any, props?: any, ...children: any[]): any
  forwardRef?(render: (props: any, ref: any) => any): any
  useSyncExternalStore(
    subscribe: (onStoreChange: () => void) => () => void,
    getSnapshot: () => any,
    getServerSnapshot?: () => any,
  ): any
  useMemo?<T>(factory: () => T, deps: readonly unknown[]): T
  act?<T>(callback: () => T): T
}

function forwardOrPlain(react: ReactLike, render: (props: any, ref: any) => any): any {
  if (typeof react.forwardRef === 'function') return react.forwardRef(render)
  return (props: any) => render(props, props?.ref)
}

/**
 * Create a lightweight stand-in map for `@deepseek-ai/dsh-client-ui-primitives`.
 * Known interactive controls keep semantic roles and ARIA attributes; unknown `Icon*`, `use*`,
 * and PascalCase exports are cached lazily through a `Proxy`.
 */
export function createTestPrimitives(
  react: ReactLike,
  overrides?: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const h = react.createElement.bind(react)

  const builtIn: Record<string, unknown> = {
    Switch: ({ checked, onChange, label, disabled, title, className, autoFocus, describedBy }: any) => (
      h('button', {
        type: 'button',
        role: 'switch',
        'aria-checked': Boolean(checked),
        'aria-label': label,
        'aria-describedby': describedBy,
        disabled,
        title,
        className,
        autoFocus,
        onClick: () => {
          if (!disabled) onChange?.(!checked)
        },
      })
    ),
    Checkbox: ({ checked, onChange, label, disabled, title, className, modalAutofocus, indeterminate }: any) => (
      h(
        'label',
        { className, title },
        h('input', {
          type: 'checkbox',
          checked: Boolean(checked),
          disabled,
          'aria-label': label,
          'aria-checked': indeterminate ? 'mixed' : undefined,
          'data-modal-autofocus': modalAutofocus ? '' : undefined,
          onChange: (event: any) => {
            if (!disabled) onChange?.(Boolean(event?.target?.checked))
          },
        }),
        label,
      )
    ),
    Button: forwardOrPlain(react, ({ variant, size, icon, className, children, type, ...rest }: any, ref: any) => (
      h('button', {
        ...rest,
        ref,
        type: type ?? 'button',
        'data-variant': variant,
        'data-size': size,
        className,
      }, icon, children)
    )),
    Input: forwardOrPlain(react, ({ icon, className, ...rest }: any, ref: any) => (
      h('span', { className }, icon, h('input', { ...rest, ref }))
    )),
    SegmentedControl: ({ id, value, options, onChange, label, disabled, className }: any) => (
      h(
        'div',
        { id, role: 'tablist', 'aria-label': label, className },
        (options ?? []).map((option: any) => h('button', {
          key: option.value,
          type: 'button',
          role: 'tab',
          id: `${id}-${option.value}`,
          'aria-selected': option.value === value,
          'aria-controls': `${id}-${option.value}-panel`,
          disabled: disabled || option.disabled,
          title: option.title,
          onClick: () => {
            if (!disabled && !option.disabled && option.value !== value) onChange?.(option.value)
          },
        }, option.label)),
      )
    ),
    ShortcutKeys: ({ keys, className }: any) => (
      h('span', { className: className ?? 'keys' }, (keys ?? []).map((key: string, index: number) => (
        h('kbd', { key: index }, key)
      )))
    ),
    StateDot: ({ state, className, appearance }: any) => (
      h('span', { 'data-state-dot': state, 'data-appearance': appearance, className })
    ),
    Tag: ({ tone, className, children }: any) => (
      h('span', { 'data-tone': tone, className }, children)
    ),
    Tooltip: ({ children }: any) => children ?? null,
    Toast: ({ text, children, className }: any) => (
      h('div', { role: 'status', className }, text ?? children)
    ),
    Modal: ({ open, onClose, title, closeLabel, description, children, footer, className, contentClassName, headless, onKeyDownCapture }: any) => {
      if (!open) return null
      if (headless) {
        return h('div', { role: 'dialog', 'aria-label': title, className, onKeyDownCapture }, children)
      }
      return h(
        'div',
        { role: 'dialog', 'aria-label': title, className, onKeyDownCapture },
        h('h2', null, title),
        description ? h('p', null, description) : null,
        closeLabel ? h('button', { type: 'button', 'aria-label': closeLabel, onClick: onClose }) : null,
        h('div', { className: contentClassName }, children),
        footer,
      )
    },
    Menu: ({ open, anchor, items, children, onSelect, className, listClassName }: any) => (
      h(
        'span',
        { className },
        anchor,
        open
          ? h(
            'div',
            { role: 'menu', className: listClassName },
            (items ?? []).map((entry: any) => {
              if (entry?.type === 'separator') return h('hr', { key: entry.id, role: 'separator' })
              if (entry?.type === 'label') return h('div', { key: entry.id }, entry.text)
              return h('button', {
                key: entry.id,
                type: 'button',
                role: 'menuitem',
                disabled: entry.disabled,
                'data-danger': entry.danger ? '' : undefined,
                onClick: () => {
                  if (!entry.disabled) onSelect?.(entry.id)
                },
              }, entry.icon, entry.label)
            }),
            children,
          )
          : null,
      )
    ),
    MenuItemButton: forwardOrPlain(react, ({ icon, danger, disabled, children, className, ...rest }: any, ref: any) => (
      h('button', {
        ...rest,
        ref,
        type: 'button',
        role: 'menuitem',
        disabled,
        'data-danger': danger ? '' : undefined,
        className,
      }, icon, children)
    )),
    useClipboardCopy: () => ({ copied: false, onCopy: () => {} }),
    useDismissOnOutsidePointer: () => {},
    useModalLayer: () => {},
    useHoverMarquee: () => ({ enter: () => {}, leave: () => {}, cancel: () => {} }),
    isMobileDevice: () => false,
    isDarwinDesktop: () => false,
  }

  const cache = new Map<string | symbol, unknown>()
  return new Proxy(builtIn, {
    has(target, prop) {
      if (overrides !== undefined && prop in overrides) return true
      if (prop in target) return true
      return typeof prop === 'string' && /^(?:Icon[A-Z]|use[A-Z]|[A-Z])/.test(prop)
    },
    get(target, prop) {
      if (overrides !== undefined && Object.hasOwn(overrides, prop)) return overrides[prop as string]
      if (Object.hasOwn(target, prop)) return target[prop as string]
      if (typeof prop !== 'string') return undefined
      if (cache.has(prop)) return cache.get(prop)
      let standIn: unknown
      if (/^Icon[A-Z]/.test(prop)) {
        standIn = (props: any) => h('svg', { ...props, 'data-primitive': prop, 'aria-hidden': 'true' })
      } else if (/^use[A-Z]/.test(prop)) {
        standIn = () => undefined
      } else if (/^[A-Z]/.test(prop)) {
        standIn = ({ children, ...props }: any) => h('div', { ...props, 'data-primitive': prop }, children)
      } else {
        return undefined
      }
      cache.set(prop, standIn)
      return standIn
    },
  })
}
