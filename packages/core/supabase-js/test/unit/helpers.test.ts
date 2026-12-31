import * as helpers from '../../src/lib/helpers'
import { DEFAULT_HEADERS } from '../../src/lib/constants'

test('uuid', async () => {
  expect(helpers.uuid()).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)
})

test('override setting defaults', async () => {
  const DEFAULT_GLOBAL_OPTIONS = {
    headers: DEFAULT_HEADERS,
  }

  const DEFAULT_DB_OPTIONS = {
    schema: 'public',
  }

  const DEFAULT_AUTH_OPTIONS = {
    autoRefreshToken: true,
    persistSession: true,
    detectSessionInUrl: true,
  }

  let defaults = {
    db: DEFAULT_DB_OPTIONS,
    auth: DEFAULT_AUTH_OPTIONS,
    global: DEFAULT_GLOBAL_OPTIONS,
  }

  let autoRefreshOption = false
  let options = {
    auth: {
      autoRefreshToken: autoRefreshOption,
    },
  }
  let settings = helpers.applySettingDefaults(options, defaults)
  expect(settings.auth.autoRefreshToken).toBe(autoRefreshOption)
  // Existing default properties should not be overwritten
  expect(settings.auth.persistSession).not.toBeNull()
  expect(settings.global.headers).toStrictEqual(DEFAULT_HEADERS)
  // Existing property values should remain constant
  expect(settings.db.schema).toBe(defaults.db.schema)
})

describe('checkTopLevelSchemaOption', () => {
  let warnSpy: jest.SpyInstance

  beforeEach(() => {
    helpers._resetTopLevelSchemaWarning()
    warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => undefined)
  })

  afterEach(() => {
    warnSpy.mockRestore()
  })

  test('is silent when schema is nested under db', () => {
    helpers.checkTopLevelSchemaOption({ db: { schema: 'myschema' } })
    expect(warnSpy).not.toHaveBeenCalled()
  })

  test('is silent for undefined, empty, and non-object options', () => {
    helpers.checkTopLevelSchemaOption(undefined)
    helpers.checkTopLevelSchemaOption({})
    helpers.checkTopLevelSchemaOption(null)
    helpers.checkTopLevelSchemaOption('nope')
    expect(warnSpy).not.toHaveBeenCalled()
  })

  test('is silent when a top-level schema is explicitly undefined', () => {
    helpers.checkTopLevelSchemaOption({ schema: undefined })
    expect(warnSpy).not.toHaveBeenCalled()
  })

  test('warns, but does not throw, for a top-level schema', () => {
    expect(() => helpers.checkTopLevelSchemaOption({ schema: 'myschema' })).not.toThrow()
    expect(warnSpy).toHaveBeenCalledTimes(1)
    expect(warnSpy).toHaveBeenCalledWith(expect.stringMatching(/must be nested under "db"/))
  })

  test('warns only once per process', () => {
    helpers.checkTopLevelSchemaOption({ schema: 'one' })
    helpers.checkTopLevelSchemaOption({ schema: 'two' })
    expect(warnSpy).toHaveBeenCalledTimes(1)
  })
})

test('applySettingDefaults with accessToken', () => {
  const defaults = {
    db: { schema: 'public' },
    auth: { autoRefreshToken: true },
    global: { headers: {} },
  }

  const customAccessToken = async () => 'custom-token'
  const options = {
    accessToken: customAccessToken,
  }

  const settings = helpers.applySettingDefaults(options, defaults)
  expect(settings.accessToken).toBe(customAccessToken)
})

test('applySettingDefaults without accessToken', () => {
  const defaults = {
    db: { schema: 'public' },
    auth: { autoRefreshToken: true },
    global: { headers: {} },
  }

  const options = {}

  const settings = helpers.applySettingDefaults(options, defaults)
  expect(settings).not.toHaveProperty('accessToken')
})

describe('applySettingDefaults — tracePropagation', () => {
  const defaults = {
    db: { schema: 'public' },
    auth: { autoRefreshToken: true },
    global: { headers: {} },
    tracePropagation: { enabled: false, respectSamplingDecision: true },
  }

  test('defaults to disabled when no option provided', () => {
    const settings = helpers.applySettingDefaults({}, defaults)
    expect(settings.tracePropagation).toEqual({
      enabled: false,
      respectSamplingDecision: true,
    })
  })

  test('boolean true is normalized to { enabled: true }', () => {
    const settings = helpers.applySettingDefaults({ tracePropagation: true }, defaults)
    expect(settings.tracePropagation).toEqual({
      enabled: true,
      respectSamplingDecision: true,
    })
  })

  test('boolean false is normalized to { enabled: false }', () => {
    const settings = helpers.applySettingDefaults({ tracePropagation: false }, defaults)
    expect(settings.tracePropagation).toEqual({
      enabled: false,
      respectSamplingDecision: true,
    })
  })

  test('object form is honored', () => {
    const settings = helpers.applySettingDefaults(
      { tracePropagation: { enabled: true, respectSamplingDecision: false } },
      defaults
    )
    expect(settings.tracePropagation).toEqual({
      enabled: true,
      respectSamplingDecision: false,
    })
  })

  test('partial object inherits other defaults', () => {
    const settings = helpers.applySettingDefaults({ tracePropagation: { enabled: true } }, defaults)
    expect(settings.tracePropagation).toEqual({
      enabled: true,
      respectSamplingDecision: true,
    })
  })
})

test('isBrowser function', () => {
  const originalWindow = global.window

  // Test browser environment
  global.window = {} as any
  expect(helpers.isBrowser()).toBe(true)

  // Test non-browser environment
  delete (global as any).window
  expect(helpers.isBrowser()).toBe(false)

  // Restore
  if (originalWindow) global.window = originalWindow
})

describe('shortHash', () => {
  test('returns 8 lowercase hex characters and is deterministic', () => {
    const a = helpers.shortHash('https://project-ref.supabase.co')
    expect(a).toMatch(/^[0-9a-f]{8}$/)
    expect(helpers.shortHash('https://project-ref.supabase.co')).toBe(a)
  })

  test('is FNV-1a 32-bit', () => {
    // Known FNV-1a 32-bit vectors.
    expect(helpers.shortHash('')).toBe('811c9dc5')
    expect(helpers.shortHash('a')).toBe('e40c292c')
    expect(helpers.shortHash('foobar')).toBe('bf9cf968')
  })

  test('distinguishes origins that share a hostname label', () => {
    expect(helpers.shortHash('http://localhost:54321')).not.toBe(
      helpers.shortHash('http://localhost:8000')
    )
  })
})

describe('getDefaultStorageKey', () => {
  test('has the sb-<hash>-auth-token shape', () => {
    expect(helpers.getDefaultStorageKey('https://project-ref.supabase.co')).toMatch(
      /^sb-[0-9a-f]{8}-auth-token$/
    )
  })

  test('normalizes the trailing slash and ignores query and fragment', () => {
    const base = helpers.getDefaultStorageKey('https://project-ref.supabase.co')
    expect(helpers.getDefaultStorageKey('https://project-ref.supabase.co/')).toBe(base)
    expect(helpers.getDefaultStorageKey(new URL('https://project-ref.supabase.co/'))).toBe(base)
    expect(helpers.getDefaultStorageKey(new URL('https://project-ref.supabase.co'))).toBe(base)
    expect(helpers.getDefaultStorageKey('https://project-ref.supabase.co/?a=b#c')).toBe(base)

    const tenant = helpers.getDefaultStorageKey('https://proxy.example.com/tenant-a')
    expect(helpers.getDefaultStorageKey('https://proxy.example.com/tenant-a/')).toBe(tenant)
    expect(helpers.getDefaultStorageKey(new URL('https://proxy.example.com/tenant-a'))).toBe(tenant)
  })

  test('differs for different paths on the same origin', () => {
    const base = helpers.getDefaultStorageKey('https://project-ref.supabase.co')
    expect(helpers.getDefaultStorageKey('https://project-ref.supabase.co/some/path')).not.toBe(base)
    expect(helpers.getDefaultStorageKey('https://proxy.example.com/tenant-a')).not.toBe(
      helpers.getDefaultStorageKey('https://proxy.example.com/tenant-b')
    )
  })

  test('differs for different ports and hosts', () => {
    expect(helpers.getDefaultStorageKey('http://localhost:54321')).not.toBe(
      helpers.getDefaultStorageKey('http://localhost:8000')
    )
    expect(helpers.getDefaultStorageKey('https://api.a.com')).not.toBe(
      helpers.getDefaultStorageKey('https://api.b.com')
    )
  })

  test('validates string input like the client constructor', () => {
    expect(() => helpers.getDefaultStorageKey('not a url')).toThrow('Invalid supabaseUrl')
  })
})

describe('getLegacyDefaultStorageKey', () => {
  test('uses the first hostname label', () => {
    expect(helpers.getLegacyDefaultStorageKey('https://project-ref.supabase.co')).toBe(
      'sb-project-ref-auth-token'
    )
    expect(helpers.getLegacyDefaultStorageKey('http://localhost:54321')).toBe(
      'sb-localhost-auth-token'
    )
  })
})
