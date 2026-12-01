import { test, expect, type Page, type WebSocketRoute } from '@playwright/test'

const adminAgent = {
  id: 'admin-1',
  email: 'admin@example.test',
  name: 'Admin',
  displayName: 'Admin',
  role: 'admin',
  isActive: true,
  primaryTeamId: 1,
  createdAt: Date.now(),
}

const existingConversation = {
  id: 'conv-existing',
  customerId: 101,
  assignedTeamId: 1,
  assignedUserId: null,
  status: 'active',
  platform: 'line',
  platformUserId: 'line-existing',
  customerName: 'Existing Customer',
  customer: {
    id: 101,
    name: 'Existing Customer',
    platform: 'line',
    platformUserId: 'line-existing',
    createdAt: '2026-06-10T09:00:00.000Z',
  },
  assignedTeam: {
    id: 1,
    name: 'Support',
  },
  lastMessageContent: 'Before reconnect',
  lastMessageAt: '2026-06-10T10:00:00.000Z',
  lastMessageAtActual: '2026-06-10T10:00:00.000Z',
  unreadCount: 0,
  createdAt: '2026-06-10T09:00:00.000Z',
  updatedAt: '2026-06-10T10:00:00.000Z',
}

const missedConversation = {
  id: 'conv-missed',
  customerId: 202,
  assignedTeamId: 1,
  assignedUserId: null,
  status: 'active',
  platform: 'line',
  platformUserId: 'line-missed',
  customerName: 'Missed During Reconnect',
  customer: {
    id: 202,
    name: 'Missed During Reconnect',
    platform: 'line',
    platformUserId: 'line-missed',
    createdAt: '2026-06-10T10:59:00.000Z',
  },
  assignedTeam: {
    id: 1,
    name: 'Support',
  },
  lastMessageContent: 'Created while socket was down',
  lastMessageAt: '2026-06-10T11:00:00.000Z',
  lastMessageAtActual: '2026-06-10T11:00:00.000Z',
  unreadCount: 1,
  createdAt: '2026-06-10T10:59:00.000Z',
  updatedAt: '2026-06-10T11:00:00.000Z',
}

async function installApiMocks(
  page: Page,
  getConversations: () => Array<typeof existingConversation>,
  onListRequest: () => void
) {
  let loggedIn = false

  await page.route(/\/api\//, async (route) => {
    const url = new URL(route.request().url())

    if (!url.pathname.startsWith('/api/')) {
      await route.fallback()
      return
    }

    if (url.pathname === '/api/auth/login') {
      loggedIn = true
      await route.fulfill({
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          data: {
            agent: adminAgent,
            sessionId: 'session-cookie-backed',
            expiresIn: 60 * 60 * 24 * 7,
          },
        }),
      })
      return
    }

    if (url.pathname === '/api/auth/me') {
      await route.fulfill({
        status: loggedIn ? 200 : 401,
        contentType: 'application/json',
        body: JSON.stringify(
          loggedIn
            ? { success: true, data: adminAgent }
            : { success: false, status: 401, error: 'Unauthorized' }
        ),
      })
      return
    }

    if (url.pathname === '/api/auth/refresh') {
      await route.fulfill({
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: { expiresIn: 60 * 60 * 24 * 7 } }),
      })
      return
    }

    if (url.pathname === '/api/conversations') {
      onListRequest()
      const items = getConversations()
      await route.fulfill({
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          data: {
            items,
            page: 1,
            pageSize: 20,
            total: items.length,
            totalPages: 1,
          },
        }),
      })
      return
    }

    if (url.pathname === '/api/conversations/waiting') {
      return route.fulfill({ json: {
        success: true, data: { items: [], total: 0, generatedAt: new Date().toISOString() },
      } })
    }

    if (url.pathname === '/api/conversations/stats') {
      const items = getConversations()
      await route.fulfill({
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          data: {
            total: items.length,
            active: items.length,
            open: items.length,
            closed: 0,
            byTeam: [{ teamId: 1, open: items.length, closed: 0 }],
            unreadConversations: items.filter(item => item.unreadCount > 0).length,
            oldestUnreadAt: null,
            assigned: 0,
            pending: 0,
            unreadCount: items.reduce((sum, item) => sum + (item.unreadCount ?? 0), 0),
          },
        }),
      })
      return
    }

    if (url.pathname === '/api/customers/tags/available') {
      await route.fulfill({
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          data: [],
          pagination: { page: 1, limit: 100, total: 0, totalPages: 0 },
        }),
      })
      return
    }

    if (url.pathname === '/api/teams' || url.pathname === '/api/teams/members') {
      await route.fulfill({
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: [] }),
      })
      return
    }

    await route.fulfill({
      contentType: 'application/json',
      status: 404,
      body: JSON.stringify({ success: false, error: 'Unmocked endpoint' }),
    })
  })
}

async function login(page: Page) {
  await page.goto('/login', { waitUntil: 'domcontentloaded' })
  await page.getByRole('textbox', { name: '電子郵件' }).fill('admin@example.test')
  await page.getByRole('textbox', { name: '密碼' }).fill('Password1')
  const loginResponsePromise = page.waitForResponse((response) =>
    response.url().includes('/api/auth/login')
  )
  await page.getByRole('button', { name: '登入', exact: true }).click()
  await expect((await loginResponsePromise).status()).toBe(200)
  await expect
    .poll(() => page.evaluate(() => sessionStorage.getItem('sessionExpiry')), { timeout: 5000 })
    .not.toBeNull()
  await expect
    .poll(() => page.evaluate(() => sessionStorage.getItem('currentAgent')), { timeout: 5000 })
    .toContain('admin@example.test')
}

test.describe('ADR 0002 reconnect reconciliation', () => {
  test('recovers conversation state through HTTP after WebSocket reconnect', async ({ page }) => {
    test.setTimeout(45000)

    let includeMissedConversation = false
    let conversationListCalls = 0

    const sockets: WebSocketRoute[] = []
    await page.routeWebSocket('**/api/websocket/connect*', socket => { sockets.push(socket) })
    await installApiMocks(page, () => {
      return includeMissedConversation
        ? [missedConversation, existingConversation]
        : [existingConversation]
    }, () => { conversationListCalls++ })

    await login(page)
    await page.goto('/conversations')

    await expect(page.getByText('Existing Customer').first()).toBeVisible()
    await expect(page.getByText('Missed During Reconnect').first()).toBeHidden()
    await expect(page.getByRole('status', { name: '即時連線正常' })).toBeVisible()

    const socketsBeforeReconnect = sockets.length
    const callsBeforeReconnect = conversationListCalls
    includeMissedConversation = true

    await sockets.at(-1)!.close({ code: 1006, reason: 'network drop' })

    await expect
      .poll(() => sockets.length, { timeout: 12000 })
      .toBeGreaterThan(socketsBeforeReconnect)
    await expect
      .poll(() => conversationListCalls, { timeout: 12000 })
      .toBeGreaterThan(callsBeforeReconnect)
    await expect(page.getByText('Missed During Reconnect').first()).toBeVisible()
  })
})
