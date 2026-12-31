import type { Message } from '@/types'
import type { MessageConfirmedData, MessageFailedData, UploadProgressData } from './useMessageHandlers'
import { useToast } from '@/composables/useToast'
import { correlationIdOf, releaseBlobUrls } from './messageMetadata'

/**
 * Bubbles whose send has not been confirmed. They outlive the conversation view, which is destroyed
 * on every navigation: without this a send that fails after the agent leaves is lost without a word.
 *
 * shortcut: memory only, so a page reload loses them; persist text and files if agents need that.
 */
interface UnsentMessage {
  // The same object the view's list holds, so a late outcome shows in whichever view is open
  message: Message
  customerName?: string
  handlers: {
    'upload-progress': (_data: UploadProgressData) => void
    'message-confirmed': (_data: MessageConfirmedData) => void
    'message-failed': (_data: MessageFailedData) => void
  }
}

const unsent = new Map<string, UnsentMessage>()

export function trackUnsent(entry: UnsentMessage): void {
  unsent.set(entry.message.id, entry)
}

export function forgetUnsent(tempId: string): void {
  unsent.delete(tempId)
}

export function isUnsent(message: Message): boolean {
  return unsent.has(message.id)
}

/** This agent's unsent bubbles of a conversation, without those the server turned out to have stored. */
export function takeUnsent(conversationId: string, agentId: string | undefined, known: Message[]): Message[] {
  const knownIds = new Set(known.map(m => m.id))
  const stored = new Set(known.filter(m => !m.id.startsWith('temp-')).map(correlationIdOf).filter(Boolean))
  const bubbles: Message[] = []
  for (const [tempId, { message }] of unsent) {
    if (message.conversationId !== conversationId || message.senderId !== agentId || knownIds.has(tempId)) {continue}
    const correlationId = correlationIdOf(message)
    if (message.id !== tempId || (correlationId && stored.has(correlationId))) {
      releaseBlobUrls(message)
      unsent.delete(tempId)
    } else {
      bubbles.push(message)
    }
  }
  return bubbles
}

/** Delivers the outcome of a send whose composer is gone: Vue drops what an unmounted component emits. */
export function settleAfterLeaving(event: string, data: { tempId?: string; deliveryStatus?: string }): void {
  const entry = data.tempId ? unsent.get(data.tempId) : undefined
  if (!entry || !(event in entry.handlers)) {return}
  entry.handlers[event as keyof UnsentMessage['handlers']](data as never)

  if (event === 'message-failed' || data.deliveryStatus === 'failed') {
    const to = entry.customerName ? `傳給「${entry.customerName}」的訊息` : '剛才的訊息'
    useToast().showError(`${to}未送出`, '內容已保留，請回到該對話按重試', { duration: 10000 })
  }
}
