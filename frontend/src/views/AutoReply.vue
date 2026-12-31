<template>
  <AppLayout>
    <div class="ui-page auto-reply-page ui-rise">
      <!-- Page Header -->
      <UiPageHead
        title="自動回覆"
        :subtitle="!loading && !loadFailed && headline ? headline : ''"
      >
        <template #actions>
          <button
            class="btn btn-secondary"
            :disabled="loading"
            aria-label="重新整理"
            @click="refresh"
          >
            <svg
              class="btn-ico"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="round"
              stroke-linejoin="round"
              aria-hidden="true"
            ><path d="M21 12a9 9 0 0 1-15.5 6.2L3 16M3 12a9 9 0 0 1 15.5-6.2L21 8M21 3v5h-5M3 21v-5h5" /></svg>
            重新整理
          </button>
          <button
            v-if="!loading && !loadFailed && activeTab === 'rules'"
            class="btn btn-primary"
            type="button"
            @click="ruleEditor.startCreate()"
          >
            <svg
              class="btn-ico"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2.4"
              stroke-linecap="round"
              aria-hidden="true"
            ><path d="M12 5v14M5 12h14" /></svg>
            新增規則
          </button>
        </template>
      </UiPageHead>

      <!-- Loading -->
      <div
        v-if="loading"
        class="loading-container"
      >
        <LoadingSpinner />
      </div>

      <!-- A failed load is not "no rules yet" -->
      <UiEmptyState
        v-else-if="loadFailed"
        class="ui-card"
        tone="red"
        title="無法載入自動回覆設定"
        description="請檢查網路連線後再試一次。"
      >
        <template #action>
          <button
            class="btn btn-secondary"
            type="button"
            @click="refresh"
          >
            重試
          </button>
        </template>
      </UiEmptyState>

      <template v-else>
        <!-- Stats -->
        <AutoReplyStats
          :active-rules="stats.activeRules"
          :total-rules="stats.totalRules"
          :today-replies="stats.todayReplies"
          :today-failed="stats.todayFailed"
          :yesterday-same-time="stats.yesterdaySameTime"
          :is-business-hours="stats.isBusinessHours"
          :business-hours="stats.businessHours"
          :success-rate="stats.successRate"
          :week-plan="weekPlan"
          @open-schedules="switchTab('schedules')"
        />

        <!-- Tabs -->
        <div class="tabs-container">
          <div
            class="ui-seg tabs-bar"
            role="tablist"
          >
            <button
              class="tab-button"
              role="tab"
              :aria-selected="activeTab === 'rules'"
              :class="{ active: activeTab === 'rules' }"
              @click="switchTab('rules')"
            >
              規則管理
              <span class="ui-seg-n tab-badge">{{ store.rules.length }}</span>
            </button>
            <button
              class="tab-button"
              role="tab"
              :aria-selected="activeTab === 'schedules'"
              :class="{ active: activeTab === 'schedules' }"
              @click="switchTab('schedules')"
            >
              營業時間
            </button>
            <button
              class="tab-button"
              role="tab"
              :aria-selected="activeTab === 'logs'"
              :class="{ active: activeTab === 'logs' }"
              @click="switchTab('logs')"
            >
              執行日誌
              <span class="ui-seg-n tab-badge">{{ store.logsPagination.total }}</span>
            </button>
          </div>

          <!-- Tab Content -->
          <div class="tab-content">
            <!-- Rules Tab: the list, and beside it a message tester and the newest triggers -->
            <div
              v-if="activeTab === 'rules'"
              class="rules-grid"
            >
              <RuleList
                :hits="ruleHits"
                :hits-window="store.logs.length"
                :rules="filteredRules"
                :expanded-rule-id="ruleEditor.expandedRuleId.value"
                :is-creating="ruleEditor.isCreating.value"
                :form-data="ruleEditor.formData"
                :saving="ruleEditor.saving.value"
                :search-query="searchQuery"
                :filter-trigger-type="filterTriggerType"
                @update:search-query="searchQuery = $event"
                @update:filter-trigger-type="filterTriggerType = $event"
                @start-create="ruleEditor.startCreate()"
                @expand-rule="ruleEditor.expandRule($event)"
                @toggle-active="handleToggleActive"
                @collapse="ruleEditor.collapseRule()"
                @save="handleSaveRule"
                @delete="handleDeleteRule"
                @add-condition="(type: string, value: string) => ruleEditor.addCondition(type as 'exact' | 'contains' | 'regex' | 'message_type', value)"
                @remove-condition="(index: number) => ruleEditor.removeCondition(index)"
                @add-action="(type: string) => ruleEditor.addAction(type as 'reply_text' | 'reply_image' | 'reply_flex')"
                @remove-action="(index: number) => ruleEditor.removeAction(index)"
                @update-action-content="(index: number, content: string) => ruleEditor.updateActionContent(index, content)"
                @update-field="handleUpdateField"
              />
              <RuleAside
                v-if="store.rules.length > 0"
                :rules="store.rules"
                :logs="store.logs"
                :is-business-hours="stats.isBusinessHours"
                @open-rule="openRule"
                @open-logs="switchTab('logs')"
              />
            </div>

            <!-- Schedules Tab -->
            <ScheduleGrid
              v-if="activeTab === 'schedules'"
              :rows="scheduleEditor.rows"
              :timezone="scheduleEditor.timezone.value"
              @toggle-day="scheduleEditor.toggleDay($event)"
              @update-time="(day, field, val) => scheduleEditor.updateTime(day, field, val)"
              @update-timezone="scheduleEditor.updateTimezone($event)"
            />

            <!-- Logs Tab -->
            <LogTable
              v-if="activeTab === 'logs'"
              :logs="store.logs"
              :rules="store.rules"
              :pagination="store.logsPagination"
              :filter-rule-id="filterRuleId"
              :filter-platform="filterPlatform"
              @update:filter-rule-id="filterRuleId = $event"
              @update:filter-platform="filterPlatform = $event"
              @page-change="loadLogsPage($event)"
            />
          </div>
        </div>
      </template>

      <!-- Delete Confirmation Dialog -->
      <ConfirmDialog
        v-if="showDeleteConfirm"
        type="danger"
        title="確定刪除此規則？"
        :message="deleteConfirmMessage"
        confirm-text="刪除"
        cancel-text="取消"
        @confirm="confirmDelete"
        @cancel="showDeleteConfirm = false"
        @close="showDeleteConfirm = false"
      />
    </div>
  </AppLayout>
</template>

<script setup lang="ts">
import UiPageHead from '@/components/ui/UiPageHead.vue'
import { ref, computed, onMounted, onUnmounted } from 'vue'
import AppLayout from '@/components/ui/AppLayout.vue'
import LoadingSpinner from '@/components/ui/LoadingSpinner.vue'
import UiEmptyState from '@/components/ui/UiEmptyState.vue'
import ConfirmDialog from '@/components/ui/ConfirmDialog.vue'
import AutoReplyStats, { type WeekPlan } from '@/components/auto-reply/AutoReplyStats.vue'
import RuleList from '@/components/auto-reply/RuleList.vue'
import RuleAside from '@/components/auto-reply/RuleAside.vue'
import ScheduleGrid from '@/components/auto-reply/ScheduleGrid.vue'
import LogTable from '@/components/auto-reply/LogTable.vue'
import { useAutoReplyController } from '@/composables/autoReply/useAutoReplyController'
import { useToast } from '@/composables/useToast'
import type { AutoReplyRule } from '@/api/autoReply'

const {
  loading,
  loadFailed,
  activeTab,
  searchQuery,
  filterTriggerType,
  filterRuleId,
  filterPlatform,
  filteredRules,
  stats,
  store,
  ruleEditor,
  scheduleEditor,
  initialize,
  cleanup,
  switchTab,
  loadLogsPage
} = useAutoReplyController()

const { showSuccess, showError } = useToast()

// One-line summary built from the server's stats (no invented numbers)
const headline = computed(() => {
  if (stats.value.totalRules === 0) { return '尚未建立規則，新增規則後客戶訊息會依優先序比對。' }
  const parts: string[] = []
  const hours = stats.value.businessHours
  if (hours?.hasSchedule) {
    parts.push(hours.isOpen ? '目前營業中' : '目前非營業時間')
  }
  parts.push(`${stats.value.totalRules} 條規則中 ${stats.value.activeRules} 條啟用`)
  const summary = `${parts.join('，')}。`
  const today = stats.value.todayReplies > 0 ? `今天已自動回覆 ${stats.value.todayReplies} 則，` : ''
  return `${summary}${today}優先序數字越小越先比對。`
})

// The week of opening windows plus "now" and today's reply times, all read in the team's timezone
const weekPlan = computed<WeekPlan | null>(() => {
  void stats.value
  if (store.schedules.length === 0) { return null }
  const tz = stats.value.businessHours?.timezone || store.schedules[0]?.timezone || 'Asia/Taipei'
  const fmt = (d: Date) => {
    try {
      const parts = new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'short', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(d)
      const get = (t: string) => parts.find(p => p.type === t)?.value ?? ''
      return {
        weekday: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(get('weekday')),
        minutes: Number(get('hour')) * 60 + Number(get('minute')),
        date: `${get('year')}-${get('month')}-${get('day')}`,
      }
    } catch {
      return { weekday: d.getDay(), minutes: d.getHours() * 60 + d.getMinutes(), date: d.toDateString() }
    }
  }
  const now = fmt(new Date())
  const toMin = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5))
  const days = [1, 2, 3, 4, 5, 6, 0].map((day) => {
    const row = store.schedules.find(sc => sc.dayOfWeek === day)
    return { day, open: !!row?.isActive, start: row ? toMin(row.startTime) : 0, end: row ? toMin(row.endTime) : 0 }
  })
  const replies = store.logs
    .map(log => fmt(new Date(log.created_at)))
    .filter(t => t.date === now.date)
    .map(t => t.minutes)
  return { days, today: now.weekday, now: now.minutes, replies }
})

// How often each rule fired in the newest logs; unknown while the log view is filtered or on a later page
const ruleHits = computed<Record<number, number> | null>(() => {
  if (filterRuleId.value || filterPlatform.value || store.logsPagination.page > 1 || store.logs.length === 0) { return null }
  const map: Record<number, number> = {}
  for (const log of store.logs) {
    if (log.rule_id !== null) { map[log.rule_id] = (map[log.rule_id] ?? 0) + 1 }
  }
  return map
})

function openRule(id: number) {
  const rule = store.rules.find(r => r.id === id)
  if (rule) { ruleEditor.expandRule(rule) }
}

async function refresh() {
  await initialize()
}

async function handleSaveRule() {
  // Capture before saveRule() collapses the editor (resets isCreating and the form)
  const wasCreating = ruleEditor.isCreating.value
  const name = ruleEditor.formData.name
  const success = await ruleEditor.saveRule()
  if (success) {
    showSuccess(wasCreating ? '規則已建立' : '規則已更新')
  } else if (success === false) {
    showError('儲存規則失敗', name.trim() ? `規則「${name}」未儲存，請稍後再試` : '請稍後再試')
  }
}

async function handleToggleActive(rule: AutoReplyRule) {
  if (await ruleEditor.toggleRuleActive(rule) === false) {
    showError('切換規則失敗', `規則「${rule.name}」的啟用狀態未變更，請稍後再試`)
  }
}

// Delete confirmation state
const showDeleteConfirm = ref(false)

const deleteConfirmMessage = computed(() => {
  const ruleId = ruleEditor.expandedRuleId.value
  const rule = store.rules.find(r => r.id === ruleId)
  return rule
    ? `規則「${rule.name}」刪除後無法復原，確定要繼續嗎？`
    : '此操作無法復原，確定要刪除嗎？'
})

function handleDeleteRule() {
  showDeleteConfirm.value = true
}

async function confirmDelete() {
  const ruleId = ruleEditor.expandedRuleId.value
  if (!ruleId) { return }
  const name = store.rules.find(r => r.id === ruleId)?.name
  showDeleteConfirm.value = false
  if (await ruleEditor.removeRule(ruleId)) {
    showSuccess('規則已刪除')
  } else {
    showError('刪除規則失敗', name ? `規則「${name}」未刪除，請稍後再試` : '請稍後再試')
  }
}

function handleUpdateField(field: string, value: unknown) {
  const fd = ruleEditor.formData as Record<string, unknown>
  fd[field] = value
}

onMounted(() => initialize())
onUnmounted(() => cleanup())
</script>

<style scoped>
.btn-ico {
  width: 15px;
  height: 15px;
  flex: none;
}

.loading-container {
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 300px;
}

.tabs-container {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.tabs-bar > button {
  min-height: 40px;
  font-size: 14px;
}

.tabs-bar {
  align-self: flex-start;
  max-width: 100%;
  overflow-x: auto;
}

.tab-content {
  min-height: 200px;
}

.rules-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 340px;
  gap: 16px;
  align-items: stretch;
}

@media (max-width: 1280px) {
  .rules-grid {
    grid-template-columns: minmax(0, 1fr);
  }

  /* the tester sits above the rules it tries, not under a long list */
  .rules-grid > :deep(.rule-aside) {
    order: -1;
  }
}

@media (max-width: 768px) {

  .tabs-bar {
    align-self: stretch;
  }

  .tabs-bar > button {
    flex: 1;
    gap: 4px;
    justify-content: center;
    min-height: 44px;
    padding: 0 6px;
    white-space: nowrap;
  }
}

/* Phone: the title and its action share one row (the shared head drops actions under the subtitle) */
@media (max-width: 768px) {
  /* the phone header keeps one action: refresh is a desktop control (the lists reload on every visit) */
  .auto-reply-page :deep(.ui-page-actions > .btn-secondary) {
    display: none;
  }

  .auto-reply-page :deep(.ui-page-head) {
    grid-template-columns: minmax(0, 1fr) auto;
    grid-template-areas:
      'title actions'
      'sub sub';
    align-items: center;
  }

  .auto-reply-page :deep(.ui-page-actions) {
    padding-top: 0;
    min-height: 0;
  }

  .auto-reply-page :deep(.ui-page-actions > .btn-primary) {
    flex: none;
  }
}
</style>
