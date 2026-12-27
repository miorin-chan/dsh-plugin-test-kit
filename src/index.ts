export {
  createObservableSource,
  type ObservableSource,
  type ReadableSource,
} from './observable.js'

export {
  createMemoryStorage,
  type MemoryStorage,
  type MemoryStorageFaults,
  type MemoryStorageMutation,
  type MemoryStorageOptions,
} from './storage.js'

export {
  DSH_LOCALES,
  assertEightLocaleParity,
  createTestLocaleRuntime,
  extractPlaceholders,
  validateEightLocaleParity,
  type DshLocaleId,
  type EightLocaleTable,
  type LocaleDictionary,
  type LocaleParityOptions,
  type TestLocaleDefinition,
  type TestLocaleRuntime,
  type TestLocaleRuntimeOptions,
  type TestLocaleSnapshot,
  type TestTranslate,
} from './locale.js'

export {
  createTestSlotRegistry,
  standardHookPropName,
  type SlotInjectionDisposer,
  type TestSlotEntryOptions,
  type TestSlotRegistry,
  type TestSlotRegistryOptions,
  type TestStoredSlotEntry,
} from './slots.js'

export {
  createTestConfigForm,
  createTestConfigForms,
  type ConfigFormWriteRecord,
  type TestConfigForm,
  type TestConfigFormOptions,
  type TestConfigFormSnapshot,
  type TestConfigFormStatus,
  type TestConfigForms,
  type TestConfigPathOp,
} from './config-form.js'

export {
  createTestContext,
  type CountedSource,
  type EffectDisposer,
  type InjectDepsInput,
  type InjectDisposer,
  type TestContext,
  type TestContextOptions,
} from './context.js'

export {
  createTestPrimitives,
  type ReactLike,
} from './primitives.js'

export {
  installDomEnvironment,
  type DomEnvironment,
  type DomEnvironmentOptions,
  type StorageEventDispatchInit,
} from './dom.js'

export {
  createDomRootManager,
  createSlotElement,
  type DomRootManager,
  type DomRootManagerOptions,
  type MountedRoot,
  type SlotElementOptions,
} from './react-harness.js'

export {
  loadClientBundle,
  type DefaultClientPluginExport,
  type LoadClientBundleOptions,
  type LoadedClientBundle,
} from './loader.js'
