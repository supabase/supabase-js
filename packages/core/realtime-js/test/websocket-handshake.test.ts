// @vitest-environment node
// Uses the runtime's built-in WebSocket, whose events on a failed handshake differ between Node.js
// versions. CI runs this file on each of them (see `test-websocket-runtimes` in ci-core.yml).
import { createServer, Server } from 'node:http'
import type { AddressInfo, Socket } from 'node:net'
import { afterEach, describe, expect, test, vi } from 'vitest'
import RealtimeClient from '../src/RealtimeClient'

const listen = (server: Server) =>
  new Promise<number>((resolve) =>
    server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port))
  )

const close = (server: Server) => new Promise((resolve) => server.close(resolve))

describe('failed handshake with the built-in WebSocket', () => {
  let client: RealtimeClient
  let server: Server | undefined

  const connect = (port: number) => {
    const reconnectAfterMs = vi.fn(() => 50)
    client = new RealtimeClient(`ws://127.0.0.1:${port}/socket`, {
      params: { apikey: 'k' },
      reconnectAfterMs,
    })
    client.connect()
    return reconnectAfterMs
  }

  afterEach(async () => {
    await client.disconnect()
    if (server) await close(server)
    server = undefined
  })

  test('keeps reconnecting while the server replies 503', async () => {
    let attempts = 0
    server = createServer()
    server.on('upgrade', (_request, socket: Socket) => {
      attempts++
      socket.end(
        'HTTP/1.1 503 Service Unavailable\r\nContent-Length: 0\r\nConnection: close\r\n\r\n'
      )
    })

    connect(await listen(server))

    await vi.waitFor(() => expect(attempts).toBeGreaterThanOrEqual(3), { timeout: 10_000 })
  }, 15_000)

  test('keeps reconnecting while the connection is refused', async () => {
    // A port that was just released has nothing listening on it.
    const released = createServer()
    const port = await listen(released)
    await close(released)

    const reconnectAfterMs = connect(port)

    await vi.waitFor(() => expect(reconnectAfterMs.mock.calls.length).toBeGreaterThanOrEqual(3), {
      timeout: 10_000,
    })
  }, 15_000)
})
