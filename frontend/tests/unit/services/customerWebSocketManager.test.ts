import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createCustomerWebSocketConnection } from '@/services/customerWebSocketManager'

vi.mock('@/config/runtime', () => ({
  getBackendUrl: vi.fn(() => 'https://backend.test')
}))

vi.mock('@/utils/logger', () => ({
  createLogger: vi.fn(() => ({
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn()
  }))
}))

class MockWebSocket {
  static CONNECTING = 0
  static OPEN = 1
  static CLOSED = 3

  static instances: MockWebSocket[] = []

  readyState = MockWebSocket.CONNECTING
  onopen: (() => void) | null = null
  onmessage: ((_event: { data: string }) => void) | null = null
  onerror: ((_event: unknown) => void) | null = null
  onclose: ((_event: { code: number; reason: string }) => void) | null = null
  send = vi.fn()

  constructor(readonly _url: string) {
    MockWebSocket.instances.push(this)
  }

  close(code = 1000, reason = '') {
    this.readyState = MockWebSocket.CLOSED
    this.onclose?.({ code, reason })
  }

  open() {
    this.readyState = MockWebSocket.OPEN
    this.onopen?.()
  }

  receive(data: unknown) {
    this.onmessage?.({ data: JSON.stringify(data) })
  }
}

describe('customerWebSocketManager', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    MockWebSocket.instances = []
    vi.stubGlobal('WebSocket', MockWebSocket)
  })

  it('forwards top-level message_updated events to the registered message callback', async () => {
    const connection = createCustomerWebSocketConnection({
      conversationId: 'conv-1',
      autoReconnect: false
    })
    const onMessage = vi.fn()
    connection.onMessage(onMessage)

    await connection.connect()
    const socket = MockWebSocket.instances[0]
    socket.open()
    socket.receive({
      type: 'message_updated',
      conversationId: 'conv-1',
      data: {
        conversationId: 'conv-1',
        messageId: 'msg-1',
        deliveryStatus: 'sent',
        isSent: true,
        platformMessageId: 'line_123'
      }
    })

    expect(onMessage).toHaveBeenCalledWith({
      type: 'message_updated',
      conversationId: 'conv-1',
      data: {
        conversationId: 'conv-1',
        messageId: 'msg-1',
        deliveryStatus: 'sent',
        isSent: true,
        platformMessageId: 'line_123'
      }
    })
  })

  it('opens no new socket after disconnect, whether waiting to retry or still connecting', async () => {
    vi.useFakeTimers()
    const waiting = createCustomerWebSocketConnection({ conversationId: 'conv-1' })
    await waiting.connect()
    MockWebSocket.instances[0].close(1006)
    waiting.disconnect()
    await vi.advanceTimersByTimeAsync(120_000)
    expect(MockWebSocket.instances).toHaveLength(1)

    // Browsers report 1006, asynchronously, when a CONNECTING socket is closed
    const connecting = createCustomerWebSocketConnection({ conversationId: 'conv-2' })
    await connecting.connect()
    const socket = MockWebSocket.instances[1]
    socket.close = () => { setTimeout(() => socket.onclose?.({ code: 1006, reason: '' })) }
    connecting.disconnect()
    await vi.advanceTimersByTimeAsync(120_000)
    expect(MockWebSocket.instances).toHaveLength(2)
    vi.useRealTimers()
  })

  it('keeps retrying past five failures, recovers on demand, and treats 4403 as final', async () => {
    vi.useFakeTimers()
    const latest = () => MockWebSocket.instances[MockWebSocket.instances.length - 1]
    const connection = createCustomerWebSocketConnection({ conversationId: 'conv-1' })
    await connection.connect()

    for (let i = 0; i < 8; i++) {
      latest().close(1006)
      await vi.advanceTimersByTimeAsync(60_000)
    }
    expect(MockWebSocket.instances).toHaveLength(9)

    // A refreshed token or restored network does not wait out the backoff
    for (const [target, type] of [[window, 'auth:token-refreshed'], [window, 'online'], [document, 'visibilitychange']] as const) {
      const before = MockWebSocket.instances.length
      latest().close(1006)
      target.dispatchEvent(new Event(type))
      expect(MockWebSocket.instances).toHaveLength(before + 1)
    }

    latest().close(4403)
    window.dispatchEvent(new Event('online'))
    await vi.advanceTimersByTimeAsync(300_000)
    expect(MockWebSocket.instances).toHaveLength(12)
    expect(connection.connectionState.value).toBe('error')

    connection.disconnect()
    const removed = vi.spyOn(window, 'removeEventListener')
    connection.disconnect()
    expect(removed).toHaveBeenCalledWith('online', expect.any(Function))
    vi.useRealTimers()
  })

  it('drops a half-open socket whose ping got no pong, and only then', async () => {
    vi.useFakeTimers()
    const connection = createCustomerWebSocketConnection({ conversationId: 'conv-1' })
    const onError = vi.fn()
    connection.onError(onError)
    await connection.connect()
    const socket = MockWebSocket.instances[0]
    socket.close = vi.fn() // half-open: close() does not report back
    socket.open()

    for (let i = 0; i < 3; i++) {
      await vi.advanceTimersByTimeAsync(30_000)
      socket.onmessage?.({ data: 'pong' })
    }
    expect(socket.send).toHaveBeenCalledTimes(3)
    expect(onError).not.toHaveBeenCalled()
    expect(MockWebSocket.instances).toHaveLength(1)

    await vi.advanceTimersByTimeAsync(62_000)
    expect(socket.close).toHaveBeenCalled()
    expect(MockWebSocket.instances).toHaveLength(2)

    connection.disconnect()
    await vi.advanceTimersByTimeAsync(300_000)
    expect(MockWebSocket.instances).toHaveLength(2)
    vi.useRealTimers()
  })

  it('probes an open socket as soon as the network returns', async () => {
    vi.useFakeTimers()
    const connection = createCustomerWebSocketConnection({ conversationId: 'conv-1' })
    await connection.connect()
    const socket = MockWebSocket.instances[0]
    socket.open()

    window.dispatchEvent(new Event('online'))
    expect(socket.send).toHaveBeenCalledWith('ping')
    await vi.advanceTimersByTimeAsync(7_000)
    expect(MockWebSocket.instances).toHaveLength(2)

    connection.disconnect()
    vi.useRealTimers()
  })
})
