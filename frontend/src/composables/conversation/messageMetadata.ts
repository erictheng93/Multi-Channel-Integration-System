import type { Message } from '@/types'

/** History rows hold metadata as a JSON string. */
export function metadataObject(raw: unknown): Record<string, unknown> {
  if (typeof raw !== 'string') {return (raw ?? {}) as Record<string, unknown>}
  try {
    const parsed: unknown = JSON.parse(raw)
    return parsed && typeof parsed === 'object' ? parsed as Record<string, unknown> : {}
  } catch {
    return {}
  }
}

/** The id an agent send carries from its optimistic bubble to the stored row and its echo. */
export function correlationIdOf(message: Message): string | undefined {
  const id = (message as { correlationId?: unknown }).correlationId ??
    metadataObject(message.metadata).correlationId
  return typeof id === 'string' && id ? id : undefined
}

/** Drops the local previews of a bubble that no longer needs them and frees their blob URLs. */
export function releaseBlobUrls(message: Message): void {
  const meta = message.metadata as unknown
  if (!meta || typeof meta !== 'object') {return}
  const record = meta as Record<string, unknown>
  for (const key of ['pendingAttachments', 'retryAttachments']) {
    for (const attachment of (record[key] ?? []) as Array<{ blobUrl?: string }>) {
      if (attachment.blobUrl) {URL.revokeObjectURL(attachment.blobUrl)}
    }
    delete record[key]
  }
}
