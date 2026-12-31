/**
 * Tag Actions Composable
 *
 * Manages all CRUD operations for tags with optimistic UI updates and rollback.
 * Handles create, update, delete, and bulk delete operations.
 *
 * @module composables/customerTags/useTagActions
 */

import { type Ref, type ComputedRef } from 'vue'
import type { Tag } from '@/types/tag'
import { createTag, updateTag, deleteTag } from '@/api/tags'
import { tagCacheService } from '@/services/tagCacheService'
import { nowISO } from '@/utils/timestamp'
import { createLogger } from '@/utils/logger'

const frontendLogger = createLogger('useTagActions')

/**
 * Store interface for tag actions
 */
interface TagActionStoreInterface {
  tags: Tag[]
}

type TagForm = { name: string; color: string; description: string }

/**
 * Tag CRUD actions with optimistic UI updates
 *
 * The list changes at once; toasts follow the server's answer. A failure undoes
 * only what that action changed.
 *
 * @param store - Tags Pinia store
 * @param tags - Computed tags array
 * @param formData - Form data ref
 * @param editingTag - Currently editing tag ref
 * @param deletingTag - Currently deleting tag ref
 * @param showSuccess - Success toast function
 * @param showError - Error toast function
 * @param closeModalsCallback - Callback to close modals
 * @param cancelDeleteCallback - Callback to cancel delete
 * @param reopenFormCallback - Reopen the form with the typed input, unless another modal is open
 * @returns Action methods
 */
export function useTagActions(
  store: TagActionStoreInterface,
  tags: ComputedRef<Tag[]>,
  formData: Ref<TagForm>,
  editingTag: Ref<Tag | null>,
  deletingTag: Ref<Tag | null>,
  showSuccess: (_title: string, _message?: string, _options?: Record<string, unknown>) => void,
  showError: (_title: string, _message?: string, _options?: Record<string, unknown>) => void,
  closeModalsCallback: () => void,
  cancelDeleteCallback: () => void,
  reopenFormCallback: (_editing: Tag | null, _input: TagForm) => void
) {
  let tempIdCounter = -1
  const updatingIds = new Set<number>()

  const indexOfTag = (id: number) => store.tags.findIndex((t: Tag) => t.id === id)

  /** Remove by id; returns the old position, -1 when it was not there */
  const removeTag = (id: number): number => {
    const index = indexOfTag(id)
    if (index !== -1) {store.tags.splice(index, 1)}
    return index
  }

  const restoreTag = (tag: Tag, index: number) => {
    if (indexOfTag(tag.id) === -1) {store.tags.splice(index, 0, tag)}
  }

  const warnStillCreating = () => showError('標籤建立中', '請稍候再試')

  // ==================== Validation ====================

  /**
   * Check if tag name is duplicate
   */
  const isDuplicateName = (name: string, excludeId?: number): boolean => {
    const trimmedName = name.trim().toLowerCase()
    return tags.value.some(
      t => t.name.toLowerCase() === trimmedName && t.id !== excludeId
    )
  }

  // ==================== CRUD Actions ====================

  const applyUpdate = async (existing: Tag, input: TagForm, tagName: string) => {
    const tagId = existing.id
    const updateData = {
      name: input.name,
      color: input.color,
      description: input.description || undefined
    }
    const changes = {
      name: input.name,
      color: input.color,
      description: input.description || null,
      updatedAt: nowISO()
    }
    const index = indexOfTag(tagId)
    const oldTag = index === -1 ? null : { ...(store.tags[index] as Tag) }
    if (oldTag) {store.tags[index] = { ...oldTag, ...changes }}
    closeModalsCallback()

    updatingIds.add(tagId)
    try {
      const response = await updateTag(tagId, updateData)
      if (!response.success || !response.data) {throw new Error('Failed to update tag')}
      const at = indexOfTag(tagId)
      if (at !== -1) {
        const merged = { ...(store.tags[at] as Tag), ...response.data }
        store.tags[at] = merged
        tagCacheService.optimisticUpdateTag({ ...merged })
      }
      showSuccess('標籤更新成功', `成功更新標籤「${tagName}」`, { duration: 3000 })
      frontendLogger.debug('[TagActions] Tag updated:', tagName)
    } catch (error) {
      const at = indexOfTag(tagId)
      if (oldTag && at !== -1) {
        const current = store.tags[at] as Tag
        store.tags[at] = {
          ...current,
          name: current.name === changes.name ? oldTag.name : current.name,
          color: current.color === changes.color ? oldTag.color : current.color,
          description: current.description === changes.description ? oldTag.description : current.description,
          updatedAt: current.updatedAt === changes.updatedAt ? oldTag.updatedAt : current.updatedAt
        }
      }
      showError('標籤更新失敗', `標籤「${tagName}」未儲存，請檢查網路連線或稍後重試`)
      reopenFormCallback(existing, input)
      console.error('[TagActions] Failed to update tag:', error)
    } finally {
      updatingIds.delete(tagId)
    }
  }

  const applyCreate = async (input: TagForm, tagName: string) => {
    const createData = {
      name: input.name,
      color: input.color,
      description: input.description || undefined
    }
    const tempId = tempIdCounter--
    store.tags.unshift({
      id: tempId,
      name: createData.name,
      color: createData.color,
      description: createData.description || null,
      teamId: null,
      isActive: true,
      createdBy: 'current-user',
      customerCount: 0,
      conversationCount: 0,
      createdAt: nowISO(),
      updatedAt: nowISO()
    })
    closeModalsCallback()

    try {
      const response = await createTag(createData)
      if (!response.success || !response.data) {throw new Error('Failed to create tag')}
      const created = response.data
      const index = indexOfTag(tempId)
      if (index !== -1) {
        store.tags[index] = created
      } else if (indexOfTag(created.id) === -1) {
        store.tags.unshift(created)
      }
      tagCacheService.optimisticAddTag({ ...created })
      showSuccess('標籤創建成功', `成功創建標籤「${tagName}」`, { duration: 3000 })
      frontendLogger.debug('[TagActions] Tag created:', tagName)
    } catch (error) {
      removeTag(tempId)
      showError('標籤創建失敗', `標籤「${tagName}」未建立，請檢查網路連線或稍後重試`)
      reopenFormCallback(null, input)
      console.error('[TagActions] Failed to create tag:', error)
    }
  }

  /**
   * Save tag (create or update)
   */
  const saveTag = async () => {
    const existing = editingTag.value
    const input = { ...formData.value }
    const tagName = input.name.trim()

    // Validation: Empty name
    if (!tagName) {
      showError('標籤名稱不能為空', '請輸入有效的標籤名稱')
      return
    }

    // Validation: Duplicate name
    if (isDuplicateName(tagName, existing?.id)) {
      showError(
        '標籤名稱已存在',
        `標籤「${tagName}」已經存在，請使用不同的名稱`,
        { duration: 4000 }
      )
      return
    }

    if (!existing) {
      await applyCreate(input, tagName)
    } else if (existing.id < 0) {
      warnStillCreating()
    } else if (updatingIds.has(existing.id)) {
      showError('標籤儲存中', '上一次的變更尚未完成，請稍候')
    } else {
      await applyUpdate(existing, input, tagName)
    }
  }

  /**
   * Execute delete
   */
  const executeDelete = async () => {
    if (!deletingTag.value) {return}

    const tagToDelete = deletingTag.value
    const { id, name: tagName } = tagToDelete
    cancelDeleteCallback()
    if (id < 0) {
      warnStillCreating()
      return
    }

    const current = store.tags[indexOfTag(id)]
    const oldIndex = removeTag(id)

    try {
      const response = await deleteTag(id)
      if (!response.success) {throw new Error('Failed to delete tag')}
      removeTag(id)
      tagCacheService.optimisticRemoveTag(id)
      showSuccess('標籤刪除成功', `成功刪除標籤「${tagName}」`, { duration: 3000 })
      frontendLogger.debug('[TagActions] Tag deleted:', tagName)
    } catch (error) {
      if (current) {restoreTag(current, oldIndex)}
      showError('標籤刪除失敗', `標籤「${tagName}」未刪除，請檢查網路連線或稍後重試`)
      console.error('[TagActions] Failed to delete tag:', error)
    }
  }

  /**
   * Execute bulk delete
   * Deletes multiple tags in parallel; only the ones that fail come back
   */
  const executeBulkDelete = async (selectedTagIds: number[], clearSelectionCallback: () => void, closeBulkModalCallback: () => void) => {
    if (selectedTagIds.length === 0) {return}

    // A tag still being created has no server id yet
    const ids = selectedTagIds.filter(id => id > 0)
    closeBulkModalCallback()
    clearSelectionCallback()
    if (ids.length < selectedTagIds.length) {warnStillCreating()}
    if (ids.length === 0) {return}

    const targets = ids.map(id => {
      const index = indexOfTag(id)
      return { id, index, tag: store.tags[index] }
    })
    ids.forEach(removeTag)

    const results = await Promise.allSettled(ids.map(async id => {
      const response = await deleteTag(id)
      if (!response.success) {throw new Error('Failed to delete tag')}
    }))

    const failed = targets.filter((_, i) => results[i]?.status === 'rejected')
    const deleted = targets.filter((_, i) => results[i]?.status === 'fulfilled')
    deleted.forEach(({ id }) => {
      removeTag(id)
      tagCacheService.optimisticRemoveTag(id)
    })

    if (failed.length === 0) {
      showSuccess('批量刪除成功', `成功刪除 ${deleted.length} 個標籤`, { duration: 3000 })
      return
    }

    // Ascending order, discounting the deleted tags that sat before each one
    failed.sort((a, b) => a.index - b.index).forEach(({ tag, index }) => {
      if (tag) {restoreTag(tag, index - deleted.filter(d => d.index !== -1 && d.index < index).length)}
    })
    const names = failed.map(({ id, tag }) => `「${tag?.name ?? id}」`).join('、')
    showError(
      deleted.length > 0 ? '批量刪除部分失敗' : '批量刪除失敗',
      deleted.length > 0
        ? `已刪除 ${deleted.length} 個標籤，${names}刪除失敗，請重試`
        : `${names}刪除失敗，請重試`
    )
    console.error(`[TagActions] ${failed.length}/${ids.length} tags failed to delete`)
  }

  // ==================== Return Interface ====================

  return {
    saveTag,
    executeDelete,
    executeBulkDelete
  }
}
