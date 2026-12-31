import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Router } from 'vue-router'
import { useNotificationActions } from './useNotificationActions'

const { showError } = vi.hoisted(() => ({ showError: vi.fn() }))
vi.mock('@/composables/useToast', () => ({ useToast: () => ({ showError }) }))

const actions = (result: boolean | null) => {
  const store = { markAsRead: vi.fn().mockResolvedValue(result), markAllAsRead: vi.fn().mockResolvedValue(result), deleteNotification: vi.fn().mockResolvedValue(result) }
  return useNotificationActions(store as never, vi.fn(), { push: vi.fn() } as unknown as Router)
}

describe('useNotificationActions failures', () => {
  beforeEach(() => vi.clearAllMocks())

  it('toasts each failed write once', async () => {
    const { handleMarkRead, handleMarkAllRead, handleDelete } = actions(false)
    await handleMarkRead('1')
    await handleMarkAllRead()
    await handleDelete('1')
    expect(showError).toHaveBeenCalledTimes(3)
  })

  it('stays quiet for an ignored duplicate and for a click on the notification', async () => {
    const { handleDelete, handleNotificationClick } = actions(null)
    await handleDelete('1')
    handleNotificationClick({ id: '1', isRead: false, type: 'system' } as never)
    expect(showError).not.toHaveBeenCalled()
  })
})
