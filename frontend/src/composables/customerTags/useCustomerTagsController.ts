/**
 * Customer Tags Controller
 *
 * Main controller composable that orchestrates all tag management functionality.
 * Delegates concerns to specialized composables following the Controller Pattern.
 *
 * @module composables/customerTags/useCustomerTagsController
 */

import { ref, computed } from 'vue'
import { useTagsStore } from '@/stores/tags'
import { useWebSocketStore, type SubscriptionId } from '@/stores/websocket'
import { useToast } from '@/composables/useToast'
import { useTagSearch } from './useTagSearch'
import { useTagActions } from './useTagActions'
import { useTagSelection } from './useTagSelection'
import { useTagKeyboard } from './useTagKeyboard'
import type { Tag } from '@/types/tag'
import { createLogger } from '@/utils/logger'

const frontendLogger = createLogger('useCustomerTagsController')

const DEFAULT_FORM_DATA = () => ({
  name: '',
  color: '#3B82F6',
  description: ''
})

/**
 * Main controller for Customer Tags management
 *
 * Architecture:
 * - Orchestrates sub-composables for specific concerns
 * - Manages lifecycle (initialize, cleanup)
 * - Provides unified state and actions to view component
 *
 * @returns Controller state and methods
 */
export function useCustomerTagsController() {
  // ==================== Core Dependencies ====================

  const store = useTagsStore()
  const { showSuccess, showError } = useToast()

  // ==================== State ====================

  const loading = ref(true)
  const allTags = computed(() => store.tags)

  // Modal visibility state
  const showCreateModal = ref(false)
  const showEditModal = ref(false)
  const showDeleteModal = ref(false)
  const showBulkDeleteModal = ref(false)
  const showStatsModal = ref(false)
  const showConversationsModal = ref(false)
  const showBulkMenu = ref(false)

  // Modal data state
  const editingTag = ref<Tag | null>(null)
  const deletingTag = ref<Tag | null>(null)
  const statsTag = ref<Tag | null>(null)
  const conversationsTag = ref<Tag | null>(null)

  // Form state
  const formData = ref(DEFAULT_FORM_DATA())

  // Predefined color palette
  const predefinedColors = [
    '#3B82F6', '#10B981', '#F59E0B', '#EF4444',
    '#8B5CF6', '#EC4899', '#14B8A6', '#F97316',
    '#6366F1', '#84CC16', '#06B6D4', '#F43F5E'
  ]

  // ==================== Sub-Composables ====================

  // Search and filtering
  const search = useTagSearch(store)

  // Filtered tags for display (derived from store.tags via computed)
  const tags = search.filteredTags

  // ==================== Statistics ====================

  // Stats always use ALL tags (not filtered) for accurate totals
  const stats = computed(() => ({
    totalTags: allTags.value.length,
    totalConversations: allTags.value.reduce((sum: number, tag: Tag) => sum + (tag.conversationCount || 0), 0),
    activeTags: allTags.value.filter((tag: Tag) => (tag.conversationCount || 0) > 0).length
  }))

  // CRUD actions (create, update, delete, bulk delete)
  const actions = useTagActions(
    store,
    tags,
    formData,
    editingTag,
    deletingTag,
    showSuccess,
    showError,
    () => {
      // Close modals callback
      showCreateModal.value = false
      showEditModal.value = false
      editingTag.value = null
      formData.value = DEFAULT_FORM_DATA()
    },
    () => {
      // Cancel delete callback
      showDeleteModal.value = false
      deletingTag.value = null
    },
    (editing, input) => {
      // Give the typed input back, without covering whatever is open now
      const busy = [showCreateModal, showEditModal, showDeleteModal, showBulkDeleteModal,
        showStatsModal, showConversationsModal].some(flag => flag.value)
      if (busy) {return}
      editingTag.value = editing
      formData.value = input
      if (editing) {
        showEditModal.value = true
      } else {
        showCreateModal.value = true
      }
    }
  )

  // Bulk selection management
  const selection = useTagSelection()

  // Keyboard shortcuts
  const keyboard = useTagKeyboard(
    showCreateModal,
    showEditModal,
    showDeleteModal,
    showBulkDeleteModal,
    showBulkMenu,
    () => {
      // Close modals callback
      showCreateModal.value = false
      showEditModal.value = false
      editingTag.value = null
      formData.value = DEFAULT_FORM_DATA()
    },
    () => {
      // Cancel delete callback
      showDeleteModal.value = false
      deletingTag.value = null
    },
    () => {
      // Cancel bulk delete callback
      showBulkDeleteModal.value = false
    }
  )

  // ==================== Modal Actions ====================

  const openCreateModal = () => {
    editingTag.value = null
    formData.value = DEFAULT_FORM_DATA()
    showCreateModal.value = true
  }

  const openEditModal = (tag: Tag) => {
    editingTag.value = tag
    formData.value = {
      name: tag.name,
      color: tag.color,
      description: tag.description || ''
    }
    showEditModal.value = true
  }

  const openDeleteModal = (tag: Tag) => {
    deletingTag.value = tag
    showDeleteModal.value = true
  }

  const openStatsModal = (tag: Tag) => {
    statsTag.value = tag
    showStatsModal.value = true
  }

  const openConversationsModal = (tag: Tag) => {
    conversationsTag.value = tag
    showConversationsModal.value = true
  }

  const openBulkDeleteModal = () => {
    if (selection.selectedTags.value.length === 0) {return}
    showBulkMenu.value = false
    showBulkDeleteModal.value = true
  }

  const closeModals = () => {
    showCreateModal.value = false
    showEditModal.value = false
    showDeleteModal.value = false
    showBulkDeleteModal.value = false
    showStatsModal.value = false
    showConversationsModal.value = false
    showBulkMenu.value = false
    editingTag.value = null
    deletingTag.value = null
    statsTag.value = null
    conversationsTag.value = null
    formData.value = DEFAULT_FORM_DATA()
  }

  // ==================== WebSocket Real-time Updates ====================

  const wsStore = useWebSocketStore()
  let wsSubscriptionId: SubscriptionId | null = null
  let lastRefetchTime = 0
  const REFETCH_DEBOUNCE_MS = 2000 // Debounce rapid tag changes

  /**
   * Subscribe to WebSocket 'tags' channel for real-time tag updates.
   * When another agent adds/removes tags on a customer, this auto-refetches.
   */
  const subscribeToTagUpdates = () => {
    if (wsSubscriptionId) { return } // Already subscribed

    wsSubscriptionId = wsStore.subscribe('tags', (message) => {
      if (message.type === 'customer_tags_updated') {
        const now = Date.now()
        if (now - lastRefetchTime < REFETCH_DEBOUNCE_MS) {
          frontendLogger.debug('[CustomerTagsController] Debouncing tag refetch')
          return
        }
        lastRefetchTime = now

        frontendLogger.debug('[CustomerTagsController] Real-time tag update received, refetching...', message.data)
        search.loadTags(true).catch((err: unknown) => {
          console.error('[CustomerTagsController] Real-time refetch failed:', err)
        })
      }
    })

    frontendLogger.debug('[CustomerTagsController] Subscribed to tag WebSocket updates')
  }

  const unsubscribeFromTagUpdates = () => {
    if (wsSubscriptionId) {
      wsStore.unsubscribe(wsSubscriptionId)
      wsSubscriptionId = null
      frontendLogger.debug('[CustomerTagsController] Unsubscribed from tag WebSocket updates')
    }
  }

  // ==================== Lifecycle ====================

  /**
   * Initialize controller
   * - Load tags from store
   * - Setup keyboard shortcuts
   * - Subscribe to WebSocket for real-time updates
   */
  const initialize = async () => {
    loading.value = true
    try {
      await search.loadTags()
      subscribeToTagUpdates()
      frontendLogger.debug('[CustomerTagsController] Initialized successfully')
    } catch (error) {
      console.error('[CustomerTagsController] Initialization failed:', error)
      showError('載入標籤失敗', '請檢查網路連線或稍後重試')
    } finally {
      loading.value = false
    }
  }

  /**
   * Cleanup controller
   * - Remove event listeners
   * - Unsubscribe from WebSocket
   */
  const cleanup = () => {
    unsubscribeFromTagUpdates()
    keyboard.cleanup()
    frontendLogger.debug('[CustomerTagsController] Cleaned up')
  }

  // ==================== Return Controller Interface ====================

  return {
    // State
    loading,
    tags,
    allTags,
    stats,

    // Modal visibility
    showCreateModal,
    showEditModal,
    showDeleteModal,
    showBulkDeleteModal,
    showStatsModal,
    showConversationsModal,
    showBulkMenu,

    // Modal data
    editingTag,
    deletingTag,
    statsTag,
    conversationsTag,

    // Form
    formData,
    predefinedColors,

    // Sub-composables
    search,
    actions,
    selection,
    keyboard,

    // Modal actions
    openCreateModal,
    openEditModal,
    openDeleteModal,
    openStatsModal,
    openConversationsModal,
    openBulkDeleteModal,
    closeModals,

    // Lifecycle
    initialize,
    cleanup
  }
}
