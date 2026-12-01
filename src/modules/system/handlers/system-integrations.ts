// Runtime integration status (Worker secrets only)

import { Context } from 'hono'
import type { Bindings } from '@/types'
import {
  successResponse,
  handleApiError
} from '@/utils/api-response'

// Read-only status of the credentials the server actually uses (Worker secrets, never KV).
// Never returns a secret or token; `error` is a short fixed reason.
export const getRuntimeIntegrationStatus = async (c: Context<{ Bindings: Bindings }>) => {
  try {
    const { LINE_CHANNEL_SECRET, LINE_CHANNEL_ACCESS_TOKEN, FB_APP_SECRET, FB_PAGE_ACCESS_TOKEN } = c.env
    const line: { configured: boolean; ok?: boolean; botName?: string; basicId?: string; error?: string } = {
      configured: Boolean(LINE_CHANNEL_SECRET && LINE_CHANNEL_ACCESS_TOKEN)
    }
    if (line.configured) {
      try {
        const res = await fetch('https://api.line.me/v2/bot/info', {
          headers: { Authorization: `Bearer ${LINE_CHANNEL_ACCESS_TOKEN}` },
          signal: AbortSignal.timeout(5000)
        })
        if (res.ok) {
          const info = await res.json().catch((): null => null) as { displayName?: string; basicId?: string } | null
          line.ok = true
          if (info?.displayName) { line.botName = info.displayName }
          if (info?.basicId) { line.basicId = info.basicId }
        } else {
          line.ok = false
          line.error = res.status === 401 ? 'Access Token 無效或已過期' : `LINE API 回應 HTTP ${res.status}`
        }
      } catch {
        line.ok = false
        line.error = '無法連線到 LINE API'
      }
    }
    return successResponse(c, { line, facebook: { configured: Boolean(FB_APP_SECRET && FB_PAGE_ACCESS_TOKEN) } }, 'Runtime integration status')
  } catch (error) {
    return handleApiError(error, c)
  }
}
