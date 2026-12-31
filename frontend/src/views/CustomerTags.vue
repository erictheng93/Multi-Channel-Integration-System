<!--
  CustomerTags.vue (Refactored)

  Size: ~180 lines (down from 1,984 lines - 90% reduction)
  Components: 8 reusable components
  Controller: useCustomerTagsController composable
  Features: Optimistic UI, cache, keyboard shortcuts, bulk operations
-->

<template>
  <AppLayout>
    <div
      class="ui-page customer-tags ui-rise"
      role="main"
      aria-label="客戶標籤管理頁面"
    >
      <!-- Page Header -->
      <TagsHeader
        :read-only="!auth.isAdmin"
        :total-tags="stats.totalTags"
        :total-conversations="stats.totalConversations"
        :unused-tag-names="unusedTagNames"
        @create-tag="openCreateModal"
      />

      <!-- Stats Overview -->
      <TagsStats
        :stats="stats"
        :tags="allTags"
        :active-tag-id="conversationsTag?.id ?? null"
        @select="openMapTag"
      />

      <!-- Tags List + conversations side panel -->
      <section
        class="tags-layout"
        :class="{ 'has-panel': panelVisible }"
      >
        <div
          class="tags-content"
          role="region"
          aria-label="標籤列表"
          :aria-busy="loading"
        >
          <!-- Search + bulk actions share the list column -->
          <TagsToolbar
            v-model:search-query="search.searchQuery.value"
            :has-selection="auth.isAdmin && selection.hasSelection.value"
            :selection-count="selection.selectionCount.value"
            :is-searching="search.isSearching.value"
            :filtered-count="search.filteredTags.value.length"
            :total-count="stats.totalTags"
            @bulk-delete="openBulkDeleteModal"
            @clear-selection="selection.clearSelection"
          />

          <!-- Loading State -->
          <div
            v-if="loading && tags.length === 0"
            class="ui-card loading-state"
          >
            <LoadingSpinner size="lg" />
            <p>載入標籤中...</p>
          </div>

          <!-- Tags Grid -->
          <TagsList
            v-else
            :read-only="!auth.isAdmin"
            :tags="tags"
            :loading="loading"
            :is-selected="selection.isTagSelected"
            :active-tag-id="isWide ? conversationsTag?.id ?? null : null"
            :is-searching="search.isSearching.value"
            @select-tag="selection.toggleTagSelection"
            @edit-tag="openEditModal"
            @delete-tag="openDeleteModal"
            @view-conversations="openConversationsModal"
          />
        </div>

        <!-- Desktop: persistent side panel -->
        <aside
          v-if="panelVisible"
          class="tags-panel"
          aria-live="polite"
        >
          <TagConversationsModal
            :key="conversationsTag?.id"
            :read-only="!auth.isAdmin"
            :visible="true"
            :tag="conversationsTag"
            inline
            @edit="editActiveTag"
            @delete="deleteActiveTag"
          />
        </aside>
      </section>

      <!-- Create/Edit Modal -->
      <TagFormModal
        v-if="auth.isAdmin"
        v-model:visible="showFormModal"
        v-model:form-data="formData"
        :is-edit="showEditModal"
        :predefined-colors="predefinedColors"
        @save="actions.saveTag"
      />

      <!-- Delete Confirmation Modal -->
      <DeleteConfirmModal
        v-if="auth.isAdmin"
        v-model:visible="showDeleteModal"
        :tag="deletingTag"
        @confirm="actions.executeDelete"
      />

      <!-- Bulk Delete Confirmation Modal -->
      <BulkDeleteModal
        v-if="auth.isAdmin"
        v-model:visible="showBulkDeleteModal"
        :selected-tags="selectedTagObjects"
        :selected-count="selection.selectionCount.value"
        @confirm="handleBulkDelete"
      />

      <!-- Tag Stats Modal (if needed) -->
      <!-- Can reuse existing TagStatsModal from original component -->

      <!-- Tag Conversations Modal (tablet / phone; desktop uses the side panel) -->
      <TagConversationsModal
        :read-only="!auth.isAdmin"
        :visible="showConversationsModal && !isWide"
        :tag="conversationsTag"
        @update:visible="showConversationsModal = $event"
        @edit="editActiveTag"
        @delete="deleteActiveTag"
      />
    </div>
  </AppLayout>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { useCustomerTagsController } from '@/composables/customerTags/useCustomerTagsController'
import { useAuthStore } from '@/stores/auth'
import AppLayout from '@/components/ui/AppLayout.vue'
import LoadingSpinner from '@/components/ui/LoadingSpinner.vue'
import {
  TagsHeader,
  TagsStats,
  TagsToolbar,
  TagsList,
  TagFormModal,
  DeleteConfirmModal,
  BulkDeleteModal,
  TagConversationsModal
} from '@/components/customerTags'

// ==================== Controller & State ====================

// Initialize main controller
const auth = useAuthStore()
const controller = useCustomerTagsController()

// Extract state from controller
const {
  loading,
  tags,
  allTags,
  stats,
  showCreateModal,
  showEditModal,
  showDeleteModal,
  showBulkDeleteModal,
  showConversationsModal,
  deletingTag,
  conversationsTag,
  formData,
  predefinedColors,
  search,
  actions,
  selection,
  openCreateModal,
  openEditModal,
  openDeleteModal,
  openConversationsModal,
  openBulkDeleteModal,
  initialize,
  cleanup
} = controller

// ==================== Computed ====================

/**
 * Get Tag objects for selected IDs
 */
const selectedTagObjects = computed(() =>
  tags.value.filter((tag) => selection.selectedTags.value.includes(tag.id))
)

/**
 * Computed property for form modal visibility
 * Handles both create and edit modals
 */
const showFormModal = computed({
  get: () => showCreateModal.value || showEditModal.value,
  set: (value: boolean) => {
    if (!value) {
      showCreateModal.value = false
      showEditModal.value = false
    }
  }
})

const unusedTagNames = computed(() =>
  allTags.value.filter((tag) => !(tag.conversationCount || 0)).map((tag) => tag.name)
)

// Side panel on wide screens (> 1280px), modal below
const WIDE_QUERY = '(min-width: 1281px)'
const wideMql = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
  ? window.matchMedia(WIDE_QUERY)
  : null
const isWide = ref(wideMql?.matches ?? false)
const onWideChange = (event: { matches: boolean }) => {
  isWide.value = event.matches
  showConversationsModal.value = false
}
const panelVisible = computed(() => isWide.value && !!conversationsTag.value)

// The sheet never shows on wide screens, so its flag must not count as an open modal
watch(showConversationsModal, (open) => {
  if (open && isWide.value) { showConversationsModal.value = false }
})

// Keep the panel's tag in sync with the loaded list (mutated in place, hence deep):
// select the first used tag by default, and drop a tag that no longer exists.
watch(allTags, (list) => {
  const current = conversationsTag.value
  if (current) {
    conversationsTag.value = list.find((tag) => tag.id === current.id) ?? null
    return
  }
  if (!isWide.value) { return }
  const first = list.find((tag) => (tag.conversationCount || 0) > 0) ?? list[0]
  if (first) { conversationsTag.value = first }
}, { deep: true, immediate: true })

// ==================== Methods ====================

// A tile on the tag map opens that tag's customers (side panel on desktop, sheet below)
const openMapTag = (id: number) => {
  const tag = allTags.value.find((t) => t.id === id)
  if (tag) { openConversationsModal(tag) }
}

// Edit / delete from the detail panel or sheet (the sheet closes first on phones)
const editActiveTag = () => {
  const tag = conversationsTag.value
  if (!tag) { return }
  showConversationsModal.value = false
  openEditModal(tag)
}
const deleteActiveTag = () => {
  const tag = conversationsTag.value
  if (!tag) { return }
  showConversationsModal.value = false
  openDeleteModal(tag)
}

/**
 * Handle bulk delete confirmation
 */
const handleBulkDelete = async () => {
  await actions.executeBulkDelete(
    selection.selectedTags.value,
    selection.clearSelection,
    () => { showBulkDeleteModal.value = false }
  )
}

// ==================== Lifecycle ====================

// Initialize on mount
onMounted(async () => {
  wideMql?.addEventListener('change', onWideChange)
  await initialize()
})

// Cleanup on unmount
onUnmounted(() => {
  wideMql?.removeEventListener('change', onWideChange)
  cleanup()
})
</script>

<style scoped>
/* ==================== Page Layout ==================== */

/* ==================== Content Section ==================== */
.tags-layout {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 16px;
  align-items: stretch;
}

.tags-layout.has-panel {
  grid-template-columns: minmax(0, 8fr) minmax(0, 4fr);
}

.tags-panel {
  position: relative;
  min-width: 0;
  min-height: 420px;
  /* the panel starts level with the search box and runs as far as the list */
  margin-top: 0;
}

/* The panel is exactly as tall as the tag grid; a long list scrolls inside it */
.tags-panel :deep(.modal-overlay.is-inline) {
  position: absolute;
  inset: 0;
  display: block;
}

.tags-panel :deep(.is-inline .modal-container) {
  width: 100%;
  height: 100%;
  max-height: none;
}

.tags-content {
  display: grid;
  gap: 12px;
  align-content: start;
}

.tags-content :deep(.search-box) {
  max-width: none;
}

.tags-content :deep(.toolbar-section) {
  flex-wrap: nowrap;
}

.loading-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 56px 24px;
  text-align: center;
}

.loading-state p {
  margin: 12px 0 0;
  font-size: 13.5px;
  color: var(--ui-muted);
}

/* ==================== Responsive Design ==================== */
@media (max-width: 768px) {
}

/* Phone: the title and its action share one row (the shared head drops actions under the subtitle) */
@media (max-width: 768px) {
  .customer-tags :deep(.ui-page-head) {
    grid-template-columns: minmax(0, 1fr) auto;
    grid-template-areas:
      'title actions'
      'sub sub';
    align-items: center;
  }

  .customer-tags :deep(.ui-page-actions) {
    padding-top: 0;
    min-height: 0;
  }

  .customer-tags :deep(.ui-page-actions > .btn-primary) {
    flex: none;
  }
}
</style>
