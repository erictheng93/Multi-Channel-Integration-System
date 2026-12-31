import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useNotificationsStore } from './notifications'
import { notificationApi, type Notification, type NotificationType } from '@/api/notifications'

const make = (id: string, type: NotificationType): Notification => ({
  id,
  userId: 'u1',
  type,
  title: 't',
  content: 'c',
  priority: 'normal',
  isRead: false,
  createdAt: '2026-01-01T00:00:00.000Z'
})

describe('notifications store informational types', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
  })

  it('does not bump unreadCount for new_conversation or customer_followed', () => {
    const store = useNotificationsStore()
    store.addNotification(make('1', 'new_conversation'))
    store.addNotification(make('2', 'customer_followed'))
    expect(store.unreadCount).toBe(0)
    expect(store.notifications).toHaveLength(2)

    store.addNotification(make('3', 'new_message'))
    expect(store.unreadCount).toBe(1)
  })

  it('badge follows badgeUnread while hasUnread follows the real unread total', async () => {
    const store = useNotificationsStore()
    vi.spyOn(notificationApi, 'getStats').mockResolvedValue({
      success: true,
      data: { total: 24, unread: 24, badgeUnread: 0 }
    } as never)

    await store.fetchStats()

    expect(store.unreadCount).toBe(0)
    expect(store.stats?.unread).toBe(24)
    expect(store.hasUnread).toBe(true)
  })
})

describe('notifications store optimistic writes', () => {
  const stats = () => ({
    total: 2, unread: 2, badgeUnread: 2,
    byType: { new_message: { total: 2, unread: 2 } },
    byPriority: { normal: { total: 2, unread: 2 } },
    timeRange: { today: 0, thisWeek: 0, thisMonth: 0 }
  }) as never

  const setup = () => {
    const store = useNotificationsStore()
    store.addNotification(make('1', 'new_message'))
    store.addNotification(make('2', 'new_message'))
    store.stats = stats()
    store.pagination.total = 2
    return store
  }

  beforeEach(() => {
    setActivePinia(createPinia())
    vi.restoreAllMocks()
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  it.each([
    ['refused', () => Promise.resolve({ success: false })],
    ['thrown', () => Promise.reject(new Error('net'))]
  ])('delete updates every counter and both lists, then undoes them when %s', async (_name, reply) => {
    vi.spyOn(notificationApi, 'delete').mockImplementation(reply as never)
    const store = setup()

    const pending = store.deleteNotification('1')
    expect(store.notifications.map(n => n.id)).toEqual(['2'])
    expect(store.recentNotifications.map(n => n.id)).toEqual(['2'])
    expect(store.unreadCount).toBe(1)
    expect(store.stats).toMatchObject({ total: 1, unread: 1, badgeUnread: 1, byType: { new_message: { total: 1, unread: 1 } } })
    expect(store.pagination.total).toBe(1)
    expect(await store.deleteNotification('1')).toBeNull()

    expect(await pending).toBe(false)
    expect(store.notifications.map(n => n.id)).toEqual(['2', '1'])
    expect(store.recentNotifications.map(n => n.id)).toEqual(['2', '1'])
    expect(store.unreadCount).toBe(2)
    expect(store.stats).toMatchObject({ total: 2, unread: 2, badgeUnread: 2 })
    expect(store.pagination.total).toBe(2)
  })

  it('mark one read updates the recent copy and stats, and undoes them', async () => {
    vi.spyOn(notificationApi, 'markAsRead').mockResolvedValue({ success: false })
    const store = setup()

    const pending = store.markAsRead('1')
    expect(store.recentNotifications.find(n => n.id === '1')?.isRead).toBe(true)
    expect(store.stats).toMatchObject({ unread: 1, badgeUnread: 1 })

    await pending
    expect(store.recentNotifications.find(n => n.id === '1')?.isRead).toBe(false)
    expect(store.stats).toMatchObject({ unread: 2, badgeUnread: 2 })
    expect(store.unreadCount).toBe(2)
  })

  it('failed mark all keeps a notification that arrived meanwhile and counts it', async () => {
    vi.spyOn(notificationApi, 'markAllAsRead').mockResolvedValue({ success: false })
    const store = setup()

    const pending = store.markAllAsRead()
    expect(store.unreadCount).toBe(0)
    store.addNotification(make('3', 'new_message'))
    await pending

    expect(store.notifications.map(n => n.id)).toEqual(['3', '2', '1'])
    expect(store.notifications.every(n => !n.isRead)).toBe(true)
    expect(store.unreadCount).toBe(3)
    expect(store.stats).toMatchObject({ unread: 2, badgeUnread: 2 })
  })
})
