<!--
  Inbound LINE / Shopee events that failed every retry. Renders nothing while there are none.
  An admin puts them back on the queue here; the stored copy expires after 30 days.
-->
<template>
  <section
    v-if="items.length > 0 || loadError"
    class="ui-card dl-card"
    aria-labelledby="dead-letter-title"
  >
    <header class="dl-head">
      <div class="dl-heading">
        <h3 id="dead-letter-title">
          處理失敗的客戶訊息
        </h3>
        <p v-if="loadError">
          無法載入，請稍後再試。
        </p>
        <p v-else>
          共 {{ total }} 則重試後仍失敗，對話裡可能看不到。內容保留 30 天。補回的訊息依原傳送時間排列（跨日，或之後已回覆、已讀、結案者列為新訊息），不會觸發自動回覆。
        </p>
      </div>
      <button
        v-if="loadError"
        type="button"
        class="btn btn-secondary btn-sm"
        @click="load"
      >
        重新載入
      </button>
      <button
        v-else-if="replayableIds.length > 1"
        type="button"
        class="btn btn-primary btn-sm"
        :disabled="busy"
        @click="replay(replayableIds)"
      >
        補回這 {{ replayableIds.length }} 則
      </button>
    </header>
    <ul
      v-if="items.length > 0"
      class="dl-list"
    >
      <li
        v-for="item in items"
        :key="item.id"
      >
        <div class="dl-text">
          <b>{{ item.customerName || (item.platform === 'line' ? 'LINE 客戶' : '蝦皮買家') }}</b>
          <span class="dl-preview">{{ item.preview }}</span>
          <span class="dl-time">{{ item.storedAt ? formatLastLogin(item.storedAt) : '時間不明' }}</span>
        </div>
        <button
          v-if="item.replayable"
          type="button"
          class="btn btn-secondary btn-sm"
          :disabled="busy"
          :aria-label="`補回對話：${item.customerName || item.preview}`"
          @click="replay([item.id])"
        >
          補回對話
        </button>
        <span
          v-else
          class="dl-time"
        >不需補回</span>
      </li>
    </ul>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { getDeadLetters, replayDeadLetters, type DeadLetterItem } from '@/api/channels'
import toast from '@/composables/useToast'
import { formatLastLogin } from '@/utils/team-tone'

const items = ref<DeadLetterItem[]>([])
const total = ref(0)
const loadError = ref(false)
const busy = ref(false)
const replayableIds = computed(() => items.value.filter(item => item.replayable).map(item => item.id))

async function load(): Promise<void> {
  try {
    const data = await getDeadLetters()
    items.value = data.items
    total.value = data.total
    loadError.value = false
  } catch {
    loadError.value = true
  }
}

async function replay(ids: string[]): Promise<void> {
  busy.value = true
  try {
    const { replayed, failed } = await replayDeadLetters(ids)
    // Removed here rather than reloaded: the server list can show a replayed event for another minute
    items.value = items.value.filter(item => !replayed.includes(item.id))
    total.value -= replayed.length
    if (replayed.length > 0) { toast.success(`已重新處理 ${replayed.length} 則訊息`, '幾秒後會出現在對話中；若再次失敗會重新通知。') }
    if (failed.length > 0) { toast.error(`${failed.length} 則無法補回`, '內容可能已補回或過期，請重新整理後再試。') }
    if (items.value.length === 0 && total.value > 0) { await load() }
  } catch {
    toast.error('補回失敗', '請稍後再試。')
  } finally {
    busy.value = false
  }
}

onMounted(load)
</script>

<style scoped>
.dl-card {
  display: grid;
  gap: 14px;
  padding: 20px 22px;
}
.dl-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px;
}
.dl-heading {
  flex: 1 1 260px;
}
.dl-heading h3 {
  margin: 0;
  color: var(--ui-red-ink);
  font-size: 17px;
}
.dl-heading p {
  margin: 4px 0 0;
  color: var(--ui-ink-2);
  font-size: 13.5px;
}
.dl-list {
  display: grid;
  max-height: 360px;
  gap: 12px;
  margin: 0;
  padding: 0;
  overflow-y: auto;
  list-style: none;
}
.dl-list li {
  display: flex;
  align-items: center;
  gap: 12px;
}
.dl-text {
  display: grid;
  min-width: 0;
  flex: 1;
  font-size: 14px;
}
.dl-preview {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.dl-time {
  color: var(--ui-muted);
  font-size: 13px;
}
@media (max-width: 768px) {
  .dl-card {
    padding: 16px;
  }
  .dl-card .btn {
    min-height: 44px;
  }
}
</style>
