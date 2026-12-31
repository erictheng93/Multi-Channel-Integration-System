import { defineStore } from 'pinia'
import { ref } from 'vue'
import {
  createBroadcast,
  getBroadcast,
  listBroadcastRecipients,
  listBroadcasts,
  previewBroadcastAudience,
  sendBroadcast,
  type BroadcastPreviewResult,
  type BroadcastListResult,
  type BroadcastPreviewRequest,
  type BroadcastRecipientListResult,
  type BroadcastRecipientStatus,
  type BroadcastRecord,
  type BroadcastSendStats,
  type CreateBroadcastRequest
} from '@/api/broadcasts'

export const useBroadcastsStore = defineStore('broadcasts', () => {
  const broadcasts = ref<BroadcastRecord[]>([])
  const selectedBroadcast = ref<BroadcastRecord | null>(null)
  const preview = ref<BroadcastPreviewResult | null>(null)
  const previewTagId = ref<number | null>(null)
  const recipients = ref<BroadcastRecipientListResult | null>(null)
  const lastSendStats = ref<BroadcastSendStats | null>(null)
  const pagination = ref<Omit<BroadcastListResult, 'items'> | null>(null)
  const recipientsPagination = ref<Omit<BroadcastRecipientListResult, 'items'> | null>(null)
  const loading = ref(false)
  const previewLoading = ref(false)
  const sending = ref(false)
  const error = ref<string | null>(null)
  let previewRequestSeq = 0
  // Created but not confirmed sent. Submitting the same input again sends this one instead of
  // creating a second broadcast; the server only sends a draft once, so that is safe.
  let unsent: { id: string; input: string } | null = null

  async function fetchPreview(input: BroadcastPreviewRequest) {
    const requestSeq = ++previewRequestSeq
    const tagId = input.tagIds[0] ?? null
    previewLoading.value = true
    error.value = null
    try {
      const result = await previewBroadcastAudience(input)
      if (requestSeq === previewRequestSeq) {
        preview.value = result
        previewTagId.value = tagId
      }
      return result
    } catch (err) {
      if (requestSeq === previewRequestSeq) {
        error.value = err instanceof Error ? err.message : '無法取得群發預覽'
      }
      throw err
    } finally {
      if (requestSeq === previewRequestSeq) {
        previewLoading.value = false
      }
    }
  }

  async function createAndSend(
    input: CreateBroadcastRequest,
    onCreateSettled?: (_created: boolean) => void
  ) {
    sending.value = true
    error.value = null
    const fingerprint = JSON.stringify(input)
    try {
      // An edited form is a different broadcast: the earlier draft is left unsent.
      if (unsent?.input !== fingerprint) {unsent = null}
      if (unsent) {
        onCreateSettled?.(true)
        const existing = await fetchBroadcast(unsent.id)
        // The earlier request reached the server after all: report its outcome, send nothing.
        if (existing.status !== 'draft') {
          unsent = null
          void refreshAfterSend(existing.id)
          return existing
        }
      } else {
        const created = await createBroadcast(input).catch((err: unknown) => {
          onCreateSettled?.(false)
          throw err
        })
        onCreateSettled?.(true)
        selectedBroadcast.value = created
        unsent = { id: created.id, input: fingerprint }
      }
      const { id } = unsent
      const stats = await sendBroadcast(id)
      lastSendStats.value = stats
      unsent = null
      void refreshAfterSend(id)
      return stats
    } catch (err) {
      let message = err instanceof Error ? err.message : '群發送出失敗'
      if (unsent) {
        message += '。群發已建立，內容不變時再按一次會發送同一則，不會重複建立；請先至發送紀錄確認狀態。'
        await fetchBroadcasts(undefined, true).catch(() => undefined)
      }
      error.value = message
      throw err
    } finally {
      sending.value = false
    }
  }

  // The send already happened: a failing reload must not turn it into a send failure.
  async function refreshAfterSend(id: string) {
    const detail = getBroadcast(id).then((record) => {
      // The user may have opened another broadcast while this was loading
      if (selectedBroadcast.value?.id === id) {selectedBroadcast.value = record}
    })
    await Promise.allSettled([detail, fetchBroadcasts(undefined, true)])
  }

  async function fetchBroadcasts(params?: { page?: number; pageSize?: number }, silent = false) {
    if (!silent) {
      loading.value = true
      error.value = null
    }
    try {
      const result = await listBroadcasts(params)
      broadcasts.value = result.items
      pagination.value = {
        page: result.page,
        pageSize: result.pageSize,
        total: result.total,
        totalPages: result.totalPages
      }
      return result
    } catch (err) {
      if (!silent) {error.value = err instanceof Error ? err.message : '無法取得群發列表'}
      throw err
    } finally {
      if (!silent) {loading.value = false}
    }
  }

  async function fetchBroadcast(id: string) {
    selectedBroadcast.value = await getBroadcast(id)
    return selectedBroadcast.value
  }

  async function fetchRecipients(
    id: string,
    params?: { page?: number; pageSize?: number; status?: BroadcastRecipientStatus }
  ) {
    const result = await listBroadcastRecipients(id, params)
    recipients.value = result
    recipientsPagination.value = {
      page: result.page,
      pageSize: result.pageSize,
      total: result.total,
      totalPages: result.totalPages
    }
    return result
  }

  function clearPreview() {
    preview.value = null
    previewTagId.value = null
  }

  return {
    broadcasts,
    selectedBroadcast,
    preview,
    previewTagId,
    recipients,
    lastSendStats,
    pagination,
    recipientsPagination,
    loading,
    previewLoading,
    sending,
    error,
    fetchPreview,
    createAndSend,
    fetchBroadcasts,
    fetchBroadcast,
    fetchRecipients,
    clearPreview
  }
})
