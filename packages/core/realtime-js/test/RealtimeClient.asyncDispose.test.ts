import { beforeEach, afterEach, expect, describe, test, vi } from 'vitest'
import { type TestSetup, setupRealtimeTest } from './helpers/setup'

import RealtimeChannel from '../src/RealtimeChannel'
import RealtimeClient from '../src/RealtimeClient'

let testSetup: TestSetup

beforeEach(() => {
  testSetup = setupRealtimeTest()
})

afterEach(() => {
  testSetup.cleanup()
})

describe('Symbol.asyncDispose', () => {
  test('is defined on the channel and client prototypes', () => {
    expect(typeof Symbol.asyncDispose).toBe('symbol')
    expect(typeof RealtimeChannel.prototype[Symbol.asyncDispose]).toBe('function')
    expect(typeof RealtimeClient.prototype[Symbol.asyncDispose]).toBe('function')
    // The method is not installed under the string key "undefined".
    expect(Object.prototype.hasOwnProperty.call(RealtimeChannel.prototype, 'undefined')).toBe(false)
  })

  test('disposing a channel removes it from the client', async () => {
    const channel = testSetup.client.channel('topic')
    const removeSpy = vi.spyOn(testSetup.client, 'removeChannel')
    expect(testSetup.client.getChannels().length).toBe(1)

    await channel[Symbol.asyncDispose]()

    expect(removeSpy).toHaveBeenCalledWith(channel)
    expect(testSetup.client.getChannels().length).toBe(0)
    expect(testSetup.client.socketAdapter.getSocket().channels.length).toBe(0)
  })

  test('await using removes the channel when the scope exits, also on a throw', async () => {
    const run = async () => {
      await using channel = testSetup.client.channel('topic')
      channel.subscribe()
      expect(testSetup.client.getChannels().length).toBe(1)
      throw new Error('assertion failed')
    }

    await expect(run()).rejects.toThrow('assertion failed')
    expect(testSetup.client.getChannels().length).toBe(0)
  })

  test('disposing the client removes every channel and disconnects', async () => {
    const removeAllSpy = vi.spyOn(testSetup.client, 'removeAllChannels')
    const disconnectSpy = vi.spyOn(testSetup.client, 'disconnect')
    testSetup.client.channel('chan1').subscribe()
    testSetup.client.channel('chan2').subscribe()

    await testSetup.client[Symbol.asyncDispose]()

    expect(removeAllSpy).toHaveBeenCalledOnce()
    expect(disconnectSpy).toHaveBeenCalled()
    expect(testSetup.client.getChannels().length).toBe(0)
  })
})
