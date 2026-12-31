<!--
  ProfileView.vue
  個人設定頁面 — 客服自助修改 displayName 與密碼（Email/角色由管理員管理）
  遵循 Apple-Native Soft Minimalism (docs/UIUX-Design-System.md)
  Composition (Service Rings direction): one elevated identity lead, then iOS-Settings style inset groups.
-->

<template>
  <AppLayout>
    <div class="ui-page profile-page ui-rise">
      <UiPageHead
        title="個人設定"
        subtitle="修改顯示名稱與密碼，其餘由管理員管理"
      />

      <!-- The pass: who is signed in, what they can do in each team, and how long the session lasts -->
      <article
        class="pass"
        aria-label="我的帳號"
      >
        <section class="pz pz-id">
          <div class="avatar">
            {{ initial }}
          </div>
          <div class="identity-text">
            <div class="identity-name">
              {{ profile.displayName || '—' }}
            </div>
            <div class="identity-sub">
              {{ identitySub }}
            </div>
            <span class="pass-role">{{ roleLabel }}</span>
          </div>
        </section>

        <section
          class="pz pz-roles"
          data-testid="admin-managed"
          aria-labelledby="access-title"
        >
          <h2
            id="access-title"
            class="pass-k"
          >
            各團隊中的角色<small>由管理員設定</small>
          </h2>
          <ul class="ladders">
            <li
              v-for="row in teamRows"
              :key="row.id"
              class="ladder"
            >
              <div class="ladder-head">
                <span class="team-name">{{ row.name }}<em v-if="row.isPrimary">主要</em></span>
                <span class="team-role">{{ row.role }}</span>
              </div>
              <ol
                v-if="row.rank >= 0"
                class="rungs"
                :aria-label="`${row.name}：${row.role}`"
              >
                <li
                  v-for="(label, i) in ROLE_STEPS"
                  :key="label"
                  :class="{ 'is-passed': i < row.rank, 'is-here': i === row.rank }"
                >
                  <span
                    class="rung-dot"
                    aria-hidden="true"
                  />
                  <span class="rung-label">{{ label }}</span>
                </li>
              </ol>
            </li>
            <li
              v-if="!teamRows.length"
              class="ladder-empty"
            >
              尚未加入任何團隊
            </li>
          </ul>
        </section>

        <footer
          id="session"
          class="pz pz-session"
        >
          <div class="session-text">
            <span class="session-k">登入有效至</span>
            <span class="session-v">{{ sessionParts.time }}</span>
            <span class="session-s">{{ sessionParts.date }}</span>
          </div>
          <button
            type="button"
            class="btn btn-secondary session-out"
            @click="onSignOut"
          >
            登出這個瀏覽器
          </button>
        </footer>
      </article>

      <div class="profile-cols">
        <div class="profile-col">
          <!-- 基本資料 -->
          <section
            id="basic"
            class="o-basic"
            aria-labelledby="basic-title"
          >
            <h2
              id="basic-title"
              class="ui-group-label"
            >
              基本資料
            </h2>
            <form
              class="ui-group name-card"
              @submit.prevent="onSaveProfile"
            >
              <div class="form-row">
                <label
                  class="row-label"
                  for="display-name"
                >顯示名稱</label>
                <div class="name-line">
                  <div class="row-control">
                    <input
                      id="display-name"
                      v-model.trim="profile.displayName"
                      type="text"
                      maxlength="50"
                      class="ui-input"
                      :class="{ 'is-invalid': profileErrors.displayName }"
                      autocomplete="name"
                      aria-required="true"
                      :aria-describedby="profileErrors.displayName ? 'display-name-error' : 'display-name-hint'"
                      :disabled="profileSaving"
                    >
                    <span
                      v-if="profileErrors.displayName"
                      id="display-name-error"
                      class="form-error"
                    >
                      {{ profileErrors.displayName }}
                    </span>
                  </div>
                  <div
                    class="save-slot"
                    :class="{ 'is-open': profileChanged || profileSaving }"
                    :inert="!(profileChanged || profileSaving)"
                  >
                    <button
                      type="button"
                      class="btn btn-ghost"
                      :disabled="profileSaving"
                      @click="resetProfile"
                    >
                      重設
                    </button>
                    <button
                      type="submit"
                      class="btn btn-primary"
                      :disabled="profileSaving"
                    >
                      {{ profileSaving ? '儲存中…' : '儲存' }}
                    </button>
                  </div>
                </div>
                <p
                  id="display-name-hint"
                  class="field-hint"
                >
                  會出現在你送出的訊息署名 · {{ profile.displayName.length }} / 50
                </p>
                <div class="sign-preview">
                  <span class="sign-k">客戶看到的署名</span>
                  <span class="sign-v">{{ profile.displayName || '—' }}</span>
                </div>
              </div>
            </form>
          </section>

          <!-- 通知偏好: the settings already live on the notifications page; this is one status row -->
          <section
            id="notification-prefs"
            class="o-notify"
            aria-labelledby="prefs-title"
          >
            <h2
              id="prefs-title"
              class="ui-group-label"
            >
              通知偏好
            </h2>
            <div class="ui-group notify-card">
              <div
                class="notify-head"
                data-testid="device-notify"
              >
                <span
                  class="notify-ico"
                  aria-hidden="true"
                >
                  <svg
                    viewBox="0 0 24 24"
                    class="ico"
                  ><path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9" /><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" /></svg>
                </span>
                <div class="notify-main">
                  <div class="row-label-strong">
                    這台裝置的桌面通知
                  </div>
                  <p class="notify-hint">
                    {{ devicePerm.hint }}
                  </p>
                </div>
                <span
                  class="ui-pill ui-pill-dot"
                  :class="devicePerm.tone === 'on' ? 'ui-pill-green' : ''"
                >{{ devicePerm.label }}</span>
              </div>
              <RouterLink
                class="notify-link"
                :to="{ path: '/notifications', query: { settings: '1' } }"
              >
                桌面通知設定
                <svg
                  class="ico"
                  viewBox="0 0 24 24"
                  aria-hidden="true"
                ><path d="m9 6 6 6-6 6" /></svg>
              </RouterLink>
            </div>
          </section>
        </div>

        <!-- 安全性 -->
        <section
          id="security"
          class="o-security"
          aria-labelledby="security-title"
        >
          <h2
            id="security-title"
            class="ui-group-label"
          >
            修改密碼
            <button
              type="button"
              class="pw-fold"
              :aria-expanded="pwOpen"
              aria-controls="pw-form"
              @click="pwOpen = !pwOpen"
            >
              {{ pwOpen ? '收合' : '展開' }}
            </button>
          </h2>
          <form
            v-show="pwOpen"
            id="pw-form"
            class="ui-group pw-card"
            @submit.prevent="onChangePassword"
          >
            <div class="pw-grid">
              <div class="form-cell">
                <label
                  class="row-label"
                  for="current-password"
                >目前密碼</label>
                <div class="row-control">
                  <div class="pw">
                    <input
                      id="current-password"
                      v-model="passwordForm.currentPassword"
                      :type="show.current ? 'text' : 'password'"
                      class="ui-input"
                      :class="{ 'is-invalid': passwordErrors.currentPassword }"
                      placeholder="輸入目前的密碼"
                      autocomplete="current-password"
                      aria-required="true"
                      :disabled="passwordSaving"
                    >
                    <button
                      type="button"
                      class="pw-toggle"
                      :aria-label="show.current ? '隱藏密碼' : '顯示密碼'"
                      @click="show.current = !show.current"
                    >
                      <svg
                        class="ico"
                        viewBox="0 0 24 24"
                      ><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z" /><circle
                        cx="12"
                        cy="12"
                        r="3"
                      /></svg>
                    </button>
                  </div>
                  <span
                    v-if="passwordErrors.currentPassword"
                    class="form-error"
                  >
                    {{ passwordErrors.currentPassword }}
                  </span>
                </div>
              </div>

              <div class="form-cell">
                <label
                  class="row-label"
                  for="new-password"
                >新密碼</label>
                <div class="row-control">
                  <div class="pw">
                    <input
                      id="new-password"
                      v-model="passwordForm.newPassword"
                      :type="show.next ? 'text' : 'password'"
                      class="ui-input"
                      :class="{ 'is-invalid': passwordErrors.newPassword }"
                      placeholder="至少 8 個字元"
                      autocomplete="new-password"
                      aria-required="true"
                      :disabled="passwordSaving"
                    >
                    <button
                      type="button"
                      class="pw-toggle"
                      :aria-label="show.next ? '隱藏密碼' : '顯示密碼'"
                      @click="show.next = !show.next"
                    >
                      <svg
                        class="ico"
                        viewBox="0 0 24 24"
                      ><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z" /><circle
                        cx="12"
                        cy="12"
                        r="3"
                      /></svg>
                    </button>
                  </div>
                  <div
                    v-if="passwordForm.newPassword"
                    class="strength-bar"
                  >
                    <div class="strength-track">
                      <div
                        class="strength-fill"
                        :class="`strength-${passwordStrength.level}`"
                        :style="{ width: `${passwordStrength.percent}%` }"
                      />
                    </div>
                    <span class="strength-label">{{ passwordStrength.label }}</span>
                  </div>
                  <span
                    v-if="passwordErrors.newPassword"
                    class="form-error"
                  >
                    {{ passwordErrors.newPassword }}
                  </span>
                </div>
              </div>

              <div class="form-cell">
                <label
                  class="row-label"
                  for="confirm-password"
                >確認新密碼</label>
                <div class="row-control">
                  <div class="pw">
                    <input
                      id="confirm-password"
                      v-model="passwordForm.confirmPassword"
                      :type="show.confirm ? 'text' : 'password'"
                      class="ui-input"
                      :class="{ 'is-invalid': passwordErrors.confirmPassword }"
                      placeholder="再輸入一次新密碼"
                      autocomplete="new-password"
                      aria-required="true"
                      :disabled="passwordSaving"
                    >
                    <button
                      type="button"
                      class="pw-toggle"
                      :aria-label="show.confirm ? '隱藏密碼' : '顯示密碼'"
                      @click="show.confirm = !show.confirm"
                    >
                      <svg
                        class="ico"
                        viewBox="0 0 24 24"
                      ><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z" /><circle
                        cx="12"
                        cy="12"
                        r="3"
                      /></svg>
                    </button>
                  </div>
                  <span
                    v-if="passwordErrors.confirmPassword"
                    class="form-error"
                  >
                    {{ passwordErrors.confirmPassword }}
                  </span>
                </div>
              </div>
            </div>

            <ul
              class="pw-rules"
              aria-label="密碼規則"
            >
              <li
                v-for="rule in passwordRules"
                :key="rule.key"
                :class="{ 'is-met': rule.met }"
              >
                <span
                  class="rule-dot"
                  aria-hidden="true"
                ><svg
                  class="ico"
                  viewBox="0 0 24 24"
                ><path d="m6 12.5 4 4L18 8" /></svg></span>
                {{ rule.text }}
                <span class="sr-only">{{ rule.met ? '已符合' : '尚未符合' }}</span>
              </li>
            </ul>

            <div class="form-actions">
              <p class="form-actions-note">
                修改後會自動登出，需用新密碼重新登入。
              </p>
              <button
                type="submit"
                class="btn btn-primary"
                :disabled="passwordSaving"
              >
                {{ passwordSaving ? '修改中…' : '修改密碼' }}
              </button>
            </div>
          </form>
        </section>
      </div>
    </div>
  </AppLayout>
</template>

<script setup lang="ts">
import UiPageHead from '@/components/ui/UiPageHead.vue'
import { computed, nextTick, onMounted, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import AppLayout from '@/components/ui/AppLayout.vue'
import { useAuthStore } from '@/stores/auth'
import { teamRoleText } from '@/utils/team-tone'
import { useToast } from '@/composables/useToast'
import { apiClient } from '@/api/base'
import { authApi } from '@/api/auth'
import { createLogger } from '@/utils/logger'
import { setStoredAuthItem } from '@/utils/authStorage'
import type { Agent } from '@/types'

const logger = createLogger('ProfileView')
const route = useRoute()
const router = useRouter()
const authStore = useAuthStore()
const { showSuccess, showError } = useToast()

// ============== 基本資料 ==============
// Teams from /auth/me teams[]
const teams = computed(() => authStore.currentAgent?.teams ?? [])
const initial = computed(() => (profile.displayName.trim().charAt(0) || '?').toUpperCase())
// Avatar caption = the sign-in email (a person's profile is not a connection status); role and team sit below
const identitySub = computed(() => profile.email || '—')

// The role ladder every team uses, lowest to highest (the same order the team page documents)
// On a phone the password form starts folded (it is rarely needed and costs a screen); #security opens it
const pwOpen = ref(true)
onMounted(() => {
  const phone = typeof window.matchMedia === 'function' && window.matchMedia('(max-width: 768px)').matches
  if (phone && route.hash !== '#security') { pwOpen.value = false }
})

const ROLE_STEPS = ['成員', '組長', '主管'] as const
const ROLE_KEYS = ['member', 'lead', 'supervisor'] as const

// One row per team with my role in it (admins without a team role show 管理員, without a ladder)
const teamRows = computed(() =>
  teams.value.map((t) => {
    const role = authStore.currentAgent?.teamRoles?.[t.id]
    const rank = role ? (ROLE_KEYS as readonly string[]).indexOf(role) : -1
    return {
      id: t.id,
      name: t.name,
      isPrimary: t.id === authStore.currentAgent?.primaryTeamId,
      role: role ? teamRoleText(role) : roleLabel.value,
      rank,
    }
  }),
)

// The session clock split for the lead: the time is the figure, the date its caption
const sessionParts = computed(() => {
  const exp = authStore.sessionExpiry
  if (!exp) { return { time: '有效', date: '登入狀態有效' } }
  const d = new Date(exp)
  const pad = (n: number): string => String(n).padStart(2, '0')
  return { time: `${pad(d.getHours())}:${pad(d.getMinutes())}`, date: `${d.getMonth() + 1}/${d.getDate()} · 這個瀏覽器` }
})

async function onSignOut(): Promise<void> {
  try {
    await authStore.logout()
  } catch (err) {
    logger.warn('Sign out failed (continuing anyway)', { error: err })
  }
  router.push('/login')
}

// 這台裝置的桌面通知權限（瀏覽器 Notification.permission，只讀）
const devicePerm = computed(() => {
  const perm = typeof Notification === 'undefined' ? 'unsupported' : Notification.permission
  const shared = '桌面通知只套用於這台裝置，其餘跟著你的帳號。'
  if (perm === 'granted') { return { label: '已開啟', tone: 'on', hint: shared } }
  if (perm === 'denied') {
    return { label: '已封鎖', tone: 'off', hint: '被瀏覽器封鎖：點網址列左側圖示，將「通知」改為允許。' }
  }
  if (perm === 'unsupported') { return { label: '瀏覽器不支援', tone: 'off', hint: shared } }
  return { label: '尚未開啟', tone: 'off', hint: shared }
})

// 密碼顯示/隱藏（僅本地 UI 狀態）
const show = reactive({ current: false, next: false, confirm: false })

// Email 與角色由管理員管理，客服僅能修改 displayName
const profile = reactive({
  displayName: '',
  email: '',
})
const originalProfile = reactive({
  displayName: '',
})
const profileSaving = ref(false)
const profileErrors = reactive<{ displayName?: string }>({})

const roleLabel = computed(() => {
  const role = authStore.currentAgent?.role
  if (role === 'admin') {return '管理員'}
  if (role === 'agent') {return '客服'}
  return role ?? '—'
})

const profileChanged = computed(() => {
  return profile.displayName !== originalProfile.displayName
})

function loadProfileFromStore(): void {
  const agent = authStore.currentAgent
  if (!agent) {return}
  profile.displayName = agent.displayName ?? agent.name ?? ''
  profile.email = agent.email ?? ''
  originalProfile.displayName = profile.displayName
}

function resetProfile(): void {
  profile.displayName = originalProfile.displayName
  profileErrors.displayName = undefined
}

function validateProfile(): boolean {
  profileErrors.displayName = undefined

  if (!profile.displayName || profile.displayName.length < 1) {
    profileErrors.displayName = '請輸入顯示名稱'
  } else if (profile.displayName.length > 50) {
    profileErrors.displayName = '顯示名稱不可超過 50 字'
  }

  return !profileErrors.displayName
}

// 同步更新 authStore.currentAgent (session-scoped auth storage 也同步)
function applyAgentName(agent: Agent, displayName: string, name: string): void {
  agent.displayName = displayName
  agent.name = name
  try {
    if (typeof window !== 'undefined') {
      setStoredAuthItem('currentAgent', JSON.stringify(agent))
    }
  } catch (err) {
    logger.warn('Failed to persist currentAgent to localStorage', { error: err })
  }
}

async function onSaveProfile(): Promise<void> {
  if (profileSaving.value) {return}
  if (!validateProfile()) {return}
  if (!profileChanged.value) {return}

  profileSaving.value = true
  const next = profile.displayName
  const previousOriginal = originalProfile.displayName
  const agent = authStore.currentAgent
  const previous = agent ? { displayName: agent.displayName, name: agent.name } : null
  if (agent) {applyAgentName(agent, next, next)}
  originalProfile.displayName = next

  try {
    // 只送 displayName — Email 與角色由管理員管理
    const payload: { displayName: string } = { displayName: next }

    const body = await apiClient.put<Agent & { name?: string }>('/auth/me', payload)

    if (!body?.success || !body.data) {
      throw new Error(body?.error ?? '儲存失敗')
    }

    const saved = body.data.displayName
    const current = authStore.currentAgent
    if (current && current.id === agent?.id && current.displayName === next) {
      applyAgentName(current, saved, saved)
    }
    if (originalProfile.displayName === next) {originalProfile.displayName = saved}
    if (profile.displayName === next) {profile.displayName = saved}
    showSuccess('已儲存', '個人資料已更新')
  } catch (error: unknown) {
    const current = authStore.currentAgent
    if (current && previous && current.id === agent?.id && current.displayName === next) {
      applyAgentName(current, previous.displayName, previous.name)
    }
    // The typed name stays in the input, so it reads as unsaved again
    if (originalProfile.displayName === next) {originalProfile.displayName = previousOriginal}
    const message = extractErrorMessage(error)
    showError('儲存失敗', message)
    logger.error('Profile update failed', { error: message })
  } finally {
    profileSaving.value = false
  }
}

// ============== 密碼修改 ==============
const passwordForm = reactive({
  currentPassword: '',
  newPassword: '',
  confirmPassword: '',
})
const passwordSaving = ref(false)
const passwordErrors = reactive<{
  currentPassword?: string
  newPassword?: string
  confirmPassword?: string
}>({})

interface StrengthInfo {
  level: 'weak' | 'fair' | 'good' | 'strong'
  percent: number
  label: string
}

const passwordStrength = computed<StrengthInfo>(() => {
  const pwd = passwordForm.newPassword
  if (!pwd) {return { level: 'weak', percent: 0, label: '' }}

  let score = 0
  if (pwd.length >= 8) {score++}
  if (pwd.length >= 12) {score++}
  if (/[a-z]/.test(pwd) && /[A-Z]/.test(pwd)) {score++}
  if (/\d/.test(pwd)) {score++}
  if (/[^\w\s]/.test(pwd)) {score++}

  if (score <= 1) {return { level: 'weak', percent: 25, label: '弱' }}
  if (score === 2) {return { level: 'fair', percent: 50, label: '一般' }}
  if (score === 3) {return { level: 'good', percent: 75, label: '良好' }}
  return { level: 'strong', percent: 100, label: '強' }
})

// The three rules the server-side check applies, shown live (a rule turns to a check as it is met)
const passwordRules = computed(() => [
  { key: 'len', text: '至少 8 個字元', met: passwordForm.newPassword.length >= 8 },
  { key: 'diff', text: '與目前密碼不同', met: passwordForm.newPassword.length > 0 && passwordForm.newPassword !== passwordForm.currentPassword },
  { key: 'same', text: '兩次輸入一致', met: passwordForm.confirmPassword.length > 0 && passwordForm.newPassword === passwordForm.confirmPassword },
])

function validatePassword(): boolean {
  passwordErrors.currentPassword = undefined
  passwordErrors.newPassword = undefined
  passwordErrors.confirmPassword = undefined

  if (!passwordForm.currentPassword) {
    passwordErrors.currentPassword = '請輸入目前密碼'
  }
  if (!passwordForm.newPassword) {
    passwordErrors.newPassword = '請輸入新密碼'
  } else if (passwordForm.newPassword.length < 8) {
    passwordErrors.newPassword = '新密碼至少 8 個字元'
  } else if (passwordForm.newPassword === passwordForm.currentPassword) {
    passwordErrors.newPassword = '新密碼不能與目前密碼相同'
  }
  if (!passwordForm.confirmPassword) {
    passwordErrors.confirmPassword = '請再次輸入新密碼'
  } else if (passwordForm.newPassword !== passwordForm.confirmPassword) {
    passwordErrors.confirmPassword = '兩次輸入的新密碼不一致'
  }

  return (
    !passwordErrors.currentPassword &&
    !passwordErrors.newPassword &&
    !passwordErrors.confirmPassword
  )
}

async function onChangePassword(): Promise<void> {
  // The button stays enabled: pressing it explains what is missing and jumps to the first problem
  if (!validatePassword()) {
    const first = passwordErrors.currentPassword ? 'current-password' : passwordErrors.newPassword ? 'new-password' : 'confirm-password'
    await nextTick()
    document.getElementById(first)?.focus()
    return
  }

  passwordSaving.value = true
  try {
    const res = await authApi.changePassword({
      currentPassword: passwordForm.currentPassword,
      newPassword: passwordForm.newPassword,
    })

    if (!res?.success) {
      throw new Error(res?.error ?? '修改密碼失敗')
    }

    showSuccess('密碼已修改', '請使用新密碼重新登入')

    // 1.5 秒後登出 + 導向登入頁
    setTimeout(async () => {
      try {
        await authStore.logout()
      } catch (err) {
        logger.warn('Logout after password change failed (continuing anyway)', { error: err })
      }
      router.push('/login')
    }, 1500)
  } catch (error: unknown) {
    const message = extractErrorMessage(error)
    if (/current password/i.test(message) || /incorrect/i.test(message)) {
      passwordErrors.currentPassword = '目前密碼不正確'
      showError('密碼錯誤', '目前密碼不正確')
    } else {
      showError('修改失敗', message)
    }
    logger.error('Password change failed', { error: message })
  } finally {
    passwordSaving.value = false
  }
}

// ============== Utilities ==============
function extractErrorMessage(error: unknown): string {
  if (!error) {return '未知錯誤'}
  if (error instanceof Error) {return error.message}
  if (typeof error === 'object' && error !== null) {
    const errObj = error as { message?: string; error?: string; response?: { data?: { error?: string } } }
    return errObj.response?.data?.error ?? errObj.error ?? errObj.message ?? '請求失敗'
  }
  return String(error)
}

// ============== Lifecycle ==============
onMounted(() => {
  loadProfileFromStore()

  // 支援 /profile#security 自動捲動到安全性卡片
  if (route.hash === '#security') {
    nextTick(() => {
      const el = document.getElementById('security')
      el?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    })
  }
})

// 若 authStore.currentAgent 後續才載入完成 (例如 sessionRestore)，同步更新
watch(
  () => authStore.currentAgent?.id,
  (newId) => {
    if (newId && !originalProfile.displayName) {
      loadProfileFromStore()
    }
  },
)
</script>


<style scoped>
.ico {
  width: 16px;
  height: 16px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.8;
  stroke-linecap: round;
  stroke-linejoin: round;
}

.profile-page {
  display: flex;
  flex-direction: column;
  gap: 20px;
}

/* below the pass: the name and the device on the left, the password on the right; both columns end on one line */
.profile-cols {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: 20px;
  align-items: stretch;
}

.profile-col {
  display: flex;
  flex-direction: column;
  gap: 20px;
  min-width: 0;
}

.profile-cols > section,
.profile-col > section {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

/* the last card of each column takes the slack, so both columns end on the same line */
.profile-col > section:last-child,
.profile-cols > .o-security {
  flex: 1;
}

.profile-cols section .ui-group {
  flex: 1;
}

/* labels sit on the same inset as the text inside their card */
.profile-page .ui-group-label {
  padding-left: 20px;
}

/* the fold control only exists on a phone */
.pw-fold {
  display: none;
  margin-left: auto;
  padding: 0 4px;
  min-height: 44px;
  margin-top: -12px;
  margin-bottom: -12px;
  border: 0;
  background: transparent;
  color: var(--ui-accent-ink);
  font-size: 14px;
  font-weight: 600;
  cursor: pointer;
}

@media (max-width: 768px) {
  .pw-fold {
    display: inline-block;
  }

  /* collapsed or not, the password section is a card row with a chevron; the whole row is the tap target */
  .profile-page #security-title {
    position: relative;
    align-items: center;
    min-height: 56px;
    margin-bottom: 8px;
    padding: 0 20px;
    border-radius: 20px;
    background: var(--ui-surface);
    box-shadow: var(--ui-shadow-card);
    color: var(--ui-ink);
    font-size: 16px;
    letter-spacing: 0;
    text-transform: none;
  }

  .pw-fold {
    margin-top: 0;
    margin-bottom: 0;
    padding-right: 22px;
  }

  .pw-fold::before {
    position: absolute;
    inset: 0;
    border-radius: 20px;
    content: '';
  }

  .pw-fold::after {
    position: absolute;
    top: 50%;
    right: 22px;
    width: 8px;
    height: 8px;
    border-right: 2px solid currentcolor;
    border-bottom: 2px solid currentcolor;
    transform: translateY(-70%) rotate(45deg);
    transition: transform var(--ui-dur) var(--ui-ease);
    content: '';
  }

  .pw-fold[aria-expanded='true']::after {
    transform: translateY(-30%) rotate(-135deg);
  }
}

.pw-card {
  display: flex;
  flex-direction: column;
  justify-content: space-between;
}

/* ---- the pass: one wide ticket, three zones split by a perforation (who / what they may do / how long) ---- */
.pass {
  position: relative;
  display: grid;
  grid-template-columns: minmax(340px, 1.25fr) minmax(0, 1.7fr) minmax(200px, 0.75fr);
  min-width: 0;
  border-radius: 28px;
  background: var(--ui-surface);
  box-shadow: var(--ui-shadow-card);
}

.pz {
  position: relative;
  display: flex;
  flex-direction: column;
  justify-content: center;
  min-width: 0;
  padding: 28px;
}

/* the perforation: a dashed line with a notch cut at each end */
.pz + .pz::before {
  position: absolute;
  inset: 22px auto 22px 0;
  width: 0;
  border-left: 2px dashed var(--ui-fill-strong);
  content: '';
}

.pz-id {
  flex-direction: row;
  justify-content: flex-start;
  gap: 20px;
  align-items: center;
}

.avatar {
  display: grid;
  flex: none;
  place-items: center;
  width: 84px;
  height: 84px;
  border-radius: 50%;
  background: var(--ui-accent);
  color: #fff;
  font: 600 36px var(--ui-font-display);
}

.identity-text {
  display: grid;
  gap: 4px;
  justify-items: start;
  min-width: 0;
}

.identity-name {
  max-width: 100%;
  overflow: hidden;
  font: 700 30px / 1.2 var(--ui-font-display);
  letter-spacing: -0.025em;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.identity-sub {
  max-width: 100%;
  font-size: 14px;
  color: var(--ui-ink-2);
  overflow-wrap: anywhere;
}

.pass-role {
  margin-top: 4px;
  padding: 3px 12px;
  border-radius: 999px;
  background: var(--ui-accent-soft);
  font-size: 13px;
  font-weight: 700;
  color: var(--ui-accent-ink);
}

/* access: one ladder per team, my rung filled (the same three steps for every team) */
.pz-roles {
  gap: 14px;
}

.pass-k {
  display: flex;
  gap: 8px;
  align-items: baseline;
  justify-content: space-between;
  margin: 0;
  font-size: 14px;
  font-weight: 600;
  color: var(--ui-muted);
}

.pass-k small {
  font-size: 13px;
  font-weight: 500;
}

.ladders {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(176px, 1fr));
  gap: 20px 32px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.ladder {
  display: grid;
  gap: 10px;
  align-content: start;
}

.ladder-head {
  display: flex;
  gap: 12px;
  align-items: center;
  justify-content: space-between;
}

.team-name {
  display: inline-flex;
  gap: 8px;
  align-items: center;
  min-width: 0;
  font-size: 16px;
  font-weight: 700;
}

.team-name em {
  padding: 1px 8px;
  border-radius: 999px;
  background: var(--ui-accent-soft);
  font-size: 13px;
  font-style: normal;
  font-weight: 700;
  color: var(--ui-accent-ink);
}

.team-role {
  font-size: 14px;
  font-weight: 700;
  color: var(--ui-ink);
}

/* a read-only rank track (not buttons): a line through three dots, the steps up to my role filled, my own ringed */
.rungs {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  margin: 0;
  padding: 0;
  list-style: none;
}

.rungs li {
  position: relative;
  display: grid;
  gap: 6px;
  justify-items: center;
  color: var(--ui-ink-2);
}

.rungs li::before {
  content: '';
  position: absolute;
  top: 7px;
  right: 50%;
  left: -50%;
  height: 3px;
  border-radius: 2px;
  background: var(--ui-fill-strong);
}

.rungs li:first-child::before {
  display: none;
}

.rungs li.is-passed::before,
.rungs li.is-here::before {
  background: var(--ui-accent);
}

.rung-dot {
  position: relative;
  z-index: 1;
  width: 17px;
  height: 17px;
  border-radius: 50%;
  background: var(--ui-surface);
  box-shadow: inset 0 0 0 3px var(--ui-fill-strong);
}

.rungs li.is-passed .rung-dot {
  background: var(--ui-accent);
  box-shadow: none;
}

.rungs li.is-here .rung-dot {
  background: var(--ui-accent);
  box-shadow: 0 0 0 4px var(--ui-accent-soft);
}

.rung-label {
  font-size: 13px;
  font-weight: 500;
}

.rungs li.is-here .rung-label {
  font-weight: 700;
  color: var(--ui-ink);
}

.ladder-empty {
  font-size: 14px;
  color: var(--ui-muted);
}

/* session: the stub of the ticket */
.pz-session {
  gap: 14px;
  align-items: flex-start;
}

.session-text {
  display: grid;
  gap: 2px;
}

.session-k {
  font-size: 13px;
  font-weight: 600;
  color: var(--ui-muted);
}

.session-v {
  font: 700 34px / 1.15 var(--ui-font-display);
  letter-spacing: -0.02em;
  font-variant-numeric: tabular-nums;
}

.session-s {
  font-size: 14px;
  color: var(--ui-ink-2);
}

/* ---- grouped form rows ---- */
.form-row,
.form-cell {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: 8px;
  min-width: 0;
  padding: 18px 20px;
}

.row-label {
  font-size: 14px;
  font-weight: 600;
  color: var(--ui-ink);
}

.row-control {
  display: grid;
  gap: 6px;
  min-width: 0;
}

.row-label-strong {
  font-size: 16px;
  font-weight: 600;
}

/* placeholders are hints people need to read: secondary ink, not faint */
.ui-input::placeholder {
  color: var(--ui-ink-2);
  opacity: 1;
}

.form-error {
  font-size: 13px;
  color: var(--ui-red-ink);
}

.ui-input.is-invalid {
  box-shadow: inset 0 0 0 1.5px var(--ui-red);
}

.pw {
  position: relative;
}

.pw .ui-input {
  padding-right: 44px;
}

.pw-toggle {
  position: absolute;
  top: 0;
  right: 0;
  display: grid;
  place-items: center;
  width: 44px;
  height: 100%;
  padding: 0;
  border: 0;
  border-radius: 0 var(--ui-r-control) var(--ui-r-control) 0;
  background: transparent;
  color: var(--ui-muted);
  cursor: pointer;
}

.pw-toggle:hover,
.pw-toggle:focus-visible {
  color: var(--ui-ink);
}

.strength-bar {
  display: flex;
  gap: 10px;
  align-items: center;
}

.strength-track {
  flex: 1;
  height: 5px;
  overflow: hidden;
  border-radius: 999px;
  background: var(--ui-fill);
}

.strength-fill {
  height: 100%;
  border-radius: 999px;
  transition: width var(--ui-dur) var(--ui-ease), background var(--ui-dur) var(--ui-ease);
}

.strength-weak {
  background: var(--ui-red);
}

.strength-fair {
  background: var(--ui-orange);
}

.strength-good {
  background: var(--ui-teal);
}

.strength-strong {
  background: var(--ui-green);
}

.strength-label {
  min-width: 2.5em;
  font-size: 13px;
  font-weight: 600;
  color: var(--ui-ink-2);
}

/* fields sit white on the white card; the 1px boundary does the separating */
.profile-page .ui-input {
  background: var(--ui-surface);
}

/* display name: input and its save action share one line */
.name-line {
  display: flex;
  align-items: flex-start;
}

.name-line .row-control {
  flex: 1;
}

.field-hint {
  margin: 0;
  font-size: 13px;
  line-height: 18px;
  color: var(--ui-ink-2);
}

.sign-preview {
  display: flex;
  gap: 10px;
  align-items: center;
  justify-content: space-between;
  margin-top: 6px;
  padding: 10px 14px;
  border-radius: var(--ui-r-inner);
  background: var(--ui-surface-2);
}

.sign-k {
  font-size: 13px;
  color: var(--ui-ink-2);
}

.sign-v {
  min-width: 0;
  overflow: hidden;
  font-size: 15px;
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* 儲存 only exists while the name is changed; its slot slides open so the input never jumps */
.save-slot {
  display: flex;
  gap: 8px;
  max-width: 0;
  overflow: hidden;
  visibility: hidden;
  opacity: 0;
  /* visibility flips after the fade so the closed buttons leave layout audits and tab order */
  transition: max-width var(--ui-dur) var(--ui-ease), opacity var(--ui-dur) var(--ui-ease), visibility 0s linear var(--ui-dur);
}

.save-slot.is-open {
  max-width: 200px;
  margin-left: 10px;
  visibility: visible;
  opacity: 1;
  transition-delay: 0s;
}

/* device notification: one status row and one link, nothing to learn here */
.notify-card {
  display: flex;
  flex-direction: column;
}

.notify-head {
  display: flex;
  flex: 1;
  gap: 12px;
  align-items: center;
  padding: 16px 20px;
}

.notify-ico {
  display: grid;
  flex: none;
  place-items: center;
  width: 36px;
  height: 36px;
  border-radius: 10px;
  background: var(--ui-surface-2);
  color: var(--ui-ink-2);
}

.notify-ico .ico {
  width: 18px;
  height: 18px;
}

.notify-main {
  flex: 1;
  min-width: 0;
}

.notify-hint {
  text-wrap: pretty;
  margin: 2px 0 0;
  font-size: 14px;
  line-height: 20px;
  color: var(--ui-muted);
}

.notify-link {
  display: flex;
  gap: 4px;
  align-items: center;
  justify-content: space-between;
  min-height: 48px;
  margin-top: auto;
  padding: 0 20px;
  box-shadow: inset 0 0.5px 0 var(--ui-sep);
  font-size: 15px;
  font-weight: 600;
  color: var(--ui-accent-ink);
  text-decoration: none;
}

.notify-link:focus-visible {
  outline: 2px solid var(--ui-accent);
  outline-offset: -2px;
}

/* the three rules, live: chips that fill with a check as each is met */
.pw-rules {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin: 0;
  padding: 0 20px 18px;
  list-style: none;
}

.pw-rules li {
  display: inline-flex;
  gap: 6px;
  align-items: center;
  height: 32px;
  padding: 0 12px 0 8px;
  border-radius: 999px;
  background: var(--ui-fill);
  font-size: 13px;
  font-weight: 500;
  color: var(--ui-ink-2);
}

.rule-dot {
  display: grid;
  flex: none;
  place-items: center;
  width: 16px;
  height: 16px;
  border-radius: 50%;
  box-shadow: inset 0 0 0 2px var(--ui-field-edge);
}

.rule-dot .ico {
  width: 11px;
  height: 11px;
  stroke: #fff;
  stroke-width: 3;
  opacity: 0;
}

.pw-rules li.is-met {
  background: var(--ui-green-soft);
  color: var(--ui-green-ink, var(--ui-ink));
}

.pw-rules li.is-met .rule-dot {
  background: var(--ui-green-ink, var(--ui-green));
  box-shadow: none;
}

.pw-rules li.is-met .rule-dot .ico {
  opacity: 1;
}

/* password: the three fields stack at a readable width, the action closes the card */
.pw-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
}

.pw-grid .form-cell + .form-cell {
  padding-top: 0;
}

.pw-grid .form-cell {
  padding: 18px 20px 18px;
}

.form-actions {
  display: flex;
  gap: 16px;
  align-items: center;
  justify-content: space-between;
  padding: 14px 20px 18px;
  box-shadow: inset 0 0.5px 0 var(--ui-sep);
}

.form-actions-note {
  margin: 0;
  font-size: 14px;
  line-height: 20px;
  color: var(--ui-ink-2);
}

@media (max-width: 1280px) {
  .pass {
    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  }

  .pz-roles {
    grid-column: 1 / -1;
    order: 3;
  }

  .pz-session {
    order: 2;
  }

  /* the horizontal perforation under the identity row */
  .pz-roles::before {
    inset: 0 22px auto;
    width: auto;
    height: 0;
    border-top: 2px dashed var(--ui-fill-strong);
    border-left: 0;
  }
}

@media (max-width: 768px) {
  /* one column in the order a person acts in: the pass, the name, the password, the device */
  .profile-cols {
    display: flex;
    flex-direction: column;
    gap: 20px;
  }

  .profile-col {
    display: contents;
  }

  .profile-col > #basic {
    order: 1;
  }

  .profile-cols > #security {
    order: 2;
  }

  .profile-col > #notification-prefs {
    order: 3;
  }

  .pass {
    grid-template-columns: minmax(0, 1fr);
  }

  .pz {
    padding: 20px;
  }

  .pz-id {
    order: 1;
  }

  .pz-roles {
    order: 2;
  }

  .pz-session {
    flex-direction: row;
    gap: 14px;
    align-items: center;
    justify-content: space-between;
    order: 3;
  }

  .pz + .pz::before {
    inset: 0 22px auto;
    width: auto;
    height: 0;
    border-top: 2px dashed var(--ui-fill-strong);
    border-left: 0;
  }

  .avatar {
    width: 64px;
    height: 64px;
    font-size: 28px;
  }

  .identity-name {
    font-size: 24px;
  }

  .session-v {
    font-size: 26px;
  }

  .form-actions {
    flex-direction: column-reverse;
    align-items: stretch;
  }

  .form-actions .btn {
    width: 100%;
  }

  .profile-page {
    padding-bottom: 28px;
  }
}
</style>
