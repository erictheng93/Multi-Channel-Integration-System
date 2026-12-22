/**
 * The only place that combines server pages with the rows already loaded.
 * A refresh re-reads one page from the top; it must not truncate appended pages.
 */
import type { Ref } from 'vue'
import type { ConversationListParams } from '@shared/api-contracts'
import type { Conversation, ConversationFilters } from '@/types'
import type { LiffConversation } from './types'

export const LIST_PAGE_SIZE = 20
/** Server clamp for pageSize (D1_SAFE_ID_CHUNK_SIZE in conversation-queries.ts) */
export const LIST_MAX_PAGE_SIZE = 90

/** The one place filters become query parameters; every list fetch must use it */
export function buildListParams(f: ConversationFilters): ConversationListParams {
  const params: ConversationListParams = {}
  if (f.scope) { params.scope = f.scope }
  if (f.awaiting) { params.awaiting = f.awaiting }
  if (f.status) { params.status = f.status }
  if (f.platform) { params.platform = f.platform }
  if (f.teamId) { params.teamId = f.teamId }
  if (f.unassigned) { params.unassigned = true }
  if (f.search) { params.search = f.search }
  if (f.tagIds && f.tagIds.length > 0) { params.tagIds = f.tagIds }
  if (f.customerName) { params.customerName = f.customerName }
  if (f.updatedAfter) { params.updatedAfter = f.updatedAfter }
  if (f.updatedBefore) { params.updatedBefore = f.updatedBefore }
  return params
}

/** Identifies the server list the rows belong to; a different key starts again at page 1 */
export function listKeyOf(filters: ConversationFilters, userId?: string): string {
  return JSON.stringify([userId, buildListParams(filters)])
}

/** False for rows the current scope no longer lists (closed or reopened since they were loaded) */
export function isInScope(row: Conversation, scope: ConversationFilters['scope']): boolean {
  if (scope === 'open') { return row.status !== 'closed' }
  if (scope === 'closed') { return row.status === 'closed' }
  return true
}

/** Page size of a one-request refresh that covers as much of the loaded list as the server allows */
export function refreshPageSize(loadedCount: number): number {
  return Math.min(Math.max(loadedCount, LIST_PAGE_SIZE), LIST_MAX_PAGE_SIZE)
}

/**
 * Put a freshly read first page on top of the loaded rows.
 * A loaded row missing from `head` is gone if it sat above a row that is in `head` and unchanged
 * (the server would have returned it too); rows below that point belong to later pages and stay.
 */
export function mergeHead(
  loaded: Conversation[],
  head: Conversation[],
  total: number,
  scope: ConversationFilters['scope']
): Conversation[] {
  if (total <= head.length) { return head }

  const fresh = new Map(head.map(row => [row.id, row]))
  let anchor = -1
  loaded.forEach((row, index) => {
    const match = fresh.get(row.id)
    if (match && match.updatedAt === row.updatedAt) { anchor = index }
  })

  const tail = loaded.filter((row, index) =>
    index > anchor &&
    !fresh.has(row.id) &&
    isInScope(row, scope) &&
    !(row as LiffConversation)._liffMetadata?.isPending
  )
  return [...head, ...tail]
}

/** Add the next page, skipping rows that shifted into it from a page already loaded */
export function appendPage(loaded: Conversation[], page: Conversation[]): Conversation[] {
  const ids = new Set(loaded.map(row => row.id))
  return [...loaded, ...page.filter(row => !ids.has(row.id))]
}

export interface ListWindowDeps {
  conversations: Ref<Conversation[]>
  pagination: Ref<{ page: number; pageSize: number; total: number; totalPages: number }>
  replaceRows: (_rows: Conversation[], _logChanges?: boolean) => void
  getUserId: () => string | undefined
}

/** Tracks which server list the loaded rows belong to and how far into it they reach */
export function createListWindow({ conversations, pagination, replaceRows, getUserId }: ListWindowDeps) {
  let loadedKey = ''
  const keyOf = (filters: ConversationFilters) => listKeyOf(filters, getUserId())
  const holds = (filters: ConversationFilters) =>
    loadedKey === keyOf(filters) && conversations.value.length > 0

  /** The rows on screen are this list's; record how far they reach */
  const markLoaded = (filters: ConversationFilters, total: number) => {
    loadedKey = keyOf(filters)
    pagination.value = {
      page: Math.max(1, Math.ceil(conversations.value.length / LIST_PAGE_SIZE)),
      pageSize: LIST_PAGE_SIZE,
      total,
      totalPages: Math.ceil(total / LIST_PAGE_SIZE)
    }
  }

  return {
    holds,
    markLoaded,
    /** The rows were painted from somewhere else (cache): the next refresh replaces them */
    forget: () => { loadedKey = '' },
    requestSize: (filters: ConversationFilters) =>
      holds(filters) ? refreshPageSize(conversations.value.length) : LIST_PAGE_SIZE,
    /** A first page: merged into the same list, replacing any other */
    setHead: (filters: ConversationFilters, rows: Conversation[], total: number) => {
      replaceRows(holds(filters) ? mergeHead(conversations.value, rows, total, filters.scope) : rows, true)
      markLoaded(filters, total)
    },
    addPage: (filters: ConversationFilters, rows: Conversation[], total: number) => {
      conversations.value = appendPage(conversations.value, rows)
      markLoaded(filters, total)
    },
    /** Server page holding the first row not yet loaded; null when there is none or the list is changing */
    nextPage: (filters: ConversationFilters): number | null => {
      if (loadedKey !== keyOf(filters)) { return null }
      // Offset of the server list: rows that left the scope or never were in the database do not count
      const count = conversations.value.filter(row =>
        isInScope(row, filters.scope) && !(row as LiffConversation)._liffMetadata?.isPending
      ).length
      return count < pagination.value.total ? Math.floor(count / LIST_PAGE_SIZE) + 1 : null
    }
  }
}

export type ListWindow = ReturnType<typeof createListWindow>
