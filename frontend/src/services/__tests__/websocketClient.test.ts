/**
 * WebSocket Client Service Tests
 * 測試目標: websocketClient.ts
 * 覆蓋率目標: ≥70%
 *
 * 測試重點:
 * 1. 連接建立與斷開
 * 2. 訊息收發
 * 3. 重連機制
 * 4. 錯誤處理
 * 5. 心跳機制
 * 6. 訊息隊列
 */

 

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import type {
  WebSocketClient} from '../websocketClient';
import { authenticatedFetch } from '@/api/authenticatedFetch'
import {
  createWebSocketClient,
  getGlobalWebSocketClient,
  destroyGlobalWebSocketClient,
  type WebSocketConfig,
  type WebSocketMessage
} from '../websocketClient'

// Mock auth store
vi.mock('@/stores/auth', () => ({
  useAuthStore: vi.fn(() => ({
    token: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJ1c2VySWQiOiJ1c2VyLTEiLCJyb2xlIjoiYWdlbnQiLCJleHAiOjk5OTk5OTk5OTl9.test',
    isAuthenticated: true,
    validateSession: vi.fn(() => true),
    shouldRefreshToken: vi.fn(() => false),
    refreshAuthToken: vi.fn().mockResolvedValue({ success: true }),
    user: { id: 'user-1', name: 'Test User', role: 'agent' }
  }))
}))

vi.mock('@/api/authenticatedFetch', () => ({
  authenticatedFetch: vi.fn(async () => ({
    ok: true,
    status: 200,
    json: async () => ({
      configuration: {
        websocketEnabled: true
      }
    })
  }))
}))

// Mock CloseEvent for test environment
class MockCloseEvent extends Event {
  public code: number
  public reason: string
  public wasClean: boolean

  constructor(type: string, init?: { code?: number; reason?: string; wasClean?: boolean }) {
    super(type)
    this.code = init?.code ?? 1000
    this.reason = init?.reason ?? ''
    this.wasClean = init?.wasClean ?? true
  }
}

// Assign to global for use in tests
// eslint-disable-next-line no-undef
global.CloseEvent = MockCloseEvent as unknown as typeof CloseEvent

// Mock WebSocket - Synchronous version for reliable testing
class MockWebSocket {
  // WebSocket state constants (CRITICAL for tests to work)
  static readonly CONNECTING = 0
  static readonly OPEN = 1
  static readonly CLOSING = 2
  static readonly CLOSED = 3

  public readyState: number = MockWebSocket.CONNECTING
  public url: string
  public protocol: string
  private _onopen: ((_event: Event) => void) | null = null
  private _onclose: ((_event: Event) => void) | null = null
  private _onmessage: ((_event: MessageEvent) => void) | null = null
  private _onerror: ((_event: Event) => void) | null = null

  constructor(url: string, protocols?: string | string[]) {
    this.url = url
    this.protocol = (Array.isArray(protocols) ? protocols[0] : protocols) || ''

    // SYNCHRONOUS connection for test reliability
    // Use setTimeout with 0 delay to defer to next tick
    setTimeout(() => {
      if (this.readyState === MockWebSocket.CONNECTING) {
        this.simulateOpen()
      }
    }, 0)
  }

  // Getters/Setters to track event handlers
  get onopen() { return this._onopen }
  set onopen(handler: ((_event: Event) => void) | null) {
    this._onopen = handler
  }

  get onclose() { return this._onclose }
  set onclose(handler: ((_event: Event) => void) | null) {
    this._onclose = handler
  }

  get onmessage() { return this._onmessage }
  set onmessage(handler: ((_event: MessageEvent) => void) | null) {
    this._onmessage = handler
  }

  get onerror() { return this._onerror }
  set onerror(handler: ((_event: Event) => void) | null) {
    this._onerror = handler
  }

  send(_data: string | ArrayBuffer | Blob): void {
    if (this.readyState !== MockWebSocket.OPEN) {
      throw new Error('WebSocket is not open')
    }
    // Simulate send
  }

  close(code?: number, reason?: string): void {
    this.readyState = MockWebSocket.CLOSING
    setTimeout(() => {
      this.readyState = MockWebSocket.CLOSED
      if (this._onclose) {
        this._onclose(new MockCloseEvent('close', { code, reason }))
      }
    }, 0)
  }

  // Helper methods for testing
  simulateOpen(): void {
    this.readyState = MockWebSocket.OPEN
    if (this._onopen) {
      this._onopen(new Event('open'))
    }
  }

  simulateMessage(data: WebSocketMessage): void {
    if (this._onmessage) {
      this._onmessage(new MessageEvent('message', {
        data: JSON.stringify(data)
      }))
    }
  }

  simulateRawMessage(data: string): void {
    if (this._onmessage) {
      this._onmessage(new MessageEvent('message', { data }))
    }
  }

  simulateError(): void {
    if (this._onerror) {
      this._onerror(new Event('error'))
    }
  }

  simulateClose(code = 1000, reason = 'Normal closure'): void {
    this.readyState = MockWebSocket.CLOSED
    if (this._onclose) {
      this._onclose(new MockCloseEvent('close', { code, reason }))
    }
  }
}

// Helper to properly wait for async WebSocket operations
async function waitForWebSocket() {
  // Advance timers to process setTimeout in MockWebSocket
  await vi.advanceTimersByTimeAsync(10)
  // Process microtask queue
  await Promise.resolve()
  await Promise.resolve()
}

// Track all clients created during tests
let createdClients: WebSocketClient[] = []

// Wrapper to track clients
function createTrackedClient(config?: WebSocketConfig): WebSocketClient {
  const client = createWebSocketClient(config)
  createdClients.push(client)
  return client
}

// Setup global WebSocket mock
beforeEach(async () => {
  // Clean up any previous clients first
  createdClients.forEach(client => {
    try {
      client.disconnect()
    } catch {
      // Ignore errors
    }
  })
  createdClients = []

  // Destroy any global client
  destroyGlobalWebSocketClient()

  // Setup mocks
  global.WebSocket = MockWebSocket as any

  // Re-enable fake timers for timer-dependent tests
  vi.useFakeTimers()

  // Flush any pending operations from previous tests
  await Promise.resolve()
  await Promise.resolve()
})

afterEach(async () => {
  // Disconnect all created clients
  createdClients.forEach(client => {
    try {
      client.disconnect()
    } catch {
      // Ignore errors during cleanup
    }
  })
  createdClients = []

  // Flush all pending timers before cleanup
  try {
    await vi.runAllTimersAsync()
  } catch {
    // Ignore timer errors during cleanup
  }

  // Flush pending microtasks
  await Promise.resolve()
  await Promise.resolve()

  vi.restoreAllMocks()
  vi.useRealTimers()
  destroyGlobalWebSocketClient()
})

describe('WebSocketClient', () => {
  describe('建立連接', () => {
    it('應該成功建立 WebSocket 連接', async () => {
      const client = createTrackedClient({
        url: 'ws://localhost:8787/websocket'
      })

      await client.connect()
      await waitForWebSocket()

      expect(client.connectionState.value).toBe('connected')
      expect(client.isConnected.value).toBe(true)
    })

    it('連接時不發出任何 HTTP 預檢請求 (audit W7)', async () => {
      vi.mocked(authenticatedFetch).mockClear()
      const fetchSpy = vi.spyOn(globalThis, 'fetch')
      const client = createTrackedClient({
        url: 'ws://localhost:8787/websocket'
      })

      await client.connect()
      await waitForWebSocket()

      expect(client.connectionState.value).toBe('connected')
      expect(authenticatedFetch).not.toHaveBeenCalled()
      expect(fetchSpy).not.toHaveBeenCalled()
      fetchSpy.mockRestore()
    })

    it('應該使用正確的 URL 連接', async () => {
      const url = 'ws://localhost:8787/websocket'
      const client = createTrackedClient({ url })

      await client.connect()
      await waitForWebSocket()

      const socket = (client as any).socket as MockWebSocket
      expect(socket.url).toBe(url)
    })

    it('應該在連接時設置正確的狀態', async () => {
      const client = createTrackedClient({
        url: 'ws://localhost:8787/websocket'
      })

      expect(client.connectionState.value).toBe('disconnected')

      // Start connection
      await client.connect()

      // After connection completes, check final state
      await waitForWebSocket()

      // 已連接狀態
      expect(client.connectionState.value).toBe('connected')
    })

    it('應該在 cookie session 沒有 JS token 時建立連接', async () => {
      const { useAuthStore } = await import('@/stores/auth')
      vi.mocked(useAuthStore).mockReturnValueOnce({
        token: null,
        refreshToken: null,
        isAuthenticated: true,
        validateSession: vi.fn(() => true),
        shouldRefreshToken: vi.fn(() => false),
        refreshAuthToken: vi.fn()
      } as any)

      const client = createTrackedClient({
        url: 'ws://localhost:8787/websocket'
      })

      await client.connect()
      await waitForWebSocket()

      expect(client.connectionState.value).toBe('connected')
      expect(client.isConnected.value).toBe(true)
    })

    it('應該用 refresh cookie 刷新 session，不要求 JS refreshToken', async () => {
      const refreshAuthToken = vi.fn().mockResolvedValue({ success: true })
      const { useAuthStore } = await import('@/stores/auth')
      vi.mocked(useAuthStore).mockReturnValueOnce({
        token: null,
        refreshToken: null,
        isAuthenticated: true,
        validateSession: vi.fn(() => true),
        shouldRefreshToken: vi.fn(() => true),
        refreshAuthToken
      } as any)

      const client = createTrackedClient({
        url: 'ws://localhost:8787/websocket'
      })

      await client.connect()
      await waitForWebSocket()

      expect(refreshAuthToken).toHaveBeenCalled()
      expect(client.connectionState.value).toBe('connected')
    })

    it('應該在沒有 URL 時拋出錯誤', async () => {
      const client = createTrackedClient({
        url: '' // Explicitly set empty URL
      })

      // Mock buildWebSocketUrl to return empty to force error
      vi.spyOn(client as any, 'buildWebSocketUrl').mockReturnValue('')

      await expect(client.connect()).rejects.toThrow('WebSocket URL is required')
    })
  })

  describe('斷開連接', () => {
    it('應該正常斷開連接', async () => {
      const client = createTrackedClient({
        url: 'ws://localhost:8787/websocket'
      })

      await client.connect()
      await waitForWebSocket()

      client.disconnect()

      expect(client.connectionState.value).toBe('disconnected')
      expect(client.isConnected.value).toBe(false)
    })

    it('應該清理所有計時器', async () => {
      const client = createTrackedClient({
        url: 'ws://localhost:8787/websocket',
        heartbeatInterval: 1000
      })

      await client.connect()
      await waitForWebSocket()

      client.disconnect()

      // 驗證計時器已清理
      expect((client as any).heartbeatTimer).toBeNull()
      expect((client as any).reconnectTimer).toBeNull()
    })
  })

  describe('訊息收發', () => {
    it('應該成功發送訊息', async () => {
      const client = createTrackedClient({
        url: 'ws://localhost:8787/websocket'
      })

      await client.connect()
      await waitForWebSocket()

      const socket = (client as any).socket as MockWebSocket
      const sendSpy = vi.spyOn(socket, 'send')

      const message: WebSocketMessage = {
        type: 'test',
        data: { hello: 'world' }
      }

      client.send(message)

      expect(sendSpy).toHaveBeenCalled()
      const callArgs = sendSpy.mock.calls[0]
      const sentData = callArgs ? JSON.parse(callArgs[0] as string) : {}
      expect(sentData.type).toBe('test')
      expect(sentData.data).toEqual({ hello: 'world' })
    })

    it('應該接收並處理訊息', async () => {
      const client = createTrackedClient({
        url: 'ws://localhost:8787/websocket'
      })

      let receivedMessage: WebSocketMessage | null = null
      client.setEventHandlers({
        onMessage: (msg) => {
          receivedMessage = msg
        }
      })

      await client.connect()
      await waitForWebSocket()

      const socket = (client as any).socket as MockWebSocket
      const testMessage: WebSocketMessage = {
        type: 'conversation.new_message',
        data: { content: 'Hello!' },
        timestamp: Date.now()
      }

      socket.simulateMessage(testMessage)

      expect(receivedMessage).toEqual(testMessage)
      expect(client.lastMessage.value).toEqual(testMessage)
    })

    it('應該在未連接時將訊息加入隊列', () => {
      const client = createTrackedClient({
        url: 'ws://localhost:8787/websocket'
      })

      const message: WebSocketMessage = {
        type: 'test',
        data: { hello: 'world' }
      }

      client.send(message)

      expect(client.queueSize.value).toBe(1)
    })

    it('應該在連接後發送隊列中的訊息', async () => {
      const client = createTrackedClient({
        url: 'ws://localhost:8787/websocket'
      })

      // 未連接時發送訊息
      const message1: WebSocketMessage = { type: 'msg1', data: {} }
      const message2: WebSocketMessage = { type: 'msg2', data: {} }

      client.send(message1)
      client.send(message2)

      expect(client.queueSize.value).toBe(2)

      // 建立連接
      await client.connect()
      await waitForWebSocket()

      // 等待隊列處理完成 - queue is processed after connection
      await vi.advanceTimersByTimeAsync(100)

      // 驗證隊列已清空
      expect(client.queueSize.value).toBe(0)
    })

    it('應該限制訊息隊列大小', () => {
      const maxSize = 5
      const client = createTrackedClient({
        url: 'ws://localhost:8787/websocket',
        messageQueueMaxSize: maxSize
      })

      // 發送超過限制的訊息
      for (let i = 0; i < maxSize + 3; i++) {
        client.send({ type: `msg${i}`, data: {} })
      }

      expect(client.queueSize.value).toBeLessThanOrEqual(maxSize)
    })
  })

  describe('重連機制', () => {
    it('應該在連接斷開後自動重連', async () => {
      const client = createTrackedClient({
        url: 'ws://localhost:8787/websocket',
        reconnect: true,
        reconnectInterval: 100
      })

      await client.connect()
      await waitForWebSocket()

      const socket = (client as any).socket as MockWebSocket

      // 模擬連接斷開
      socket.simulateClose(1006, 'Abnormal closure')
      await waitForWebSocket()

      expect(client.connectionState.value).toBe('reconnecting')
      expect(client.reconnectAttempt.value).toBeGreaterThan(0)
    })

    it('應該在異常斷線後排程重連並恢復連線', async () => {
      const client = createTrackedClient({
        url: 'ws://localhost:8787/websocket',
        reconnect: true,
        reconnectInterval: 1000,
        maxReconnectAttempts: 3
      })

      await client.connect()
      await waitForWebSocket()

      const socket = (client as any).socket as MockWebSocket
      socket.simulateClose(1006)

      expect(client.connectionState.value).toBe('reconnecting')
      expect(client.reconnectAttempt.value).toBe(1)

      await vi.advanceTimersByTimeAsync(2000)
      await waitForWebSocket()

      expect(client.connectionState.value).toBe('connected')
      expect(client.isConnected.value).toBe(true)
    })

    it('應該在後續異常斷線後重新啟動重連流程', async () => {
      const maxAttempts = 3
      const client = createTrackedClient({
        url: 'ws://localhost:8787/websocket',
        reconnect: true,
        reconnectInterval: 100,
        maxReconnectAttempts: maxAttempts
      })

      await client.connect()
      await waitForWebSocket()

      for (let i = 0; i < maxAttempts; i++) {
        const socket = (client as any).socket as MockWebSocket
        socket.simulateClose(1006)

        expect(client.connectionState.value).toBe('reconnecting')
        expect(client.reconnectAttempt.value).toBe(1)

        await vi.advanceTimersByTimeAsync(2000)
        await waitForWebSocket()

        expect(client.connectionState.value).toBe('connected')
      }
    })

    it('應該在手動斷開時不自動重連', async () => {
      const client = createTrackedClient({
        url: 'ws://localhost:8787/websocket',
        reconnect: true
      })

      await client.connect()
      await waitForWebSocket()

      client.disconnect()

      // Wait for disconnect to complete
      await vi.advanceTimersByTimeAsync(100)

      // State should be disconnected or closed (both are acceptable for manual disconnect)
      expect(['disconnected', 'closed']).toContain(client.connectionState.value)
      expect((client as any).reconnectTimer).toBeNull()
    })
  })

  describe('心跳機制', () => {
    it('應該定期發送心跳訊息', async () => {
      const heartbeatInterval = 1000
      const client = createTrackedClient({
        url: 'ws://localhost:8787/websocket',
        heartbeatInterval
      })

      await client.connect()
      await waitForWebSocket()

      const socket = (client as any).socket as MockWebSocket
      const sendSpy = vi.spyOn(socket, 'send')

      // 等待第一次心跳
      await vi.advanceTimersByTimeAsync(heartbeatInterval)

      expect(sendSpy).toHaveBeenCalled()
      const calls = sendSpy.mock.calls
      const heartbeatCall = calls.find(call => call[0] === 'ping')
      expect(heartbeatCall).toBeDefined()
    })

    it('handles raw pong as heartbeat without routing it as an app message', async () => {
      const client = createTrackedClient({
        url: 'ws://localhost:8787/websocket',
        heartbeatInterval: 1000
      })

      const onHeartbeat = vi.fn()
      const onMessage = vi.fn()
      client.setEventHandlers({ onHeartbeat, onMessage })

      await client.connect()
      await waitForWebSocket()

      await vi.advanceTimersByTimeAsync(10)

      const socket = (client as any).socket as MockWebSocket
      socket.simulateRawMessage('pong')

      expect(onHeartbeat).toHaveBeenCalledTimes(1)
      expect(onMessage).not.toHaveBeenCalled()
      expect(client.lastMessage.value).toBeNull()
    })

    it('keeps the socket while every ping is answered, however late the timer runs', async () => {
      const client = createTrackedClient({
        url: 'ws://localhost:8787/websocket',
        heartbeatInterval: 1000
      })
      await client.connect()
      await waitForWebSocket()
      const socket = (client as any).socket as MockWebSocket

      for (let tick = 0; tick < 3; tick++) {
        // A throttled tab: far more wall clock than the old 35 s limit passes per tick
        vi.setSystemTime(Date.now() + 60_000)
        await vi.advanceTimersByTimeAsync(1000)
        socket.simulateRawMessage('pong')
      }

      expect((client as any).socket).toBe(socket)
      expect(client.connectionState.value).toBe('connected')
    })

    it('replaces a socket whose ping got no pong by the next tick', async () => {
      const client = createTrackedClient({
        url: 'ws://localhost:8787/websocket',
        heartbeatInterval: 1000
      })
      await client.connect()
      await waitForWebSocket()
      const socket = (client as any).socket as MockWebSocket

      await vi.advanceTimersByTimeAsync(2000)
      expect((client as any).socket).not.toBe(socket)
      await vi.advanceTimersByTimeAsync(2000)
      await waitForWebSocket()

      expect((client as any).socket).toBeTruthy()
      expect((client as any).socket).not.toBe(socket)
    })
  })

  describe('錯誤處理', () => {
    it('應該處理 WebSocket 錯誤', async () => {
      const client = createTrackedClient({
        url: 'ws://localhost:8787/websocket'
      })

      let errorReceived: Error | null = null
      client.setEventHandlers({
        onError: (error) => {
          errorReceived = error
        }
      })

      await client.connect()
      await waitForWebSocket()

      const socket = (client as any).socket as MockWebSocket
      socket.simulateError()

      expect(errorReceived).toBeTruthy()
      expect(client.lastError.value).toBeTruthy()
    })

    it('應該處理無效的訊息格式', async () => {
      const client = createTrackedClient({
        url: 'ws://localhost:8787/websocket'
      })

      await client.connect()
      await waitForWebSocket()

      const socket = (client as any).socket as MockWebSocket

      // Verify client is connected before sending invalid message
      expect(client.isConnected.value).toBe(true)

      // 發送無效的 JSON - should not crash
      expect(() => {
        if (socket.onmessage) {
          socket.onmessage(new MessageEvent('message', {
            data: 'invalid json{'
          }))
        }
      }).not.toThrow()

      // Wait for error processing
      await vi.advanceTimersByTimeAsync(10)
      await Promise.resolve()

      // A malformed frame must not tear down the connection
      expect(client.isConnected.value).toBe(true)
      expect(client.connectionState.value).toBe('connected')
    })

    it('應該處理認證失敗的情況', async () => {
      // Mock auth store with an unauthenticated cookie session
      const { useAuthStore } = await import('@/stores/auth')
      vi.mocked(useAuthStore).mockReturnValueOnce({
        token: null,
        isAuthenticated: false,
        validateSession: vi.fn(() => false),
        shouldRefreshToken: vi.fn(() => false),
        refreshAuthToken: vi.fn()
      } as any)

      const client = createTrackedClient({
        url: 'ws://localhost:8787/websocket',
        reconnect: false
      })

      await expect(client.connect()).rejects.toThrow()
      expect(client.connectionState.value).toBe('error')
    })
  })

  describe('事件處理', () => {
    it('應該支持註冊事件監聽器', async () => {
      const client = createTrackedClient({
        url: 'ws://localhost:8787/websocket'
      })

      let messageReceived = false
      client.setEventHandlers({
        onMessage: () => {
          messageReceived = true
        }
      })

      await client.connect()
      await waitForWebSocket()

      const socket = (client as any).socket as MockWebSocket
      socket.simulateMessage({ type: 'test', data: {} })

      expect(messageReceived).toBe(true)
    })

    it('應該支持清除事件監聽器', async () => {
      const client = createTrackedClient({
        url: 'ws://localhost:8787/websocket'
      })

      let callCount = 0
      client.setEventHandlers({
        onMessage: () => {
          callCount++
        }
      })

      await client.connect()
      await waitForWebSocket()

      const socket = (client as any).socket as MockWebSocket
      socket.simulateMessage({ type: 'test', data: {} })
      expect(callCount).toBe(1)

      client.clearEventHandlers()
      socket.simulateMessage({ type: 'test', data: {} })

      expect(callCount).toBe(1) // 不應該增加
    })

    it('應該觸發連接狀態變化事件', async () => {
      const client = createTrackedClient({
        url: 'ws://localhost:8787/websocket'
      })

      const states: string[] = []
      client.setEventHandlers({
        onConnectionChange: (state) => {
          states.push(state)
        }
      })

      await client.connect()
      await waitForWebSocket()

      expect(states).toContain('connecting')
      expect(states).toContain('connected')
    })
  })

  describe('全局實例管理', () => {
    it('應該返回單例實例', () => {
      const instance1 = getGlobalWebSocketClient()
      const instance2 = getGlobalWebSocketClient()

      expect(instance1).toBe(instance2)
    })

    it('應該能夠銷毀全局實例', () => {
      const instance1 = getGlobalWebSocketClient()
      destroyGlobalWebSocketClient()
      const instance2 = getGlobalWebSocketClient()

      expect(instance1).not.toBe(instance2)
    })

    it('應該在銷毀時斷開連接', async () => {
      const client = getGlobalWebSocketClient({
        url: 'ws://localhost:8787/websocket'
      })

      await client.connect()
      await waitForWebSocket()

      expect(client.isConnected.value).toBe(true)

      destroyGlobalWebSocketClient()

      // Wait for disconnect to complete
      await vi.advanceTimersByTimeAsync(10)

      expect(client.isConnected.value).toBe(false)
    })
  })

  describe('配置選項', () => {
    it('應該使用默認配置', () => {
      const client = createTrackedClient()

      const config = (client as any).config
      expect(config.reconnect).toBe(true)
      expect(config.maxReconnectAttempts).toBe(10)
      expect(config.heartbeatInterval).toBe(30000)
    })

    it('應該合併自定義配置', () => {
      const client = createTrackedClient({
        url: 'ws://localhost:8787/websocket',
        reconnect: false,
        heartbeatInterval: 5000
      })

      const config = (client as any).config
      expect(config.url).toBe('ws://localhost:8787/websocket')
      expect(config.reconnect).toBe(false)
      expect(config.heartbeatInterval).toBe(5000)
      expect(config.maxReconnectAttempts).toBe(10) // 默認值
    })

    it('應該支持禁用自動重連', async () => {
      const client = createTrackedClient({
        url: 'ws://localhost:8787/websocket',
        reconnect: false
      })

      await client.connect()
      await waitForWebSocket()

      const socket = (client as any).socket as MockWebSocket
      socket.simulateClose(1006)

      await vi.advanceTimersByTimeAsync(5000)

      // With reconnect disabled, state could be 'disconnected', 'closed', or 'error' (all valid)
      expect(['disconnected', 'closed', 'error']).toContain(client.connectionState.value)
      expect(client.reconnectAttempt.value).toBe(0)
    })
  })
})
