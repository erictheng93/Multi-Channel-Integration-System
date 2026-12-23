// 專案名稱：Multi-Channel Support MVP
// 檔案路徑：/frontend/src/api/channels.ts
// Created by: Channel Management Feature

import { callApiContract } from './contract-client'
import { authenticatedFetch } from './authenticatedFetch'
import { getBackendUrl } from '@/config/runtime'
import { channelContracts } from '@shared/api-contracts'
import type { ApiResponse } from '@/types'
import type {
  ChannelConfig,
  ChannelHealthStatus,
  ChannelIntegration,
  ChannelPlatform,
  ChannelStatistics,
  ChannelStatsJson,
  ChannelVerificationRequest,
  ChannelVerificationResponse,
  ChannelWebhookConfig,
  CreateChannelRequest,
  CreateChannelResponse,
  ListChannelsResponse,
  ListDeadLettersData,
  ReplayDeadLettersData,
  UpdateChannelRequest
} from '@shared/api-contracts'

export type {
  ChannelConfig,
  ChannelHealthStatus,
  ChannelIntegration,
  ChannelPlatform,
  ChannelStatistics,
  ChannelStatsJson,
  ChannelVerificationRequest,
  ChannelVerificationResponse,
  ChannelWebhookConfig,
  CreateChannelRequest,
  CreateChannelResponse,
  DeadLetterItem,
  FacebookChannelConfig,
  LineChannelConfig,
  ListChannelsResponse,
  UpdateChannelRequest,
  WhatsAppChannelConfig
} from '@shared/api-contracts'

/**
 * Channel API Client
 */
export const channelsApi = {
  /**
   * List all channels for the authenticated user's team
   * @param platform - Optional platform filter
   */
  list: async (platform?: ChannelPlatform): Promise<ListChannelsResponse> => {
    return callApiContract(channelContracts.list, { platform })
  },

  /**
   * Create a new channel integration
   * @param data - Channel configuration data
   */
  create: async (data: CreateChannelRequest): Promise<CreateChannelResponse> => {
    return callApiContract(channelContracts.create, {}, data)
  },

  /**
   * Update channel configuration
   * @param channelId - Channel ID
   * @param data - Update data
   */
  update: async (
    channelId: number,
    data: UpdateChannelRequest
  ): Promise<ApiResponse<ChannelIntegration>> => {
    return callApiContract(channelContracts.update, { channelId }, data)
  },

  /**
   * Deactivate channel (soft delete)
   * @param channelId - Channel ID
   */
  delete: async (channelId: number): Promise<ApiResponse<{ message: string }>> => {
    return callApiContract(channelContracts.delete, { channelId })
  },

  /**
   * Verify channel configuration
   * @param channelId - Channel ID
   * @param data - Verification request data
   */
  verify: async (
    channelId: number,
    data?: ChannelVerificationRequest
  ): Promise<ChannelVerificationResponse> => {
    return callApiContract(channelContracts.verify, { channelId }, data || {})
  },

  /**
   * Get channel statistics
   * @param channelId - Channel ID
   */
  getStats: async (channelId: number): Promise<ApiResponse<ChannelStatistics>> => {
    return callApiContract(channelContracts.getStats, { channelId })
  },

  /**
   * Check channel health
   * @param channelId - Channel ID
   */
  checkHealth: async (channelId: number): Promise<ApiResponse<ChannelHealthStatus>> => {
    return callApiContract(channelContracts.checkHealth, { channelId })
  }
}

/** Inbound events that failed every retry (admin only) */
export async function getDeadLetters(): Promise<ListDeadLettersData> {
  const response = await callApiContract(channelContracts.listDeadLetters, {})
  if (!response.data) { throw new Error(response.error || '無法載入處理失敗的訊息') }
  return response.data
}

/** Put kept events back on the queue; resolves once they are queued, not processed */
export async function replayDeadLetters(ids: string[]): Promise<ReplayDeadLettersData> {
  const response = await callApiContract(channelContracts.replayDeadLetters, {}, { ids })
  if (!response.data) { throw new Error(response.error || '補回失敗') }
  return response.data
}

/** Shopee shop authorization: the backend builds the signed Shopee URL; the admin opens it to authorize the shop. */
export async function getShopeeAuthorizeUrl(teamId: number): Promise<string> {
  const base = import.meta.env.DEV ? '' : getBackendUrl()
  const response = await authenticatedFetch(`${base}/api/integrations/shopee/authorize-url?teamId=${encodeURIComponent(String(teamId))}`)
  const body = (await response.json().catch(() => null)) as { success?: boolean; data?: { url?: string }; error?: string } | null
  if (!response.ok || !body?.success || !body.data?.url) {
    throw new Error(body?.error || '無法取得蝦皮授權連結')
  }
  return body.data.url
}

/**
 * Parse JSON config from channel
 */
export function parseConfig(channel: ChannelIntegration): ChannelConfig {
  if (!channel.config) {
    return {}
  }
  try {
    return JSON.parse(channel.config) as ChannelConfig
  } catch {
    return {}
  }
}

/**
 * Parse JSON webhookConfig from channel
 */
export function parseWebhookConfig(channel: ChannelIntegration): ChannelWebhookConfig {
  if (!channel.webhookConfig) {
    return {}
  }
  try {
    return JSON.parse(channel.webhookConfig) as ChannelWebhookConfig
  } catch {
    return {}
  }
}

/**
 * Parse JSON stats from channel
 */
export function parseStats(channel: ChannelIntegration): ChannelStatsJson {
  if (!channel.stats) {
    return { totalSent: 0, totalReceived: 0 }
  }
  try {
    return JSON.parse(channel.stats) as ChannelStatsJson
  } catch {
    return { totalSent: 0, totalReceived: 0 }
  }
}

export default channelsApi

export interface RuntimeIntegrationStatus {
  line: { configured: boolean; ok?: boolean; botName?: string; basicId?: string; error?: string }
  facebook: { configured: boolean }
}

/** Live status of the server-side (Worker secret) LINE connection; admin only. */
export async function getRuntimeIntegrationStatus(): Promise<RuntimeIntegrationStatus> {
  const base = import.meta.env.DEV ? '' : getBackendUrl()
  const response = await authenticatedFetch(`${base}/api/system/integrations/runtime-status`)
  const body = (await response.json().catch(() => null)) as { success?: boolean; data?: RuntimeIntegrationStatus; error?: string } | null
  if (!response.ok || !body?.success || !body.data) {
    throw new Error(body?.error || '無法取得系統連線狀態')
  }
  return body.data
}
