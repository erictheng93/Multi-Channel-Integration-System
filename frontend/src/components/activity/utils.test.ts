import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import type { ActivityLog } from '@/api/activities'
import {
  groupActivitiesByDate,
  getActionIconStyle,
  formatActivityDetails,
  getActivityDescription,
  getRoleLabel,
  getActionLabel,
} from './utils'

// Factory function for creating a default ActivityLog object
function makeActivity(overrides: Partial<ActivityLog> = {}): ActivityLog {
  return {
    id: 1,
    userId: 'user-1',
    userName: 'Test User',
    userRole: 'agent',
    action: 'user_login',
    resourceType: 'system',
    resourceId: undefined,
    details: undefined,
    ipAddress: '127.0.0.1',
    userAgent: 'Mozilla/5.0',
    createdAt: '2026-03-20T10:00:00.000Z',
    ...overrides,
  }
}

// ─── groupActivitiesByDate ────────────────────────────────────────────────────

describe('groupActivitiesByDate', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime('2026-03-20T10:00:00Z')
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('returns empty array for empty input', () => {
    const result = groupActivitiesByDate([])
    expect(result).toEqual([])
  })

  it("groups today's activities under a single group labeled '\u4eca\u5929'", () => {
    const activities = [
      makeActivity({ createdAt: '2026-03-20T09:00:00.000Z' }),
      makeActivity({ id: 2, createdAt: '2026-03-20T08:00:00.000Z' }),
    ]
    const result = groupActivitiesByDate(activities)
    expect(result).toHaveLength(1)
    expect(result[0]!.label).toBe('\u4eca\u5929')
    expect(result[0]!.activities).toHaveLength(2)
  })

  it("groups yesterday's activities separately from today", () => {
    const activities = [
      makeActivity({ id: 1, createdAt: '2026-03-20T09:00:00.000Z' }),
      makeActivity({ id: 2, createdAt: '2026-03-19T09:00:00.000Z' }),
    ]
    const result = groupActivitiesByDate(activities)
    expect(result).toHaveLength(2)
    const labels = result.map(g => g.label)
    expect(labels).toContain('\u4eca\u5929')
    expect(labels).toContain('\u6628\u5929')
  })

  it('uses formatted date for older activities (not today/yesterday)', () => {
    const activities = [
      makeActivity({ id: 1, createdAt: '2026-03-18T09:00:00.000Z' }),
    ]
    const result = groupActivitiesByDate(activities)
    expect(result).toHaveLength(1)
    const first = result[0]!
    expect(first.label).not.toBe('\u4eca\u5929')
    expect(first.label).not.toBe('\u6628\u5929')
    // Should be a formatted date string (zh-TW locale or similar)
    expect(first.label.length).toBeGreaterThan(0)
  })
})

// ─── getActionIconStyle ───────────────────────────────────────────────────────

describe('getActionIconStyle', () => {
  it('returns accent style for user_login', () => {
    const style = getActionIconStyle('user_login')
    expect(style.bgClass).toContain('--ui-accent-soft')
    expect(style.icon).toBeDefined()
  })

  it('returns green style for message_send', () => {
    const style = getActionIconStyle('message_send')
    expect(style.bgClass).toContain('--ui-green-soft')
  })

  it('returns orange style for conversation_assign', () => {
    const style = getActionIconStyle('conversation_assign')
    expect(style.bgClass).toContain('--ui-orange-soft')
  })

  it('returns indigo token for settings_update', () => {
    const style = getActionIconStyle('settings_update')
    expect(style.bgClass).toContain('--ui-indigo-soft')
  })

  it('returns teal token for team_invite', () => {
    const style = getActionIconStyle('team_invite')
    expect(style.bgClass).toContain('--ui-teal-soft')
  })

  it('returns a default style for unknown actions', () => {
    const style = getActionIconStyle('completely_unknown_action')
    expect(style).toBeDefined()
    expect(style.bgClass).toBeTruthy()
    expect(style.icon).toBeDefined()
  })
})

// ─── formatActivityDetails ────────────────────────────────────────────────────

describe('formatActivityDetails', () => {
  it('shows the last failed sign-in in local time', () => {
    const at = '2026-12-24T01:14:00.000Z'
    expect(formatActivityDetails({ targetName: 'Amy', failureCount: 2, lastAttemptAt: at }, 'user_login_failed')).toEqual([
      { key: '失敗次數', value: '2', type: 'default' },
      { key: '最後一次嘗試', value: new Date(at).toLocaleString('zh-TW', { hour12: false }), type: 'default' }
    ])
  })

  // Null/undefined handling
  it('returns [] for null details', () => {
    expect(formatActivityDetails(null, 'user_login')).toEqual([])
  })

  it('returns [] for undefined details', () => {
    expect(formatActivityDetails(undefined, 'user_login')).toEqual([])
  })

  // MODE: Diff view (changes[] array)
  it('renders diff view when changes[] is present', () => {
    const details = {
      targetName: 'Claire',
      changes: [
        { field: 'displayName', old: 'Alice', new: 'Claire' },
        { field: 'email', old: 'a@x.com', new: 'c@x.com' },
      ],
    }
    const result = formatActivityDetails(details, 'user_update')
    // Should have 2 diff entries (targetName excluded)
    expect(result).toHaveLength(2)
    expect(result[0]!.type).toBe('diff')
    expect(result[0]!.oldValue).toBe('Alice')
    expect(result[0]!.value).toBe('Claire')
  })

  // MODE: Normalized diff (old settings_update format)
  it('normalizes old settings_update format into diff view', () => {
    const details = {
      field: 'maxTeamMembers',
      oldValue: '50',
      newValue: '100',
    }
    const result = formatActivityDetails(details, 'settings_update')
    expect(result).toHaveLength(1)
    expect(result[0]!.type).toBe('diff')
    expect(result[0]!.oldValue).toBe('50')
    expect(result[0]!.value).toBe('100')
  })

  // MODE: Field list (updatedFields[])
  it('renders field list when updatedFields[] is present', () => {
    const details = {
      targetName: 'Claire',
      updatedFields: ['displayName', 'email', 'role'],
    }
    const result = formatActivityDetails(details, 'user_update')
    expect(result).toHaveLength(1)
    expect(result[0]!.value).toContain('displayName')
    expect(result[0]!.value).toContain('email')
    expect(result[0]!.value).toContain('role')
  })

  // MODE: Key-Value (generic fallback)
  it('renders key-value for login details', () => {
    const details = { ipAddress: '192.168.1.1', userAgent: 'Chrome' }
    const result = formatActivityDetails(details, 'user_login')
    const keys = result.map(e => e.key)
    expect(keys).toContain('IP Address')
    expect(keys).toContain('User Agent')
    expect(result.every(e => e.type === 'default')).toBe(true)
  })

  it('renders generic key-value for unknown action structures', () => {
    const details = { someKey: 'someValue', anotherKey: 42 }
    const result = formatActivityDetails(details, 'unknown_action')
    expect(result.length).toBe(2)
    expect(result[0]!.type).toBe('default')
  })

  // Exclusion rules
  it('excludes name fields used in description (targetName, teamName, etc.)', () => {
    const details = {
      targetName: 'Claire',
      teamName: 'Support',
      addedAgentName: 'Alice',
      reason: 'manual',
    }
    const result = formatActivityDetails(details, 'member_add')
    const keys = result.map(e => e.key)
    expect(keys).not.toContain('Target Name')
    expect(keys).not.toContain('Team Name')
    expect(keys).not.toContain('Added Agent Name')
  })

  it('excludes raw ID fields (suffix Id)', () => {
    const details = {
      teamName: 'Support',
      addedAgentName: 'Alice',
      addedAgentId: 'agent-123',
      teamId: 5,
    }
    const result = formatActivityDetails(details, 'member_add')
    const keys = result.map(e => e.key)
    expect(keys).not.toContain('Added Agent Id')
    expect(keys).not.toContain('Team Id')
  })

  it('returns empty array when all fields are excluded', () => {
    const details = {
      targetName: 'Claire',
      addedAgentId: 'agent-123',
    }
    const result = formatActivityDetails(details, 'user_create')
    expect(result).toHaveLength(0)
  })

  // humanizeKey
  it('humanizes known field names to Chinese labels in diff view', () => {
    const details = {
      changes: [
        { field: 'displayName', old: 'A', new: 'B' },
      ],
    }
    const result = formatActivityDetails(details, 'user_update')
    expect(result[0]!.key).toBe('顯示名稱')
  })

  // Long value truncation
  it('truncates values longer than 120 characters', () => {
    const longValue = 'x'.repeat(150)
    const details = { description: longValue }
    const result = formatActivityDetails(details, 'team_update')
    expect(result[0]!.value.length).toBeLessThanOrEqual(123) // 120 + "..."
  })
})

// ─── getActivityDescription ───────────────────────────────────────────────────

describe('getActivityDescription', () => {
  // Simple actions (no template placeholders)
  it('returns "登入系統" for user_login', () => {
    const activity = makeActivity({ action: 'user_login' })
    expect(getActivityDescription(activity)).toBe('登入系統')
  })

  it('returns "登出系統" for user_logout', () => {
    const activity = makeActivity({ action: 'user_logout' })
    expect(getActivityDescription(activity)).toBe('登出系統')
  })

  it('returns "關閉對話" for conversation_close', () => {
    const activity = makeActivity({ action: 'conversation_close' })
    expect(getActivityDescription(activity)).toBe('關閉對話')
  })

  it('returns "更新系統設定" for settings_update', () => {
    const activity = makeActivity({ action: 'settings_update' })
    expect(getActivityDescription(activity)).toBe('更新系統設定')
  })

  // Template actions — resolve names from details
  it('resolves targetName for user_update', () => {
    const activity = makeActivity({
      action: 'user_update',
      resourceId: 'agent-123',
      details: { targetName: 'Claire' },
    })
    expect(getActivityDescription(activity)).toBe('更新用戶 Claire')
  })

  it('resolves teamName for team_create', () => {
    const activity = makeActivity({
      action: 'team_create',
      resourceId: '12',
      details: { teamName: 'Support Team' },
    })
    expect(getActivityDescription(activity)).toBe('建立團隊 Support Team')
  })

  it('resolves addedAgentName + teamName for member_add', () => {
    const activity = makeActivity({
      action: 'member_add',
      resourceId: '5',
      details: { addedAgentName: 'Alice', teamName: 'Sales' },
    })
    expect(getActivityDescription(activity)).toBe('新增 Alice 至 Sales')
  })

  it('resolves removedAgentName + teamName for member_remove', () => {
    const activity = makeActivity({
      action: 'member_remove',
      resourceId: '5',
      details: { removedAgentName: 'Bob', teamName: 'Sales' },
    })
    expect(getActivityDescription(activity)).toBe('移除 Bob 從 Sales')
  })

  it('resolves teamName for conversation_assign', () => {
    const activity = makeActivity({
      action: 'conversation_assign',
      resourceId: 'conv-uuid-123',
      details: { teamName: 'Support' },
    })
    expect(getActivityDescription(activity)).toBe('指派對話至 Support')
  })

  it('resolves fromTeamName/toTeamName for conversation_transfer', () => {
    const activity = makeActivity({
      action: 'conversation_transfer',
      resourceId: 'conv-uuid-456',
      details: { fromTeamName: 'Team A', toTeamName: 'Team B' },
    })
    expect(getActivityDescription(activity)).toContain('Team A')
    expect(getActivityDescription(activity)).toContain('Team B')
  })

  it('resolves tagName for tag_assign', () => {
    const activity = makeActivity({
      action: 'tag_assign',
      resourceId: '29',
      details: { tagName: 'VIP' },
    })
    expect(getActivityDescription(activity)).toBe('指派標籤 VIP')
  })

  it('resolves invitedEmail + teamName for team_invite', () => {
    const activity = makeActivity({
      action: 'team_invite',
      resourceId: '5',
      details: { invitedEmail: 'new@co.com', teamName: 'Dev' },
    })
    expect(getActivityDescription(activity)).toBe('邀請 new@co.com 加入 Dev')
  })

  // Fallback behavior — name not in details
  it('falls back to truncated resourceId for user_update without targetName', () => {
    const activity = makeActivity({
      action: 'user_update',
      resourceId: 'agent-1772442197684-4qstqowd2',
      details: { updatedFields: ['displayName'] },
    })
    const desc = getActivityDescription(activity)
    expect(desc).toContain('更新用戶')
    expect(desc).toContain('#agent-17')
    expect(desc.length).toBeLessThan(30)
  })

  it('omits resourceId for conversation_assign without teamName (action-aware fallback)', () => {
    const activity = makeActivity({
      action: 'conversation_assign',
      resourceId: '7b038396-4b50-45bd-9dc8-9e5fd352d987',
      details: { teamId: 5 },
    })
    const desc = getActivityDescription(activity)
    expect(desc).toBe('指派對話')
    expect(desc).not.toContain('7b038396')
  })

  it('omits resourceId for tag_assign without tagName (action-aware fallback)', () => {
    const activity = makeActivity({
      action: 'tag_assign',
      resourceId: '23',
      details: { tagIds: [1, 2] },
    })
    const desc = getActivityDescription(activity)
    expect(desc).toBe('指派標籤')
    expect(desc).not.toContain('23')
  })

  it('shows just action label when no resourceId and no names', () => {
    const activity = makeActivity({
      action: 'user_update',
      resourceId: undefined,
      details: {},
    })
    expect(getActivityDescription(activity)).toBe('更新用戶')
  })

  // Unknown action fallback
  it('returns raw action string for unknown actions', () => {
    const activity = makeActivity({ action: 'some_future_action' })
    expect(getActivityDescription(activity)).toBe('some_future_action')
  })
})

// ─── getRoleLabel ─────────────────────────────────────────────────────────────

describe('getRoleLabel', () => {
  it("maps 'admin' to '\u7ba1\u7406\u54e1'", () => {
    expect(getRoleLabel('admin')).toBe('\u7ba1\u7406\u54e1')
  })

  it('returns the raw role string for unknown roles', () => {
    expect(getRoleLabel('unknown_role')).toBe('unknown_role')
  })
})

describe('broadcast activity descriptions', () => {
  const act = (action: string, details: Record<string, unknown>) =>
    getActivityDescription({ action, details, resourceId: 'b-1' } as unknown as Parameters<typeof getActivityDescription>[0])

  it('names the broadcast and its outcome', () => {
    expect(act('broadcast_create', { title: '週年慶' })).toBe('建立群發「週年慶」')
    expect(act('broadcast_send', { title: '週年慶', sentCount: 12 })).toBe('發送群發「週年慶」，成功 12 位')
    expect(act('broadcast_send', { title: '週年慶', errorCode: 'QUOTA_INSUFFICIENT' })).toBe('發送群發「週年慶」失敗：LINE 額度不足')
  })
})

// ─── admin operations ─────────────────────────────────────────────────────────

describe('admin operations', () => {
  it.each([
    ['user_update', { event: 'password_reset', targetName: 'Amy' }, '重設 Amy 的密碼'],
    ['integration_create', { platform: 'line' }, '新增渠道 line'],
    ['integration_update', { channelName: 'Main OA', platform: 'line' }, '更新渠道 Main OA'],
    ['integration_delete', { platform: 'facebook' }, '停用渠道 facebook'],
    ['auto_reply_rule_create', { ruleName: 'Hours' }, '建立自動回覆規則 Hours'],
    ['auto_reply_rule_update', { ruleName: 'Hours' }, '更新自動回覆規則 Hours'],
    ['auto_reply_rule_delete', { ruleName: 'Hours' }, '刪除自動回覆規則 Hours'],
    ['auto_reply_schedule_update', { teamId: 1 }, '更新營業時間'],
    ['file_delete', { filename: 'quote.pdf' }, '刪除檔案 quote.pdf'],
    ['user_login_failed', { targetName: 'Amy' }, '登入失敗 Amy'],
    ['system_backup_download', { key: 'daily/db.sql.gz' }, '下載備份 daily/db.sql.gz'],
  ])('%s reads as a sentence', (action, details, expected) => {
    expect(getActivityDescription(makeActivity({ action, details }))).toBe(expected)
    expect(getActionLabel(action)).not.toBe(action)
  })

  it('names changed settings, business days and tags', () => {
    const details = { changes: [
      { field: 'general.systemName', old: 'A', new: 'B' },
      { field: 'day1', old: '09:00-18:00', new: '10:00-18:00' },
      { field: 'tags', old: 'VIP', new: '' },
    ] }
    expect(formatActivityDetails(details, 'settings_update').map(e => e.key)).toEqual(['系統名稱', '週一', '標籤'])
  })
})

// ─── restore ──────────────────────────────────────────────────────────────────

describe('restore metadata', () => {
  const metadata = {
    reversible: true, restoreHandler: 'team.create', previousState: { id: 1 }, newState: { id: 1 },
    restorePolicy: { expiresAt: 'x', requiresAdmin: false }, restoredByActivityId: null,
  }

  it('is not shown as details', () => {
    expect(formatActivityDetails({ teamName: 'A', ...metadata }, 'team_create')).toEqual([])
  })

  it('shows why an operation cannot be restored, also next to its changes', () => {
    const entry = { key: '無法還原', value: '系統不保存舊密碼', type: 'default' }
    const irreversible = { reversible: false, irreversibleReason: '系統不保存舊密碼' }
    expect(formatActivityDetails(irreversible, 'user_update')).toEqual([entry])
    expect(formatActivityDetails({ changes: [{ field: 'credentials', new: '已更新' }], ...irreversible }, 'integration_update')).toHaveLength(2)
  })

  it.each([
    'tag_restore', 'customer_restore', 'conversation_restore', 'team_restore', 'team_member_restore', 'user_restore',
    'settings_restore', 'integration_restore', 'auto_reply_restore', 'message_restore', 'message_update'
  ])('%s has a readable name and sentence', (action) => {
    expect(getActionLabel(action)).toMatch(/[\u4e00-\u9fff]/)
    expect(getActivityDescription(makeActivity({ action, resourceId: '1' }))).toMatch(/[\u4e00-\u9fff]/)
  })
})
