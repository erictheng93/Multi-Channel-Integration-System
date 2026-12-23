import { defineApiContract, pathSegment } from './core'

export type ChannelPlatform = 'line' | 'facebook' | 'whatsapp' | 'shopee'

export interface LineChannelConfig {
  channelId: string
  channelAccessToken: string
  channelSecret: string
  webhookUrl?: string
  webhookToken?: string
}

export interface FacebookChannelConfig {
  pageId: string
  accessToken: string
  appSecret: string
  webhookUrl?: string
  webhookToken?: string
}

export interface WhatsAppChannelConfig {
  phoneNumber: string
  businessAccountId: string
  accessToken: string
  webhookUrl?: string
  webhookToken?: string
}

export interface ChannelConfig {
  channelId?: string
  pageId?: string
  phoneNumber?: string
  businessAccountId?: string
  [key: string]: string | number | boolean | undefined
}

export interface ChannelWebhookConfig {
  url?: string
  token?: string
  verifyToken?: string
}

export interface ChannelStatsJson {
  totalSent: number
  totalReceived: number
  lastMessageAt?: string
}

/** Per-platform message activity across all teams, admin only (KV-cached for 5 minutes). */
export interface ChannelActivity {
  customerMessages24h: number
  agentMessages24h: number
  customerMessagesTotal: number
  agentMessagesTotal: number
  lastActivityAt: string | null
}

/**
 * Webhook failure health from KV alert records (7-day retention). These are processing and
 * signature failures, not timeouts. signatureFailureMinutes24h counts one-minute windows with a
 * rejected signature (writes are capped at one per minute), not individual requests.
 */
export interface ChannelWebhookHealth {
  processingFailures24h: number
  lastProcessingFailureAt: string | null
  signatureFailureMinutes24h: number
  lastSignatureFailureAt: string | null
}

export interface ChannelIntegration {
  id: number
  teamId: number
  platform: ChannelPlatform
  config?: string | null
  webhookConfig?: string | null
  stats?: string | null
  isActive: boolean
  isVerified: boolean
  lastVerifiedAt?: string | null
  lastError?: string | null
  errorCount: number
  configuredBy?: string | null
  /** Optional display name lives in configMetadata.name (max 60 chars) */
  configMetadata?: Record<string, unknown> | null
  /** Present on the list response only; null when the stats query failed or the caller is not an admin */
  activity?: ChannelActivity | null
  webhookHealth?: ChannelWebhookHealth
  createdAt: string
  updatedAt: string
}

export interface CreateChannelRequest {
  platform: ChannelPlatform
  lineConfig?: LineChannelConfig
  facebookConfig?: FacebookChannelConfig
  whatsappConfig?: WhatsAppChannelConfig
  configMetadata?: Record<string, unknown>
}

export interface UpdateChannelRequest {
  lineConfig?: Partial<LineChannelConfig>
  facebookConfig?: Partial<FacebookChannelConfig>
  whatsappConfig?: Partial<WhatsAppChannelConfig>
  isActive?: boolean
  configMetadata?: Record<string, unknown>
}

export interface ChannelVerificationRequest {
  testMessage?: string
}

export interface ChannelVerificationResponse {
  success: boolean
  verified: boolean
  message: string
  error?: string
  details?: {
    channelId?: string
    webhookUrl?: string
    lastVerifiedAt?: string
    pageId?: string
    pageName?: string
    phoneNumberId?: string
    displayPhoneNumber?: string
    verifiedName?: string
  }
}

export interface ChannelStatistics {
  channelId?: number
  platform?: ChannelPlatform
  totalMessagesSent: number
  totalMessagesReceived: number
  successRate?: number
  lastMessageAt?: string | null
  averageResponseTime?: number
  isActive?: boolean
  isVerified?: boolean
  errorCount?: number
  uptime?: {
    days: number
    hoursLastDay: number
  }
}

export interface ChannelHealthStatus {
  channelId?: number
  platform?: ChannelPlatform
  status: 'healthy' | 'degraded' | 'unhealthy' | 'down'
  lastChecked?: string
  lastCheckAt?: string
  issues?: string[]
  uptime?: number
  consecutiveErrors?: number
  lastError?: unknown
  recommendations?: string[]
}

export interface ListChannelsResponse {
  success: boolean
  data: ChannelIntegration[]
  count: number
}

export interface CreateChannelResponse {
  success: boolean
  data: ChannelIntegration
  webhookUrl: string
  message?: string
}

/** An inbound event that failed every retry; its payload is kept for 30 days. */
export interface DeadLetterItem {
  id: string
  storedAt: string | null
  platform: 'line' | 'shopee'
  customerName: string | null
  preview: string
  replayable: boolean
}

export interface ListDeadLettersData {
  /** Newest first, at most 50 */
  items: DeadLetterItem[]
  total: number
}

export interface ReplayDeadLettersData {
  /** Accepted by the queue; processing happens afterwards */
  replayed: string[]
  failed: string[]
}

export const channelContracts = {
  listDeadLetters: defineApiContract<Record<string, never>, void, ListDeadLettersData>({
    method: 'GET',
    path: () => '/channels/dead-letters'
  }),

  replayDeadLetters: defineApiContract<Record<string, never>, { ids: string[] }, ReplayDeadLettersData>({
    method: 'POST',
    path: () => '/channels/dead-letters/replay'
  }),

  list: defineApiContract<
    { platform?: ChannelPlatform },
    void,
    ChannelIntegration[],
    ListChannelsResponse
  >({
    method: 'GET',
    path: ({ platform }) => `/channels${platform ? `?platform=${platform}` : ''}`
  }),

  create: defineApiContract<
    Record<string, never>,
    CreateChannelRequest,
    ChannelIntegration,
    CreateChannelResponse
  >({
    method: 'POST',
    path: () => '/channels'
  }),

  update: defineApiContract<{ channelId: number }, UpdateChannelRequest, ChannelIntegration>({
    method: 'PUT',
    path: ({ channelId }) => `/channels/${pathSegment(channelId)}`
  }),

  delete: defineApiContract<{ channelId: number }, void, { message: string }>({
    method: 'DELETE',
    path: ({ channelId }) => `/channels/${pathSegment(channelId)}`
  }),

  verify: defineApiContract<
    { channelId: number },
    ChannelVerificationRequest,
    never,
    ChannelVerificationResponse
  >({
    method: 'POST',
    path: ({ channelId }) => `/channels/${pathSegment(channelId)}/verify`
  }),

  getStats: defineApiContract<{ channelId: number }, void, ChannelStatistics>({
    method: 'GET',
    path: ({ channelId }) => `/channels/${pathSegment(channelId)}/stats`
  }),

  checkHealth: defineApiContract<{ channelId: number }, void, ChannelHealthStatus>({
    method: 'GET',
    path: ({ channelId }) => `/channels/${pathSegment(channelId)}/health`
  })
} as const
