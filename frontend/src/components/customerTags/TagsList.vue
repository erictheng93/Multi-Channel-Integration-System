<template>
  <div class="tags-section">
    <!-- Empty State -->
    <UiEmptyState
      v-if="tags.length === 0 && !loading"
      class="ui-card"
      :title="isSearching ? '找不到符合的標籤' : '暫無標籤'"
      :description="readOnly ? '' : isSearching ? '換個關鍵字，或直接新增這個標籤。' : '點擊「新增標籤」開始創建您的第一個標籤'"
    >
      <template #icon>
        <TagIcon />
      </template>
    </UiEmptyState>

    <!-- Tags Grid (paginated) -->
    <template v-else>
      <h2 class="ui-group-label">
        {{ isSearching ? '搜尋結果' : '全部標籤' }}
        <span class="count">{{ tags.length }}</span>
        <span
          class="ui-seg sort-seg"
          role="group"
          aria-label="排序"
        >
          <button
            type="button"
            :aria-pressed="sort === 'default'"
            @click="sort = 'default'"
          >預設</button>
          <button
            type="button"
            :aria-pressed="sort === 'count'"
            @click="sort = 'count'"
          >對話數</button>
        </span>
      </h2>
      <div class="ui-group tags-grid">
        <TagCard
          v-for="tag in paginatedTags"
          :key="tag.id"
          :tag="tag"
          :read-only="readOnly"
          :is-selected="isSelected(tag.id)"
          :is-active="activeTagId === tag.id"
          :max-count="maxCount"
          @select="$emit('select-tag', tag.id)"
          @edit="$emit('edit-tag', tag)"
          @delete="$emit('delete-tag', tag)"
          @view-conversations="$emit('view-conversations', tag)"
        />
      </div>

      <!-- Pagination Controls -->
      <PaginationControls
        v-if="paginationInfo.totalPages > 1"
        :pagination="paginationInfo"
        :visible-pages="pagination.pageRange.value"
        @change-page="pagination.setPage"
      />
    </template>
  </div>
</template>


<script setup lang="ts">
import UiEmptyState from '@/components/ui/UiEmptyState.vue'
import { computed, ref, watch } from 'vue'
import { TagIcon } from '@/components/icons'
import TagCard from './TagCard.vue'
import PaginationControls from '@/components/ui/PaginationControls.vue'
import { usePagination } from '@/composables/usePagination'
import type { Tag } from '@/types/tag'

const props = defineProps<{
  readOnly?: boolean
  tags: Tag[]
  loading: boolean
  isSelected: (_id: number) => boolean
  activeTagId?: number | null
  isSearching?: boolean
}>()

defineEmits<{
  'select-tag': [id: number]
  'edit-tag': [tag: Tag]
  'delete-tag': [tag: Tag]
  'view-conversations': [tag: Tag]
}>()

const PAGE_SIZE = 24

const maxCount = computed(() => props.tags.reduce((m, t) => Math.max(m, t.conversationCount || 0), 0))

// Pagination
const pagination = usePagination({ limit: PAGE_SIZE, total: props.tags.length })

const sort = ref<'default' | 'count'>('default')

const sortedTags = computed(() =>
  sort.value === 'count'
    ? [...props.tags].sort((a, b) => (b.conversationCount || 0) - (a.conversationCount || 0))
    : props.tags
)

const paginatedTags = computed(() => {
  return pagination.paginateData(sortedTags.value)
})

const paginationInfo = computed(() => ({
  page: pagination.currentPage.value,
  pageSize: pagination.pageSize.value,
  total: pagination.total.value,
  totalPages: pagination.totalPages.value,
  hasNext: pagination.hasNext.value,
  hasPrev: pagination.hasPrev.value,
}))

// Sync total + reset page when tags change (e.g. search filter, data refresh)
watch(
  () => props.tags.length,
  (newLength) => {
    pagination.setTotal(newLength)
    pagination.setPage(1)
  }
)
</script>

<style scoped>
.tags-section {
  min-height: 120px;
}

.tags-grid {
  display: flex;
  flex-direction: column;
  padding: 6px 0;
}

.sort-seg {
  margin: -7px 0 -7px auto;
}

.ui-group-label .count {
  min-width: 20px;
  padding: 0 7px;
  border-radius: 999px;
  background: var(--section-hue-soft);
  font-size: 13px;
  font-weight: 600;
  line-height: 20px;
  text-align: center;
  color: var(--section-ink);
  font-variant-numeric: tabular-nums;
}
</style>
