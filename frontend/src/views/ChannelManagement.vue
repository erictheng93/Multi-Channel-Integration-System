<template>
  <AppLayout>
    <div class="ui-page rl-page channel-management ui-rise">
      <!-- Page Header -->
      <UiPageHead
        title="頻道"
        :subtitle="!isLoading && channels.length > 0 ? channelSummary : ''"
      >
        <template #actions>
          <button
            type="button"
            class="btn btn-secondary btn-sm"
            :disabled="isLoading"
            @click="refreshChannels"
          >
            <svg
              class="head-ico"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="round"
              stroke-linejoin="round"
              aria-hidden="true"
            ><path d="M21 12a9 9 0 0 1-15.5 6.2L3 16M3 12a9 9 0 0 1 15.5-6.2L21 8M21 3v5h-5M3 21v-5h5" /></svg>重新整理
          </button>
          <button
            type="button"
            class="btn btn-primary"
            @click="openAddChannelDialog"
          >
            <svg
              class="head-ico"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="round"
              stroke-linejoin="round"
              aria-hidden="true"
            ><path d="M12 5v14M5 12h14" /></svg>新增頻道
          </button>
        </template>
      </UiPageHead>

      <DeadLetterCard />

      <!-- Platform Filter -->
      <div class="toolbar">
        <div
          class="ui-seg"
          role="group"
          aria-label="依平台篩選"
        >
          <button
            type="button"
            :aria-pressed="selectedPlatform === null"
            @click="filterByPlatform(null)"
          >
            全部 <span class="ui-seg-n">{{ channels.length }}</span>
          </button>
          <button
            v-for="p in visiblePlatformFilters"
            :key="p.id"
            type="button"
            :aria-pressed="selectedPlatform === p.id"
            @click="filterByPlatform(p.id)"
          >
            {{ p.label }} <span class="ui-seg-n">{{ getChannelCount(p.id) }}</span>
          </button>
        </div>
        <p
          v-if="volumeMax > 0"
          class="scale-note"
        >
          各頻道長條同一比例，滿格 = {{ formatCount(volumeMax) }} 則
        </p>
      </div>

      <!-- LINE runs on the server's Worker secrets: read-only status, changed by an engineer -->
      <section
        v-if="!selectedPlatform || selectedPlatform === 'line'"
        class="ui-card chcard"
        aria-labelledby="sys-line-title"
      >
        <header class="chhead">
          <div class="tile tile-line">
            <svg
              viewBox="0 0 24 24"
              aria-hidden="true"
            ><path d="M12 3C6.5 3 2 6.6 2 11c0 2.5 1.4 4.7 3.7 6.2L5 21l4.1-2.3c.9.2 1.9.3 2.9.3 5.5 0 10-3.6 10-8s-4.5-8-10-8Z" /></svg>
          </div>
          <div class="chname">
            <div class="chtitle">
              <h3 id="sys-line-title">
                LINE 官方帳號（系統預設）
              </h3>
              <span
                class="ui-pill"
                :class="lineStatusTone"
              >{{ lineStatusLabel }}</span>
            </div>
            <span class="chkind">使用伺服器設定（Worker secrets），由工程師調整，無法在此頁修改。</span>
          </div>
          <div class="chtools">
            <button
              type="button"
              class="btn btn-secondary btn-sm"
              :disabled="runtimeLoading"
              @click="loadRuntimeStatus"
            >
              重新檢查
            </button>
          </div>
        </header>
        <div class="meta">
          <div
            v-if="runtimeStatus?.line.ok"
            class="meta-row"
          >
            <span class="k">帳號</span>
            <span class="v">{{ runtimeStatus.line.botName }}<template v-if="runtimeStatus.line.basicId"> · {{ runtimeStatus.line.basicId }}</template></span>
          </div>
          <p
            v-else-if="runtimeStatus?.line.configured && runtimeStatus.line.error"
            class="sys-alert"
            role="alert"
          >
            {{ runtimeStatus.line.error }}
          </p>
          <p
            v-else-if="runtimeError"
            class="sys-alert"
            role="alert"
          >
            {{ runtimeError }}
          </p>
          <p class="sys-note">
            Facebook：未設定
          </p>
        </div>
      </section>

      <!-- Loading State -->
      <UiEmptyState
        v-if="isLoading"
        class="ui-card"
        role="status"
        description="載入頻道資料中..."
      />

      <!-- Error State -->
      <div
        v-else-if="loadFailed"
        class="ui-card ui-empty"
        role="alert"
      >
        <h3>無法載入頻道</h3>
        <p>請檢查網路連線後再試一次。</p>
        <button
          type="button"
          class="btn btn-secondary btn-sm"
          @click="refreshChannels"
        >
          重新載入
        </button>
      </div>

      <!-- Empty State -->
      <UiEmptyState
        v-else-if="filteredChannels.length === 0"
        class="ui-card"
        :title="selectedPlatform ? `尚未設定 ${selectedPlatformLabel} 頻道` : '尚未設定任何頻道'"
        :description="!selectedPlatform ? '點擊右上角「新增頻道」開始設定您的第一個通訊平台。' : selectedPlatform === 'shopee' ? '此平台還沒有頻道，新增後客戶訊息才會進到系統。' : '這裡目前只能新增蝦皮頻道。'"
      >
        <template #icon>
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="1.8"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
          ><path d="M4.9 19.1a10 10 0 0 1 0-14.2M19.1 4.9a10 10 0 0 1 0 14.2M8 16a5.5 5.5 0 0 1 0-8M16 8a5.5 5.5 0 0 1 0 8" /><circle
            cx="12"
            cy="12"
            r="1.5"
          /></svg>
        </template>
        <!-- 新增頻道 only offers 蝦皮 (LINE runs on server settings; Facebook/WhatsApp are not wired) -->
        <template
          v-if="selectedPlatform === 'shopee'"
          #action
        >
          <button
            type="button"
            class="btn btn-secondary"
            @click="openAddChannelDialog"
          >
            新增頻道
          </button>
        </template>
      </UiEmptyState>

      <!-- Channel List -->
      <div
        v-else
        class="chgrid"
      >
        <article
          v-for="channel in filteredChannels"
          :key="channel.id"
          class="ui-card chcard"
          :class="{ off: !channel.isActive }"
        >
          <!-- Head: who it is and its state | its controls -->
          <header class="chhead">
            <div
              class="tile"
              :class="`tile-${channel.platform}`"
            >
              <svg
                v-if="channel.platform === 'facebook'"
                viewBox="0 0 24 24"
                aria-hidden="true"
              ><path d="M12 2C6.4 2 2 6.1 2 11.7c0 2.9 1.2 5.4 3.2 7.2V22l3-1.6c1.2.3 2.4.5 3.8.5 5.6 0 10-4.1 10-9.7S17.6 2 12 2Zm1 12.4-2.6-2.7-5 2.7 5.5-5.8 2.6 2.7 4.9-2.7Z" /></svg>
              <svg
                v-else-if="channel.platform === 'shopee'"
                class="bag"
                viewBox="0 0 24 24"
                aria-hidden="true"
              ><path :d="channelGlyph('shopee')?.path" /></svg>
              <svg
                v-else
                viewBox="0 0 24 24"
                aria-hidden="true"
              ><path d="M12 3C6.5 3 2 6.6 2 11c0 2.5 1.4 4.7 3.7 6.2L5 21l4.1-2.3c.9.2 1.9.3 2.9.3 5.5 0 10-3.6 10-8s-4.5-8-10-8Z" /></svg>
            </div>
            <div class="chname">
              <div class="chtitle">
                <b>{{ channelHeading(channel) }}</b>
                <!-- Shopee is verified by OAuth, not by the credential check: show its authorization status instead -->
                <span
                  v-if="channel.platform === 'shopee'"
                  class="ui-pill"
                  :class="`ui-pill-${SHOPEE_AUTH_TONES[shopeeInfo(channel).status]}`"
                >{{ shopeeInfo(channel).statusLabel }}</span>
                <span
                  v-else
                  class="ui-pill"
                  :class="channel.isVerified ? 'ui-pill-green' : 'ui-pill-orange'"
                >{{ busy.get(channel.id) === 'verify' ? '驗證中...' : busy.get(channel.id) === 'delete' ? '刪除中...' : channel.isVerified ? '已驗證' : '未驗證' }}</span>
              </div>
              <span class="chkind">{{ isUnnamed(channel) ? '尚未命名' : PLATFORM_KIND[channel.platform] }}</span>
            </div>
            <div class="chtools">
              <button
                v-if="channel.platform === 'shopee' && shopeeInfo(channel).needsReauth"
                type="button"
                class="btn btn-secondary btn-sm"
                :disabled="shopeeBusy"
                @click="authorizeShopee(channel.teamId)"
              >
                重新授權
              </button>
              <label class="toggle">
                <button
                  type="button"
                  class="ui-switch"
                  role="switch"
                  :aria-checked="channel.isActive"
                  :aria-label="channel.isActive ? '停用頻道' : '啟用頻道'"
                  :disabled="busy.has(channel.id)"
                  @click.stop="toggleChannelStatus(channel)"
                />
                <span>{{ channel.isActive ? '啟用中' : '已停用' }}</span>
              </label>
              <div class="more">
                <button
                  type="button"
                  class="more-btn"
                  aria-label="更多選項"
                  aria-haspopup="menu"
                  :aria-expanded="activeDropdown === channel.id"
                  @click.stop="toggleDropdown(channel.id)"
                >
                  <svg
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="2.4"
                    stroke-linecap="round"
                    aria-hidden="true"
                  ><circle
                    cx="12"
                    cy="5"
                    r="1"
                  /><circle
                    cx="12"
                    cy="12"
                    r="1"
                  /><circle
                    cx="12"
                    cy="19"
                    r="1"
                  /></svg>
                </button>

                <div
                  v-if="activeDropdown === channel.id"
                  class="menu"
                  role="menu"
                  @click.stop
                >
                  <button
                    role="menuitem"
                    @click="viewChannelDetails(channel)"
                  >
                    查看詳情
                  </button>
                  <template v-if="channel.platform !== 'shopee'">
                    <button
                      role="menuitem"
                      @click="copyWebhookUrl(channel)"
                    >
                      複製 Webhook URL
                    </button>
                    <button
                      role="menuitem"
                      :disabled="busy.has(channel.id)"
                      @click="verifyChannel(channel)"
                    >
                      驗證配置
                    </button>
                  </template>
                  <button
                    role="menuitem"
                    @click="viewStats(channel)"
                  >
                    查看統計
                  </button>
                  <button
                    v-if="channel.platform !== 'shopee'"
                    role="menuitem"
                    @click="editChannel(channel)"
                  >
                    {{ isUnnamed(channel) ? '命名此頻道' : '編輯配置' }}
                  </button>
                  <button
                    role="menuitem"
                    class="danger"
                    :disabled="busy.has(channel.id)"
                    @click="deleteChannel(channel)"
                  >
                    刪除頻道
                  </button>
                </div>
              </div>
            </div>
          </header>

          <!-- Body: identifiers | this channel's 24 h numbers (a disabled channel shows only its identifiers) -->
          <div class="chbody">
            <div class="meta">
              <div class="meta-row">
                <span class="k">{{ idLabel(channel.platform) }}</span>
                <span class="v mono">{{ getChannelId(channel) }}</span>
              </div>
              <div class="meta-row">
                <span class="k">說明</span>
                <span
                  class="v"
                  :class="{ none: !channelDescription(channel) }"
                >{{ channelDescription(channel) || '尚未填寫' }}</span>
              </div>
              <template v-if="channel.platform === 'shopee'">
                <div
                  v-if="shopeeInfo(channel).shopName && shopeeInfo(channel).shopName !== channelHeading(channel)"
                  class="meta-row"
                >
                  <span class="k">商店</span>
                  <span class="v">{{ shopeeInfo(channel).shopName }}</span>
                </div>
                <div class="meta-row">
                  <span class="k">環境</span>
                  <span class="v">{{ shopeeInfo(channel).env }}</span>
                </div>
              </template>
            </div>

            <div
              v-if="channel.isActive"
              class="chvol"
            >
              <template v-if="volumeOf(channel)">
                <div class="vrow">
                  <span class="vl">客戶來訊</span>
                  <span class="vt"><i
                    class="vb is-in"
                    :style="{ width: volumeWidth(volumeOf(channel)!.inN) }"
                  /></span>
                  <b class="vn">{{ formatCount(volumeOf(channel)!.inN) }}</b>
                </div>
                <div class="vrow">
                  <span class="vl">客服發送</span>
                  <span class="vt"><i
                    class="vb is-out"
                    :style="{ width: volumeWidth(volumeOf(channel)!.outN) }"
                  /></span>
                  <b class="vn">{{ formatCount(volumeOf(channel)!.outN) }}</b>
                </div>
                <p class="vnote">
                  近 24 小時 · 累計 {{ formatCount(volumeOf(channel)!.inTotal) }} 來 / {{ formatCount(volumeOf(channel)!.outTotal) }} 發 · {{ volumeOf(channel)!.lastAt }}
                </p>
              </template>
              <p
                v-else
                class="vnote"
              >
                暫時無法取得訊息量
              </p>
            </div>
          </div>

          <!-- Foot: webhook state as one full-width strip -->
          <div
            v-if="problemIds.has(channel.id)"
            class="chwarn"
            role="alert"
          >
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="round"
              stroke-linejoin="round"
              aria-hidden="true"
            ><path d="M12 3 2 20h20Z" /><path d="M12 10v4M12 17h.01" /></svg>
            <p class="chwarn-text">
              <b>Webhook 需注意</b>{{ webhookProblems(channel).join(' ') }}
            </p>
            <button
              type="button"
              class="btn btn-secondary btn-sm"
              :disabled="busy.has(channel.id)"
              @click="verifyChannel(channel)"
            >
              {{ busy.get(channel.id) === 'verify' ? '驗證中...' : '重新驗證' }}
            </button>
          </div>

          <div
            v-else-if="channel.isActive"
            class="chwarn is-ok"
          >
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2.2"
              stroke-linecap="round"
              stroke-linejoin="round"
              aria-hidden="true"
            ><path d="M5 12.5 10 17.5 19 7" /></svg>
            <p class="chwarn-text">
              <b>Webhook 無異常</b>近 24 小時沒有處理失敗或簽章被拒的紀錄。
            </p>
          </div>

          <div
            v-else
            class="chwarn is-idle"
          >
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="round"
              stroke-linejoin="round"
              aria-hidden="true"
            ><circle
              cx="12"
              cy="12"
              r="9"
            /><path d="M9.5 9.5v5M14.5 9.5v5" /></svg>
            <p class="chwarn-text">
              <b>頻道已停用</b>目前不接收也不處理這個頻道的訊息，啟用後才會檢查 Webhook。
            </p>
          </div>
        </article>
      </div>

      <!-- Channel Config Dialog -->
      <ChannelConfigDialog
        :show="showConfigDialog"
        :channel="selectedChannel"
        @update:show="showConfigDialog = $event"
        @close="closeConfigDialog"
        @success="handleChannelCreated"
        @verified="markVerified"
      />

      <ChannelDetailsModal
        :show="showDetailsModal"
        :channel="selectedChannel"
        @update:show="showDetailsModal = $event"
        @close="showDetailsModal = false"
        @copy-webhook-url="copyWebhookUrl"
      />
    </div>
  </AppLayout>
</template>

<script setup lang="ts">
import UiEmptyState from '@/components/ui/UiEmptyState.vue'
import UiPageHead from '@/components/ui/UiPageHead.vue'
import { computed } from 'vue'
import AppLayout from '@/components/ui/AppLayout.vue'
import ChannelConfigDialog from '@/components/channels/ChannelConfigDialog.vue'
import ChannelDetailsModal from '@/components/channels/ChannelDetailsModal.vue'
import DeadLetterCard from '@/components/channels/DeadLetterCard.vue'
import { formatLastLogin } from '@/utils/team-tone'
import { useChannelManagement } from '@/composables/useChannelManagement'
import { SHOPEE_AUTH_TONES, shopeeInfo, shopeeRedirectNotice, startShopeeAuthorization } from '@/composables/useShopeeChannel'
import { channelGlyph } from '@/composables/conversation/useConversationRowMeta'
import { getRuntimeIntegrationStatus, type RuntimeIntegrationStatus } from '@/api/channels'
import toast from '@/composables/useToast'
import { onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import type { ChannelIntegration, ChannelPlatform } from '@/api/channels'

const {
  activeDropdown,
  busy,
  channels,
  closeConfigDialog,
  copyWebhookUrl,
  deleteChannel,
  editChannel,
  filterByPlatform,
  filteredChannels,
  getChannelCount,
  getChannelId,
  getPlatformName,
  handleChannelCreated,
  isLoading,
  loadFailed,
  markVerified,
  openAddChannelDialog,
  refreshChannels,
  selectedChannel,
  selectedPlatform,
  showConfigDialog,
  showDetailsModal,
  toggleChannelStatus,
  toggleDropdown,
  verifyChannel,
  viewChannelDetails,
  viewStats
} = useChannelManagement()

const PLATFORM_KIND: Record<ChannelPlatform, string> = {
  line: 'LINE 官方帳號',
  facebook: 'Facebook 粉絲專頁',
  whatsapp: 'WhatsApp Business',
  shopee: '蝦皮購物商店'
}

const PLATFORM_FILTERS: Array<{ id: ChannelPlatform; label: string }> = [
  { id: 'line', label: 'LINE' },
  { id: 'facebook', label: 'Facebook' },
  { id: 'whatsapp', label: 'WhatsApp' },
  { id: 'shopee', label: '蝦皮' }
]

/** A platform with no channel is not a tab (an empty WhatsApp tab read as an unavailable feature) */
const visiblePlatformFilters = computed(() =>
  PLATFORM_FILTERS.filter(p => getChannelCount(p.id) > 0 || selectedPlatform.value === p.id))

const route = useRoute()
const router = useRouter()
const shopeeBusy = ref(false)

const runtimeStatus = ref<RuntimeIntegrationStatus | null>(null)
const runtimeLoading = ref(false)
const runtimeError = ref('')
async function loadRuntimeStatus(): Promise<void> {
  runtimeLoading.value = true
  runtimeError.value = ''
  try {
    runtimeStatus.value = await getRuntimeIntegrationStatus()
  } catch (error) {
    runtimeStatus.value = null
    runtimeError.value = error instanceof Error ? error.message : '無法取得系統連線狀態'
  } finally {
    runtimeLoading.value = false
  }
}
const lineStatusLabel = computed(() => {
  const line = runtimeStatus.value?.line
  if (!line) { return runtimeError.value ? '無法檢查' : '檢查中' }
  if (!line.configured) { return '未設定' }
  return line.ok ? '連線正常' : '連線異常'
})
const lineStatusTone = computed(() => {
  const line = runtimeStatus.value?.line
  if (line?.configured) { return line.ok ? 'ui-pill-green' : 'ui-pill-red' }
  return 'ui-pill-orange'
})

async function authorizeShopee(teamId: number): Promise<void> {
  shopeeBusy.value = true
  try {
    await startShopeeAuthorization(teamId)
  } catch (error) {
    shopeeBusy.value = false
    toast.error('無法前往蝦皮授權', error instanceof Error ? error.message : undefined)
  }
}

// Shopee redirects back to /channels?shopee=connected|error&reason=...: tell the admin, then clean the URL
onMounted(() => {
  void loadRuntimeStatus()
  const notice = shopeeRedirectNotice(route.query)
  if (!notice) { return }
  if (notice.type === 'success') { toast.success(notice.title) } else { toast.error(notice.title, notice.description) }
  const { shopee: _s, reason: _r, ...rest } = route.query
  void router.replace({ query: rest })
})

const problemIds = computed(() => new Set(problemChannels.value.map(c => c.id)))

/** Display name: configMetadata.name, or for Shopee the shop name from the authorization (its card has no edit form). */
function channelName(channel: ChannelIntegration): string {
  const name = channel.configMetadata?.name
  if (typeof name === 'string' && name.trim()) { return name.trim() }
  return channel.platform === 'shopee' ? shopeeInfo(channel).shopName : ''
}

function channelTitle(channel: ChannelIntegration): string {
  return channelName(channel) || `${PLATFORM_KIND[channel.platform]}（未命名）`
}

function isUnnamed(channel: ChannelIntegration): boolean {
  return !channelName(channel)
}

/** Card heading: the display name, or the plain platform name when none was given (a prompt offers to name it) */
function channelHeading(channel: ChannelIntegration): string {
  return isUnnamed(channel) ? PLATFORM_KIND[channel.platform] : channelTitle(channel)
}

function channelDescription(channel: ChannelIntegration): string {
  const description = channel.configMetadata?.description
  return typeof description === 'string' ? description : ''
}

function idLabel(platform: ChannelPlatform): string {
  if (platform === 'facebook') { return 'Page ID' }
  if (platform === 'whatsapp') { return '電話號碼' }
  if (platform === 'shopee') { return '店鋪 ID' }
  return 'Channel ID'
}

const number = new Intl.NumberFormat('zh-TW')
function formatCount(value: number): string {
  return number.format(value)
}

/** Webhook failure records (KV alerts, 7-day retention). Failures only: no records means no failures were recorded, not proof of liveness. */
function webhookProblems(channel: ChannelIntegration): string[] {
  const health = channel.webhookHealth
  if (!health) { return [] }
  const problems: string[] = []
  if (health.processingFailures24h > 0) {
    const last = health.lastProcessingFailureAt ? `，最近一次 ${formatLastLogin(health.lastProcessingFailureAt)}` : ''
    problems.push(`近 24 小時 ${health.processingFailures24h} 次處理失敗${last}。`)
  }
  if (health.signatureFailureMinutes24h > 0) {
    problems.push(`${health.signatureFailureMinutes24h} 個時段簽章被拒，請確認 Channel Secret。`)
  }
  return problems
}

function hasWebhookProblem(channel: ChannelIntegration): boolean {
  return webhookProblems(channel).length > 0
}

const problemChannels = computed(() => channels.value.filter(hasWebhookProblem))

/** One row per channel for the balance board: the same real counters the lead totals use (disabled channels are listed, not charted) */
interface ChannelVolume {
  inN: number
  outN: number
  inTotal: number
  outTotal: number
  lastAt: string
}

/** Last-24h counters per active channel; a disabled or unreporting channel has none (never a made-up zero) */
const volumes = computed(() => {
  const map = new Map<number, ChannelVolume>()
  for (const c of channels.value) {
    const act = c.isActive ? c.activity : undefined
    if (!act) { continue }
    map.set(c.id, {
      inN: act.customerMessages24h ?? 0,
      outN: act.agentMessages24h ?? 0,
      inTotal: act.customerMessagesTotal ?? 0,
      outTotal: act.agentMessagesTotal ?? 0,
      lastAt: `最後活動 ${act.lastActivityAt ? formatLastLogin(act.lastActivityAt) : '尚無活動'}`
    })
  }
  return map
})
const volumeOf = (channel: ChannelIntegration): ChannelVolume | undefined => volumes.value.get(channel.id)

/** One scale for every bar: the biggest single side among the channels */
const volumeMax = computed(() => Math.max(0, ...[...volumes.value.values()].flatMap(v => [v.inN, v.outN])))
const volumeWidth = (n: number): string => (n === 0 || volumeMax.value === 0 ? '0%' : `${Math.max(3, Math.round((n / volumeMax.value) * 100))}%`)

/** The webhook problem has its own strip on each card, so the head only counts channels */
const channelSummary = computed(() => {
  const total = channels.value.length
  const active = channels.value.filter(c => c.isActive).length
  return `${total} 個頻道，${active} 個啟用中。`
})

const selectedPlatformLabel = computed(() =>
  selectedPlatform.value ? getPlatformName(selectedPlatform.value) : ''
)
</script>

<style scoped>
.head-ico {
  width: 16px;
  height: 16px;
}

.toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px;
}
.toolbar .ui-seg {
  max-width: 100%;
  overflow-x: auto;
  scrollbar-width: none;
}
.scale-note {
  margin: 0 0 0 auto;
  font-size: 13px;
  color: var(--ui-ink-2);
}

/* One card per row, every card (system LINE included) built the same way: head, body, webhook strip */
.chgrid {
  display: grid;
  gap: 16px;
}
.chcard {
  display: grid;
  gap: 16px;
  padding: 20px 22px;
}
/* Disabled channel: muted text, not opacity (opacity drops text below WCAG AA contrast) */
.chcard.off .chname,
.chcard.off .meta,
.chcard.off .toggle {
  color: var(--ui-muted);
}

.chhead {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px 14px;
}
.tile {
  display: grid;
  flex: none;
  place-items: center;
  width: 44px;
  height: 44px;
  border-radius: 13px;
}
.tile svg {
  width: 24px;
  height: 24px;
  fill: #fff;
}
.tile svg.bag {
  fill-rule: evenodd;
}
.tile-line {
  background: var(--ui-line);
}
.tile-facebook {
  background: var(--ui-messenger);
}
.tile-shopee {
  background: var(--ui-shopee);
}
.tile-whatsapp {
  background: var(--ui-faint);
}
.chname {
  display: grid;
  gap: 2px;
  min-width: 0;
  flex: 1 1 240px;
}
.chtitle {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 10px;
  min-width: 0;
}
.chtitle b,
.chtitle h3 {
  min-width: 0;
  margin: 0;
  overflow: hidden;
  font: 600 17px / 1.3 var(--ui-font-display);
  letter-spacing: -0.01em;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.chkind {
  font-size: 13px;
  color: var(--ui-muted);
}
.chtools {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-left: auto;
}
.toggle {
  display: inline-flex;
  gap: 10px;
  align-items: center;
  font-size: 13.5px;
  font-weight: 500;
  color: var(--ui-ink-2);
  white-space: nowrap;
}
.more {
  position: relative;
}
.more-btn {
  display: grid;
  width: 40px;
  height: 40px;
  place-items: center;
  border: 0;
  border-radius: 10px;
  background: transparent;
  color: var(--ui-ink-2);
  cursor: pointer;
  transition: background var(--ui-dur) var(--ui-ease);
}
.more-btn:hover {
  background: var(--ui-fill);
}
.more-btn svg {
  width: 18px;
  height: 18px;
}
.menu {
  position: absolute;
  top: 100%;
  right: 0;
  z-index: 10;
  min-width: 168px;
  margin-top: 6px;
  padding: 6px;
  border-radius: var(--ui-r-inner);
  background: var(--ui-surface);
  box-shadow: var(--ui-shadow-raised);
}
.menu button {
  display: block;
  width: 100%;
  padding: 9px 12px;
  border: 0;
  border-radius: 9px;
  background: none;
  font-size: 13.5px;
  color: var(--ui-ink);
  text-align: left;
  cursor: pointer;
}
.menu button:hover {
  background: var(--ui-fill);
}
.menu button.danger {
  color: var(--ui-red);
}

/* body: identifiers on the left, the 24 h numbers on the right, both under the name (58px = tile + gap) */
.chbody {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: 12px 40px;
  align-items: start;
  padding-left: 58px;
}
.meta {
  display: grid;
  gap: 8px;
}
.chcard > .meta {
  padding-left: 58px;
}
.meta-row {
  display: flex;
  align-items: baseline;
  gap: 10px;
  font-size: 14px;
}
.meta-row .k {
  width: 72px;
  flex: none;
  color: var(--ui-ink-2);
  white-space: nowrap;
}
.meta-row .v {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.meta-row .v.none {
  color: var(--ui-muted);
}
.mono {
  font-family: var(--ui-font-mono);
  font-size: 14px;
  letter-spacing: 0.02em;
}
.sys-note,
.sys-alert {
  margin: 0;
  font-size: 13.5px;
}
.sys-note {
  color: var(--ui-ink-2);
}
.sys-alert {
  color: var(--ui-red-ink);
}

/* the card's own 24 h numbers: two bars on one shared scale across cards */
.chvol {
  display: grid;
  gap: 8px;
  min-width: 0;
}
.vrow {
  display: grid;
  grid-template-columns: 4.6em minmax(0, 1fr) 3.2em;
  gap: 10px;
  align-items: center;
  font-size: 14px;
  color: var(--ui-ink-2);
}
.vt {
  display: block;
  height: 10px;
  overflow: hidden;
  border-radius: 999px;
  background: var(--ui-fill-strong);
}
.vb {
  display: block;
  height: 100%;
  border-radius: inherit;
}
.vb.is-in {
  background: var(--ui-blue);
}
.vb.is-out {
  background: color-mix(in srgb, var(--ui-blue) 38%, var(--ui-surface));
}
.vn {
  font: 600 15px var(--ui-font-display);
  color: var(--ui-ink);
  text-align: right;
  font-variant-numeric: tabular-nums;
}
.vnote {
  margin: 0;
  font-size: 13px;
  line-height: 1.4;
  color: var(--ui-ink-2);
}

/* webhook state: one slim full-width strip at the bottom of the card */
.chwarn {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 10px 10px 14px;
  border-radius: 14px;
  background: var(--ui-orange-soft);
  color: var(--ui-orange-ink);
}
.chwarn > svg {
  flex: none;
  width: 20px;
  height: 20px;
}
.chwarn-text {
  flex: 1;
  min-width: 0;
  margin: 0;
  font-size: 13.5px;
  line-height: 1.45;
  color: var(--ui-ink);
}
.chwarn-text b {
  margin-right: 8px;
  font-weight: 600;
  color: var(--ui-orange-ink);
}
.chwarn.is-ok {
  background: var(--ui-green-soft);
  color: var(--ui-green-ink);
}
.chwarn.is-ok .chwarn-text b {
  color: var(--ui-green-ink);
}
.chwarn.is-idle {
  background: var(--ui-fill);
  color: var(--ui-ink-2);
}
.chwarn.is-idle .chwarn-text b {
  color: var(--ui-ink);
}
.chwarn .btn {
  flex: none;
  min-height: 36px;
  background: var(--ui-surface);
  color: var(--ui-orange-ink);
  font-weight: 600;
}

@media (max-width: 1024px) {
  .chbody {
    grid-template-columns: minmax(0, 1fr);
    padding-left: 0;
  }
  .chcard > .meta {
    padding-left: 0;
  }
}
@media (max-width: 768px) {
  .chcard {
    padding: 16px;
  }
  .toolbar .ui-seg button {
    min-height: 44px;
  }
  .more-btn {
    width: 44px;
    height: 44px;
  }
  .chtools {
    width: 100%;
    justify-content: space-between;
  }
  /* phone cards: the ID and the numbers; the free-text description is one tap away in the details */
  .chbody .meta-row:nth-child(2) {
    display: none;
  }
  /* a disabled channel is one slim card: who it is and its switch */
  .chcard.off .chbody,
  .chcard.off .chwarn {
    display: none;
  }
  .scale-note {
    flex-basis: 100%;
    margin: 0;
  }
  .chwarn {
    flex-wrap: wrap;
  }
  .chwarn .btn {
    min-height: 44px;
  }
}
</style>
