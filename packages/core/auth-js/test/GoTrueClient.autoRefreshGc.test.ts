import { setFlagsFromString } from 'v8'
import { runInNewContext } from 'vm'
import GoTrueClient from '../src/GoTrueClient'
import { AUTO_REFRESH_TICK_DURATION_MS } from '../src/lib/constants'
import { memoryLocalStorageAdapter } from '../src/lib/local-storage'

setFlagsFromString('--expose-gc')
const gc = runInNewContext('gc') as () => void

const settle = async () => {
  for (let i = 0; i < 5; i++) {
    await new Promise((resolve) => setImmediate(resolve))
  }
}

const collect = async () => {
  for (let i = 0; i < 4; i++) {
    gc()
    await settle()
  }
}

const makeClient = (autoRefreshToken: boolean) =>
  new GoTrueClient({
    url: 'http://localhost:9999',
    autoRefreshToken,
    persistSession: false,
    storage: memoryLocalStorageAdapter(),
  })

/** Builds and initializes a client in its own frame and returns only a weak reference to it. */
const createAndDrop = async (): Promise<WeakRef<GoTrueClient>> => {
  const client = makeClient(true)
  await client.initialize()
  // @ts-expect-error access protected field for verification
  expect(client.autoRefreshTicker).not.toBeNull()
  return new WeakRef(client)
}

/** Starts the auto refresh ticker and returns the callback passed to `setInterval`. */
const startAndCaptureTick = async (client: GoTrueClient) => {
  const setIntervalSpy = jest.spyOn(globalThis, 'setInterval')
  try {
    await client.startAutoRefresh()
    const call = setIntervalSpy.mock.calls.find(
      ([, delay]) => delay === AUTO_REFRESH_TICK_DURATION_MS
    )
    expect(call).toBeDefined()
    return call![0] as () => void
  } finally {
    setIntervalSpy.mockRestore()
  }
}

describe('auto refresh ticker outside the browser', () => {
  test('a client that is no longer referenced can be garbage collected', async () => {
    const refs: WeakRef<GoTrueClient>[] = []
    for (let i = 0; i < 10; i++) {
      refs.push(await createAndDrop())
    }

    await collect()

    expect(refs.filter((ref) => ref.deref() !== undefined)).toHaveLength(0)
  })

  test('the ticker calls the refresh tick while the client is referenced', async () => {
    const client = makeClient(false)
    await client.initialize()
    // @ts-expect-error access private method for verification
    const tick = jest.spyOn(client, '_autoRefreshTokenTick').mockResolvedValue(undefined)

    const onTick = await startAndCaptureTick(client)
    tick.mockClear()
    onTick()
    onTick()

    expect(tick).toHaveBeenCalledTimes(2)
    await client.dispose()
  })

  test('the interval clears itself once the client has been collected', async () => {
    const client = makeClient(false)
    await client.initialize()
    // @ts-expect-error access private method for verification
    const tick = jest.spyOn(client, '_autoRefreshTokenTick').mockResolvedValue(undefined)

    const realWeakRef = globalThis.WeakRef
    let target: GoTrueClient | undefined = client
    // @ts-expect-error replace WeakRef to simulate a collected client
    globalThis.WeakRef = class {
      deref() {
        return target
      }
    }
    const clearIntervalSpy = jest.spyOn(globalThis, 'clearInterval')

    try {
      const onTick = await startAndCaptureTick(client)
      // @ts-expect-error access protected field for verification
      const ticker = client.autoRefreshTicker
      tick.mockClear()

      onTick()
      expect(tick).toHaveBeenCalledTimes(1)

      target = undefined
      clearIntervalSpy.mockClear()
      onTick()

      expect(tick).toHaveBeenCalledTimes(1)
      expect(clearIntervalSpy).toHaveBeenCalledWith(ticker)
    } finally {
      globalThis.WeakRef = realWeakRef
      clearIntervalSpy.mockRestore()
      await client.dispose()
    }
  })
})
