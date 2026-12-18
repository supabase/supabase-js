import { describe, expect, test, vi } from 'vitest'
import { setupRealtimeTest, waitForChannelSubscribed } from './helpers/setup'
import { utils } from './helpers/auth'

describe('token refresh after joins', () => {
  test('calls the accessToken callback once for a burst of joins', async () => {
    const token = utils.generateJWT('1h')
    const accessToken = vi.fn(() => Promise.resolve(token))
    const testSetup = setupRealtimeTest({ accessToken })

    testSetup.connect()
    await vi.waitFor(() => expect(testSetup.client.accessTokenValue).toBe(token))
    accessToken.mockClear()

    const channels = Array.from({ length: 20 }, (_, i) => testSetup.client.channel(`room:${i}`))
    channels.forEach((channel) => channel.subscribe())
    await Promise.all(channels.map((channel) => waitForChannelSubscribed(channel)))
    await new Promise((resolve) => setTimeout(resolve, 10))

    expect(accessToken).toHaveBeenCalledTimes(1)

    testSetup.cleanup()
  })

  test('refreshes again for a join in a later turn', async () => {
    const firstToken = utils.generateJWT('1h')
    const secondToken = utils.generateJWT('2h')
    let current = firstToken
    const accessToken = vi.fn(() => Promise.resolve(current))
    const testSetup = setupRealtimeTest({ accessToken })

    testSetup.connect()
    await vi.waitFor(() => expect(testSetup.client.accessTokenValue).toBe(firstToken))

    const first = testSetup.client.channel('room:first').subscribe()
    await waitForChannelSubscribed(first)
    await vi.waitFor(() => expect(accessToken).toHaveBeenCalledTimes(2))

    current = secondToken
    const second = testSetup.client.channel('room:second').subscribe()
    await waitForChannelSubscribed(second)
    await vi.waitFor(() => expect(testSetup.client.accessTokenValue).toBe(secondToken))
    expect(accessToken).toHaveBeenCalledTimes(3)

    testSetup.cleanup()
  })

  test('does not call the callback after joins when the token was set manually', async () => {
    const testSetup = setupRealtimeTest()
    const token = utils.generateJWT('1h')
    await testSetup.client.setAuth(token)
    const setAuth = vi.spyOn(testSetup.client, 'setAuth')

    testSetup.connect()
    const channel = testSetup.client.channel('room:manual').subscribe()
    await waitForChannelSubscribed(channel)
    await new Promise((resolve) => setTimeout(resolve, 10))

    expect(setAuth).not.toHaveBeenCalled()
    expect(testSetup.client.accessTokenValue).toBe(token)

    testSetup.cleanup()
  })

  test('drops a pending refresh on disconnect', async () => {
    const token = utils.generateJWT('1h')
    const accessToken = vi.fn(() => Promise.resolve(token))
    const testSetup = setupRealtimeTest({ accessToken })

    testSetup.connect()
    await vi.waitFor(() => expect(testSetup.client.accessTokenValue).toBe(token))
    accessToken.mockClear()

    testSetup.client._refreshAuthAfterJoin()
    await testSetup.client.disconnect()
    await new Promise((resolve) => setTimeout(resolve, 10))

    expect(accessToken).not.toHaveBeenCalled()

    testSetup.cleanup()
  })
})
