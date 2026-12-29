import type { ActivityLog } from '@/api/activities'
import type { ActivityDateGroup, ActionIconStyle, DetailEntry } from './types'
import {
  LoginIcon,
  LogoutIcon,
  ChatIcon,
  UsersIcon,
  ForwardIcon,
  XIcon,
  RefreshIcon,
  CogIcon,
  UserPlusIcon,
  UserIcon,
  FileIcon,
  TagIcon,
  TrashIcon,
  ClockIcon,
  SendIcon,
} from '@/components/icons'

// ─── groupActivitiesByDate ────────────────────────────────────────────────────

function getDateKey(isoString: string): string {
  // Use local date components to avoid timezone-crossing bugs
  const d = new Date(isoString)
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

function getTodayKey(): string {
  const d = new Date()
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

function getYesterdayKey(): string {
  const d = new Date()
  d.setDate(d.getDate() - 1)
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

function dateKeyToLabel(key: string): string {
  const todayKey = getTodayKey()
  const yesterdayKey = getYesterdayKey()
  if (key === todayKey) { return '\u4eca\u5929' }
  if (key === yesterdayKey) { return '\u6628\u5929' }
  const parts = key.split('-').map(Number)
  const date = new Date(parts[0] ?? 0, (parts[1] ?? 1) - 1, parts[2] ?? 1)
  return date.toLocaleDateString('zh-TW', { year: 'numeric', month: 'long', day: 'numeric' })
}

export function groupActivitiesByDate(activities: ActivityLog[]): ActivityDateGroup[] {
  if (activities.length === 0) { return [] }

  const groups: Map<string, ActivityLog[]> = new Map()
  const keyOrder: string[] = []

  for (const activity of activities) {
    const key = getDateKey(activity.createdAt)
    if (!groups.has(key)) {
      groups.set(key, [])
      keyOrder.push(key)
    }
    const bucket = groups.get(key)
    if (bucket) {
      bucket.push(activity)
    }
  }

  return keyOrder.map(key => ({
    label: dateKeyToLabel(key),
    date: key,
    activities: groups.get(key) ?? [],
  }))
}

// ─── getActionIconStyle ───────────────────────────────────────────────────────

const ACTION_ICON_MAP: Record<string, ActionIconStyle> = {
  'user_login': {
    bgClass: 'bg-[var(--ui-accent-soft)]',
    colorClass: 'text-[var(--ui-accent-ink)]',
    icon: LoginIcon,
  },
  'user_login_failed': { bgClass: 'bg-[var(--ui-red-soft)]', colorClass: 'text-[var(--ui-red-ink)]', icon: LoginIcon },
  'user_logout': {
    bgClass: 'bg-[var(--ui-accent-soft)]',
    colorClass: 'text-[var(--ui-accent-ink)]',
    icon: LogoutIcon,
  },
  'message_send': {
    bgClass: 'bg-[var(--ui-green-soft)]',
    colorClass: 'text-[var(--ui-green-ink)]',
    icon: ChatIcon,
  },
  'message_recall': {
    bgClass: 'bg-[var(--ui-green-soft)]',
    colorClass: 'text-[var(--ui-green-ink)]',
    icon: ChatIcon,
  },
  'conversation_assign': {
    bgClass: 'bg-[var(--ui-orange-soft)]',
    colorClass: 'text-[var(--ui-orange-ink)]',
    icon: UsersIcon,
  },
  'conversation_transfer': {
    bgClass: 'bg-[var(--ui-orange-soft)]',
    colorClass: 'text-[var(--ui-orange-ink)]',
    icon: ForwardIcon,
  },
  'conversation_close': {
    bgClass: 'bg-[var(--ui-red-soft)]',
    colorClass: 'text-[var(--ui-red-ink)]',
    icon: XIcon,
  },
  'conversation_auto_close': {
    bgClass: 'bg-[var(--ui-red-soft)]',
    colorClass: 'text-[var(--ui-red-ink)]',
    icon: XIcon,
  },
  'conversation_reopen': {
    bgClass: 'bg-[var(--ui-red-soft)]',
    colorClass: 'text-[var(--ui-red-ink)]',
    icon: RefreshIcon,
  },
  'settings_update': {
    bgClass: 'bg-[var(--ui-indigo-soft)]',
    colorClass: 'text-[var(--ui-indigo)]',
    icon: CogIcon,
  },
  'integration_create': { bgClass: 'bg-[var(--ui-indigo-soft)]', colorClass: 'text-[var(--ui-indigo)]', icon: CogIcon },
  'integration_update': { bgClass: 'bg-[var(--ui-indigo-soft)]', colorClass: 'text-[var(--ui-indigo)]', icon: CogIcon },
  'integration_delete': { bgClass: 'bg-[var(--ui-red-soft)]', colorClass: 'text-[var(--ui-red-ink)]', icon: TrashIcon },
  'auto_reply_rule_create': { bgClass: 'bg-[var(--ui-green-soft)]', colorClass: 'text-[var(--ui-green-ink)]', icon: ChatIcon },
  'auto_reply_rule_update': { bgClass: 'bg-[var(--ui-green-soft)]', colorClass: 'text-[var(--ui-green-ink)]', icon: ChatIcon },
  'auto_reply_rule_delete': { bgClass: 'bg-[var(--ui-red-soft)]', colorClass: 'text-[var(--ui-red-ink)]', icon: TrashIcon },
  'auto_reply_schedule_update': { bgClass: 'bg-[var(--ui-green-soft)]', colorClass: 'text-[var(--ui-green-ink)]', icon: ClockIcon },
  'team_invite': {
    bgClass: 'bg-[var(--ui-teal-soft)]',
    colorClass: 'text-[var(--ui-teal)]',
    icon: UserPlusIcon,
  },
  'team_create': {
    bgClass: 'bg-[var(--ui-teal-soft)]',
    colorClass: 'text-[var(--ui-teal)]',
    icon: UserPlusIcon,
  },
  'team_update': {
    bgClass: 'bg-[var(--ui-teal-soft)]',
    colorClass: 'text-[var(--ui-teal)]',
    icon: UserPlusIcon,
  },
  'team_delete': {
    bgClass: 'bg-[var(--ui-teal-soft)]',
    colorClass: 'text-[var(--ui-teal)]',
    icon: UserPlusIcon,
  },
  'user_create': {
    bgClass: 'bg-[var(--ui-red-soft)]',
    colorClass: 'text-[var(--ui-red-ink)]',
    icon: UserIcon,
  },
  'user_update': {
    bgClass: 'bg-[var(--ui-red-soft)]',
    colorClass: 'text-[var(--ui-red-ink)]',
    icon: UserIcon,
  },
  'user_delete': {
    bgClass: 'bg-[var(--ui-red-soft)]',
    colorClass: 'text-[var(--ui-red-ink)]',
    icon: UserIcon,
  },
  'broadcast_create': {
    bgClass: 'bg-[var(--ui-green-soft)]',
    colorClass: 'text-[var(--ui-green-ink)]',
    icon: SendIcon,
  },
  'broadcast_send': {
    bgClass: 'bg-[var(--ui-green-soft)]',
    colorClass: 'text-[var(--ui-green-ink)]',
    icon: SendIcon,
  },
  'conversation_unassign': {
    bgClass: 'bg-[var(--ui-orange-soft)]',
    colorClass: 'text-[var(--ui-orange-ink)]',
    icon: UsersIcon,
  },
  'conversation_bulk_assign': {
    bgClass: 'bg-[var(--ui-orange-soft)]',
    colorClass: 'text-[var(--ui-orange-ink)]',
    icon: UsersIcon,
  },
  'message_forward': {
    bgClass: 'bg-[var(--ui-green-soft)]',
    colorClass: 'text-[var(--ui-green-ink)]',
    icon: ForwardIcon,
  },
  'tag_create': { bgClass: 'bg-[var(--ui-indigo-soft)]', colorClass: 'text-[var(--ui-indigo-ink)]', icon: TagIcon },
  'tag_update': { bgClass: 'bg-[var(--ui-indigo-soft)]', colorClass: 'text-[var(--ui-indigo-ink)]', icon: TagIcon },
  'tag_assign': { bgClass: 'bg-[var(--ui-indigo-soft)]', colorClass: 'text-[var(--ui-indigo-ink)]', icon: TagIcon },
  'tag_unassign': { bgClass: 'bg-[var(--ui-indigo-soft)]', colorClass: 'text-[var(--ui-indigo-ink)]', icon: TagIcon },
  'tag_delete': { bgClass: 'bg-[var(--ui-red-soft)]', colorClass: 'text-[var(--ui-red-ink)]', icon: TrashIcon },
  'member_add': { bgClass: 'bg-[var(--ui-teal-soft)]', colorClass: 'text-[var(--ui-teal)]', icon: UserPlusIcon },
  'member_remove': { bgClass: 'bg-[var(--ui-teal-soft)]', colorClass: 'text-[var(--ui-teal)]', icon: UserPlusIcon },
  'team_member_update': { bgClass: 'bg-[var(--ui-teal-soft)]', colorClass: 'text-[var(--ui-teal)]', icon: UserPlusIcon },
  'team_member_remove': { bgClass: 'bg-[var(--ui-teal-soft)]', colorClass: 'text-[var(--ui-teal)]', icon: UserPlusIcon },
  'customer_create': { bgClass: 'bg-[var(--ui-accent-soft)]', colorClass: 'text-[var(--ui-accent-ink)]', icon: UserIcon },
  'customer_update': { bgClass: 'bg-[var(--ui-accent-soft)]', colorClass: 'text-[var(--ui-accent-ink)]', icon: UserIcon },
  'customer_followed': { bgClass: 'bg-[var(--ui-accent-soft)]', colorClass: 'text-[var(--ui-accent-ink)]', icon: UserIcon },
  'customer_unfollowed': { bgClass: 'bg-[var(--ui-accent-soft)]', colorClass: 'text-[var(--ui-accent-ink)]', icon: UserIcon },
  'delayed_message_schedule': { bgClass: 'bg-[var(--ui-green-soft)]', colorClass: 'text-[var(--ui-green-ink)]', icon: ClockIcon },
  'delayed_message_cancel': { bgClass: 'bg-[var(--ui-green-soft)]', colorClass: 'text-[var(--ui-green-ink)]', icon: ClockIcon },
}

const DEFAULT_ICON_STYLE: ActionIconStyle = {
  bgClass: 'bg-[var(--ui-fill)]',
  colorClass: 'text-[var(--ui-faint)]',
  icon: FileIcon,
}

export function getActionIconStyle(action: string): ActionIconStyle {
  const mapped = ACTION_ICON_MAP[action]
  if (mapped) {
    return mapped
  }
  // Match team_* prefix not already in the map
  if (action.startsWith('team_')) {
    return {
      bgClass: 'bg-[var(--ui-teal-soft)]',
      colorClass: 'text-[var(--ui-teal)]',
      icon: UserPlusIcon,
    }
  }
  return DEFAULT_ICON_STYLE
}

// ─── humanizeKey ─────────────────────────────────────────────────────────────

const FIELD_LABELS: Record<string, string> = {
  displayName: '顯示名稱',
  email: '電子郵件',
  role: '角色',
  isActive: '啟用狀態',
  teamName: '團隊名稱',
  invitedEmail: '邀請信箱',
  invitedRole: '邀請角色',
  addedAgentName: '新增成員',
  removedAgentName: '移除成員',
  tagName: '標籤名稱',
  customerName: '客戶名稱',
  assigneeName: '指派對象',
  fromTeamName: '原團隊',
  toTeamName: '新團隊',
  previousTeamName: '原團隊',
  primaryTeamId: '主要團隊',
  oldRole: '原角色',
  newRole: '新角色',
  ipAddress: 'IP Address',
  userAgent: 'User Agent',
  userId: 'User ID',
  field: 'Field',
  oldValue: 'Old Value',
  newValue: 'New Value',
  teamId: 'Team ID',
  conversationId: 'Conversation ID',
  agentId: 'Agent ID',
  reason: '原因',
  description: '描述',
  status: '狀態',
  password: '密碼',
  totalRecipients: '收件人數',
  sentCount: '已發送',
  failedCount: '發送失敗',
  failureCount: '失敗次數',
  source: '來源',
  lastAttemptAt: '最後一次嘗試',
  skippedCount: '略過',
  imageCount: '圖片數',
  errorCode: '錯誤代碼',
  name: '名稱',
  tags: '標籤',
  platform: '平台',
  credentials: '憑證',
  channelId: 'Channel ID',
  pageId: 'Page ID',
  passwordPolicy: '密碼政策',
  settingsCount: '設定數量',
  triggerType: '觸發類型',
  priority: '優先順序',
  allowPushFallback: '允許改用推播',
  conditions: '條件',
  actions: '回覆內容',
  force: '強制覆蓋',
  teams: '所屬團隊',
  tagIds: '標籤',
  days: '營業時間',
  content: '訊息內容',
  config: '渠道設定',
  configMetadata: '渠道資訊',
  color: '顏色',
  deletedAt: '刪除時間',
  // Database columns, as restore conflicts report them
  'display_name': '顯示名稱',
  'custom_name': '客戶暱稱',
  'assigned_team_id': '指派團隊',
  'team_id': '團隊',
  'is_active': '啟用狀態',
  'qr_code': 'QR Code',
  'closed_at': '結案時間',
  'deleted_at': '刪除時間',
  'created_by': '建立者',
  'created_at': '建立時間',
  day0: '週日',
  day1: '週一',
  day2: '週二',
  day3: '週三',
  day4: '週四',
  day5: '週五',
  day6: '週六',
  // System settings, in the unit they are stored in. Retired keys stay: old activity rows still name them
  'general.systemName': '系統名稱',
  'general.contactEmail': '聯絡信箱',
  'general.timezone': '時區',
  'general.language': '語言',
  'integrations.line.status': 'LINE 狀態',
  'integrations.facebook.status': 'Facebook 狀態',
  'advanced.messageQueueSize': '訊息佇列大小',
  'advanced.messageTimeout': '訊息逾時（毫秒）',
  'advanced.cacheExpiry': '快取過期時間（秒）',
  'advanced.sessionExpiry': '會話過期時間（秒）',
  'advanced.enableRateLimit': '啟用速率限制',
  'advanced.enableLogging': '啟用系統日誌',
  'advanced.enableMetrics': '啟用效能監控',
  'advanced.recallWindowSeconds': '訊息可撤回時間（秒）',
}

/** Label of a recorded field; restore states prefix member fields with the member id ("<id>:role"). */
export function fieldLabel(field: string): string {
  return humanizeKey(field.slice(field.lastIndexOf(':') + 1))
}

function humanizeKey(key: string): string {
  if (FIELD_LABELS[key]) { return FIELD_LABELS[key] }
  return key
    .replace(/([A-Z])/g, ' $1')
    .replace(/^./, s => s.toUpperCase())
    .trim()
}

// ─── formatActivityDetails ────────────────────────────────────────────────────

// Fields shown in the description line — exclude from detail panel
const DESCRIPTION_FIELDS = new Set([
  'targetName', 'teamName', 'addedAgentName', 'removedAgentName',
  'tagName', 'assigneeName', 'fromTeamName', 'toTeamName',
  'previousTeamName', 'customerName', 'updatedAgentName', 'invitedEmail',
  'title', 'channelName', 'ruleName', 'filename',
])

/** Restore bookkeeping: the restore button and the reason line already say what matters. */
const RESTORE_FIELDS = new Set([
  'reversible', 'irreversibleReason', 'restoreHandler', 'previousState', 'newState', 'restorePolicy', 'restoredByActivityId',
])

function isIdField(key: string): boolean {
  return key.endsWith('Id') || key.endsWith('Ids')
}

function truncateValue(value: string, maxLen = 120): string {
  if (value.length <= maxLen) {return value}
  return `${value.slice(0, maxLen)  }...`
}

interface ChangeEntry {
  field: string
  old?: string
  new?: string
}

export function formatActivityDetails(
  details: Record<string, unknown> | null | undefined,
  _action: string,
): DetailEntry[] {
  if (details === null || details === undefined) { return [] }

  const shown = Object.fromEntries(Object.entries(details).filter(([key]) => !RESTORE_FIELDS.has(key)))
  const reason = details['irreversibleReason']
  return [
    ...formatRecordedDetails(shown),
    ...(typeof reason === 'string' ? [{ key: '無法還原', value: reason, type: 'default' as const }] : []),
  ]
}

function formatRecordedDetails(details: Record<string, unknown>): DetailEntry[] {

  // MODE 1: Diff view — changes[] array
  if (Array.isArray(details['changes']) && details['changes'].length > 0) {
    return (details['changes'] as ChangeEntry[]).map(change => ({
      key: humanizeKey(change.field),
      value: truncateValue(String(change.new ?? '')),
      oldValue: change.old !== undefined ? truncateValue(String(change.old)) : undefined,
      type: 'diff' as const,
    }))
  }

  // MODE 2: Normalized diff — old settings_update format { field, oldValue, newValue }
  if (
    details['field'] !== undefined &&
    (details['oldValue'] !== undefined || details['newValue'] !== undefined)
  ) {
    const entries: DetailEntry[] = [{
      key: humanizeKey(String(details['field'])),
      value: truncateValue(String(details['newValue'] ?? '')),
      oldValue: details['oldValue'] !== undefined ? truncateValue(String(details['oldValue'])) : undefined,
      type: 'diff' as const,
    }]
    // Include remaining keys not part of the field/oldValue/newValue triple
    for (const [k, v] of Object.entries(details)) {
      if (['field', 'oldValue', 'newValue'].includes(k)) {continue}
      if (DESCRIPTION_FIELDS.has(k) || isIdField(k)) {continue}
      entries.push({ key: humanizeKey(k), value: truncateValue(String(v)), type: 'default' })
    }
    return entries
  }

  // MODE 3: Field list — updatedFields[] array
  if (Array.isArray(details['updatedFields']) && details['updatedFields'].length > 0) {
    return [{
      key: '變更欄位',
      value: (details['updatedFields'] as string[]).join(', '),
      type: 'default' as const,
    }]
  }

  // MODE 4: Key-Value fallback — filter out description fields and IDs
  const entries: DetailEntry[] = []
  for (const [k, v] of Object.entries(details)) {
    if (DESCRIPTION_FIELDS.has(k)) {continue}
    if (isIdField(k)) {continue}
    if (v === null || v === undefined) {continue}
    // Skip changes array (already handled) and updatedFields
    if (k === 'changes' || k === 'updatedFields') {continue}

    const stringValue = k === 'lastAttemptAt'
      ? new Date(String(v)).toLocaleString('zh-TW', { hour12: false })
      : typeof v === 'object' ? JSON.stringify(v) : String(v)
    entries.push({
      key: humanizeKey(k),
      value: truncateValue(stringValue),
      type: 'default' as const,
    })
  }
  return entries
}

// ─── getActivityDescription ───────────────────────────────────────────────────

// Actions where resourceId should NOT be shown as fallback
// (because it doesn't match what the template placeholder represents)
const OMIT_RESOURCE_ID_ACTIONS = new Set([
  'conversation_assign', 'conversation_transfer', 'conversation_close',
  'conversation_auto_close', 'conversation_reopen', 'conversation_unassign', 'conversation_bulk_assign',
  'tag_assign', 'tag_unassign',
])

type DescriptionResolver = (_details: Record<string, unknown>, _resourceId?: string) => string

function d(label: string): string { return label }

function name(details: Record<string, unknown>, key: string): string | undefined {
  const v = details[key]
  return typeof v === 'string' && v.length > 0 ? v : undefined
}

/** "label name", or the label alone when the name was not recorded. */
function withName(label: string, value: string | undefined): string {
  return value ? `${label} ${value}` : label
}

function truncateId(resourceId: string): string {
  if (resourceId.length <= 8) {return resourceId}
  return resourceId.slice(0, 8)
}

/* eslint-disable camelcase -- keys match backend snake_case event types */
const ACTION_TEMPLATES: Record<string, DescriptionResolver> = {
  // User
  user_login: () => d('登入系統'),
  user_login_failed: (det) => withName('登入失敗', name(det, 'targetName')),
  user_logout: () => d('登出系統'),
  user_create: (det, rid) => `建立用戶${name(det, 'targetName') ? ` ${  name(det, 'targetName')}` : (rid ? ` #${  truncateId(rid)}` : '')}`,
  user_update: (det, rid) => det['event'] === 'password_reset'
    ? `重設 ${name(det, 'targetName') ?? '成員'} 的密碼`
    : `更新用戶${name(det, 'targetName') ? ` ${  name(det, 'targetName')}` : (rid ? ` #${  truncateId(rid)}` : '')}`,
  user_delete: (det, rid) => `刪除用戶${name(det, 'targetName') ? ` ${  name(det, 'targetName')}` : (rid ? ` #${  truncateId(rid)}` : '')}`,
  user_bulk_delete: (det) => `批量刪除 ${det['deletedCount'] ?? det['count'] ?? ''} 位用戶`,
  user_bulk_update: (det) => `批量更新 ${det['updatedCount'] ?? det['count'] ?? ''} 位用戶`,

  // Team
  team_create: (det, rid) => `建立團隊${name(det, 'teamName') ? ` ${  name(det, 'teamName')}` : (rid ? ` #${  truncateId(rid)}` : '')}`,
  team_update: (det, rid) => `更新團隊${name(det, 'teamName') ? ` ${  name(det, 'teamName')}` : (rid ? ` #${  truncateId(rid)}` : '')}`,
  team_delete: (det, rid) => `刪除團隊${name(det, 'teamName') ? ` ${  name(det, 'teamName')}` : (rid ? ` #${  truncateId(rid)}` : '')}`,
  team_invite: (det) => {
    const email = name(det, 'invitedEmail')
    const team = name(det, 'teamName')
    if (email && team) {return `邀請 ${email} 加入 ${team}`}
    if (email) {return `邀請 ${email} 加入團隊`}
    return '邀請加入團隊'
  },
  team_member_update: (det) => {
    const agent = name(det, 'updatedAgentName')
    const team = name(det, 'teamName')
    if (agent && team) {return `更新 ${agent} 在 ${team} 的角色`}
    if (agent) {return `更新 ${agent} 的角色`}
    return '更新成員角色'
  },
  team_member_remove: (det) => {
    const team = name(det, 'teamName')
    return team ? `移除成員從 ${team}` : '移除成員'
  },
  member_add: (det) => {
    const agent = name(det, 'addedAgentName')
    const team = name(det, 'teamName')
    if (agent && team) {return `新增 ${agent} 至 ${team}`}
    if (agent) {return `新增 ${agent}`}
    if (team) {return `新增成員至 ${team}`}
    return '新增成員'
  },
  member_remove: (det) => {
    const agent = name(det, 'removedAgentName')
    const team = name(det, 'teamName')
    if (agent && team) {return `移除 ${agent} 從 ${team}`}
    if (agent) {return `移除 ${agent}`}
    if (team) {return `移除成員從 ${team}`}
    return '移除成員'
  },

  // Conversation (team-based)
  conversation_assign: (det) => {
    const team = name(det, 'teamName')
    return team ? `指派對話至 ${team}` : '指派對話'
  },
  conversation_transfer: (det) => {
    const from = name(det, 'fromTeamName')
    const to = name(det, 'toTeamName')
    if (from && to) {return `轉移對話 ${from} \u2192 ${to}`}
    return '轉移對話'
  },
  conversation_close: () => d('關閉對話'),
  conversation_auto_close: () => d('系統自動結案閒置對話'),
  conversation_reopen: () => d('重新開啟對話'),
  conversation_unassign: () => d('取消指派對話'),
  conversation_bulk_assign: (det) => `批量指派 ${det['count'] ?? ''} 個對話`,

  // Message
  message_send: () => d('發送訊息'),
  message_recall: () => d('撤回訊息'),
  message_update: () => d('編輯訊息'),
  message_forward: () => d('轉發訊息'),

  // Customer
  customer_create: (det) => {
    const n = name(det, 'customerName')
    return n ? `建立客戶 ${n}` : '建立客戶'
  },
  customer_update: (det) => {
    const n = name(det, 'customerName')
    return n ? `更新客戶 ${n}` : '更新客戶'
  },
  customer_delete: (det) => {
    const n = name(det, 'customerName')
    return n ? `刪除客戶 ${n}` : '刪除客戶'
  },
  customer_followed: (det) => {
    const n = name(det, 'customerName')
    return n ? `客戶追蹤 ${n}` : '客戶追蹤'
  },
  customer_unfollowed: (det) => {
    const n = name(det, 'customerName')
    return n ? `客戶取消追蹤 ${n}` : '客戶取消追蹤'
  },

  // Tag
  tag_create: (det, rid) => {
    const n = name(det, 'tagName')
    return n ? `建立標籤 ${n}` : (rid ? `建立標籤 #${truncateId(rid)}` : '建立標籤')
  },
  tag_update: (det, rid) => {
    const n = name(det, 'tagName')
    return n ? `更新標籤 ${n}` : (rid ? `更新標籤 #${truncateId(rid)}` : '更新標籤')
  },
  tag_delete: (det, rid) => {
    const n = name(det, 'tagName')
    return n ? `刪除標籤 ${n}` : (rid ? `刪除標籤 #${truncateId(rid)}` : '刪除標籤')
  },
  tag_assign: (det) => {
    const n = name(det, 'tagName')
    return n ? `指派標籤 ${n}` : '指派標籤'
  },
  tag_unassign: (det) => {
    const n = name(det, 'tagName')
    return n ? `移除標籤 ${n}` : '移除標籤'
  },
  tag_bulk_update: () => d('批量更新標籤'),

  // Restore
  tag_restore: () => d('還原標籤'),
  customer_restore: () => d('還原客戶資料'),
  conversation_restore: () => d('還原對話'),
  team_restore: () => d('還原團隊'),
  team_member_restore: () => d('還原團隊成員'),
  user_restore: () => d('還原成員'),
  settings_restore: () => d('還原系統設定'),
  integration_restore: () => d('還原渠道'),
  auto_reply_restore: () => d('還原自動回覆'),
  message_restore: () => d('還原訊息'),

  // Other
  qr_code_generate: () => d('產生 QR Code'),
  delayed_message_schedule: () => d('排程延遲訊息'),
  delayed_message_cancel: () => d('取消延遲訊息'),
  broadcast_create: (det) => {
    const t = name(det, 'title')
    return t ? `建立群發「${t}」` : '建立群發'
  },
  broadcast_send: (det) => {
    const t = name(det, 'title')
    const base = t ? `發送群發「${t}」` : '發送群發'
    if (det['errorCode'] === 'QUOTA_INSUFFICIENT') {return `${base}失敗：LINE 額度不足`}
    return typeof det['sentCount'] === 'number' ? `${base}，成功 ${det['sentCount']} 位` : base
  },
  file_upload: () => d('上傳檔案'),
  file_delete: (det) => withName('刪除檔案', name(det, 'filename')),
  integration_create: (det) => withName('新增渠道', name(det, 'channelName') ?? name(det, 'platform')),
  integration_update: (det) => withName('更新渠道', name(det, 'channelName') ?? name(det, 'platform')),
  integration_delete: (det) => withName('停用渠道', name(det, 'channelName') ?? name(det, 'platform')),
  auto_reply_rule_create: (det) => withName('建立自動回覆規則', name(det, 'ruleName')),
  auto_reply_rule_update: (det) => withName('更新自動回覆規則', name(det, 'ruleName')),
  auto_reply_rule_delete: (det) => withName('刪除自動回覆規則', name(det, 'ruleName')),
  auto_reply_schedule_update: () => d('更新營業時間'),
  settings_update: () => d('更新系統設定'),
  system_health_check: () => d('系統健康檢查'),
  system_backup: () => d('系統備份'),
  system_backup_download: (det) => withName('下載備份', name(det, 'key')),
  system_restore: () => d('系統還原'),
  inbound_messages_replay: (det) => `補回 ${String(det['count'] ?? '')} 則處理失敗的客戶訊息`,
}

const ACTION_LABEL_MAP: Record<string, string> = {
  conversation_assign: '對話指派',
  conversation_transfer: '對話轉移',
  conversation_close: '對話關閉',
  conversation_auto_close: '系統自動結案',
  conversation_reopen: '重新開啟對話',
  conversation_unassign: '取消對話指派',
  conversation_bulk_assign: '批量對話指派',
  message_send: '訊息發送',
  message_recall: '撤回訊息',
  message_update: '編輯訊息',
  message_forward: '轉發訊息',
  user_login: '用戶登入',
  user_login_failed: '登入失敗',
  user_logout: '用戶登出',
  user_create: '建立用戶',
  user_update: '更新用戶',
  user_delete: '刪除用戶',
  team_create: '建立團隊',
  team_update: '更新團隊',
  team_delete: '刪除團隊',
  member_add: '新增成員',
  member_remove: '移除成員',
  team_invite: '團隊邀請',
  team_member_update: '成員更新',
  team_member_remove: '成員移除',
  tag_create: '建立標籤',
  tag_update: '更新標籤',
  tag_delete: '刪除標籤',
  tag_assign: '指派標籤',
  tag_unassign: '移除標籤',
  customer_create: '建立客戶',
  customer_update: '更新客戶',
  customer_followed: '客戶追蹤',
  customer_unfollowed: '客戶取消追蹤',
  broadcast_create: '建立群發',
  broadcast_send: '發送群發',
  settings_update: '設定更新',
  integration_create: '新增渠道',
  integration_update: '更新渠道',
  integration_delete: '停用渠道',
  auto_reply_rule_create: '建立自動回覆規則',
  auto_reply_rule_update: '更新自動回覆規則',
  auto_reply_rule_delete: '刪除自動回覆規則',
  auto_reply_schedule_update: '更新營業時間',
  file_delete: '刪除檔案',
  system_backup: '系統備份',
  system_backup_download: '下載備份',
  inbound_messages_replay: '補回客戶訊息',
  tag_restore: '還原標籤',
  customer_restore: '還原客戶資料',
  conversation_restore: '還原對話',
  team_restore: '還原團隊',
  team_member_restore: '還原團隊成員',
  user_restore: '還原成員',
  settings_restore: '還原系統設定',
  integration_restore: '還原渠道',
  auto_reply_restore: '還原自動回覆',
  message_restore: '還原訊息',
  delayed_message_schedule: '排程延遲訊息',
  delayed_message_cancel: '取消延遲訊息',
}
/* eslint-enable camelcase */

/** True when the action has a Chinese label (anything else would fall back to the raw action code) */
export function hasActivityLabel(action: string): boolean {
  return action in ACTION_TEMPLATES
}

export function getActivityDescription(activity: ActivityLog): string {
  const details = (activity.details ?? {}) as Record<string, unknown>
  const resolver = ACTION_TEMPLATES[activity.action]

  if (resolver) {
    return resolver(details, activity.resourceId)
  }

  // Unknown action — show raw action string
  // Append resourceId only if action doesn't have omit rule
  if (activity.resourceId && !OMIT_RESOURCE_ID_ACTIONS.has(activity.action)) {
    return `${activity.action} #${truncateId(activity.resourceId)}`
  }
  return activity.action
}

// ─── getRoleLabel ─────────────────────────────────────────────────────────────

// Only two system roles exist (管理員 / 客服); a legacy 'team' value reads as 客服
const ROLE_LABEL_MAP: Record<string, string> = {
  admin: '\u7ba1\u7406\u54e1',
  team: '\u5ba2\u670d',
  agent: '\u5ba2\u670d',
}

/** Id of the built-in system actor (auto-close and other system-initiated activity); not a team member. */
export const SYSTEM_ACTOR_ID = 'system'

export function isSystemActor(activity: { userId?: string | number | null }): boolean {
  return activity.userId === SYSTEM_ACTOR_ID
}

/** 系統 for the system actor, otherwise the recorded user name. */
export function getActorName(activity: { userId?: string | number | null; userName: string }): string {
  return isSystemActor(activity) ? '系統' : activity.userName
}

export function getRoleLabel(role: string): string {
  return ROLE_LABEL_MAP[role] ?? role
}

// ─── getActionLabel ───────────────────────────────────────────────────────────

/** Readable name for an action key; unknown keys are shown as-is. */
export function getActionLabel(action: string): string {
  return ACTION_LABEL_MAP[action] ?? action
}
