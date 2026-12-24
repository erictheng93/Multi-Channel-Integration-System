import type { Bindings } from '@/types';
import type { ChannelPlatform, ChannelIntegration } from '../types/channel-types';
import { parseChannelWebhookConfig } from '../types/channel-types';

/**
 * The URL a platform must be given, one per platform (routes/pre-registry-routes.ts, handlers/webhook.ts).
 * '' for a platform with no webhook route.
 */
export function webhookUrlFor(platform: string, bindings: Bindings): string {
  const baseUrl = bindings.BACKEND_URL || 'http://localhost:8787';
  switch (platform as ChannelPlatform) {
    case 'line': return `${baseUrl}/api/webhook`;
    case 'facebook': return `${baseUrl}/api/webhooks/facebook`;
    // Shopee signs the exact callback URL, so the configured one is the only one that works
    case 'shopee': return bindings.SHOPEE_PUSH_CALLBACK_URL || `${baseUrl}/api/webhook/shopee`;
    default: return '';
  }
}

/** Replace the stored URL on read: channels created earlier carry one that has no route. */
export function withWebhookUrl(channel: ChannelIntegration, bindings: Bindings): ChannelIntegration {
  const url = webhookUrlFor(channel.platform, bindings) || undefined;
  return { ...channel, webhookConfig: JSON.stringify({ ...parseChannelWebhookConfig(channel.webhookConfig), url }) };
}
