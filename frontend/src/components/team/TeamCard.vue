<template>
  <article
    v-bind="$attrs"
    class="ui-card team-card"
    :class="{ 'is-off': !team.isActive, 'is-deleting': isDeleting }"
    :aria-busy="isDeleting"
    @click="showTeamDetails"
  >
    <div
      class="team-mark"
      :style="{ background: markBackground, color: markInk }"
    >
      {{ getTeamInitial(team.name) }}
    </div>

    <div class="team-main">
      <div class="team-name">
        {{ team.name }}
      </div>
      <p
        v-if="team.description?.trim()"
        class="team-desc"
      >
        {{ team.description }}
      </p>
      <div
        v-if="!team.isActive || isDeleting"
        class="team-meta"
      >
        <span
          v-if="isDeleting"
          class="ui-pill"
          role="status"
        >刪除中...</span>
        <span
          v-else
          class="ui-pill"
        >已停用</span>
      </div>
    </div>

    <div
      class="team-acts"
      @click.stop
    >
      <svg
        class="go"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="2.4"
        stroke-linecap="round"
        stroke-linejoin="round"
        aria-hidden="true"
      ><path d="m9 6 6 6-6 6" /></svg>
      <Dropdown
        placement="bottom-end"
        :disabled="loading || isDeleting"
      >
        <template #trigger>
          <span
            class="more-btn"
            :aria-label="`更多操作：${team.name}`"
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
          </span>
        </template>
        <DropdownItem
          :label="team.isActive ? '停用團隊' : '啟用團隊'"
          :disabled="loading || isDeleting"
          @click="$emit('toggle-status', team)"
        />
        <DropdownItem
          label="刪除團隊"
          variant="danger"
          :disabled="loading || isDeleting"
          @click="$emit('remove-team', team)"
        />
      </Dropdown>
    </div>
  </article>

  <!-- 團隊詳情 Modal -->
  <TeamDetailModal
    :show="teamModal.showModal.value"
    :team="team"
    :is-editing="teamModal.isEditing.value"
    @close="teamModal.closeModal"
    @start-edit="teamModal.startEdit"
    @cancel-edit="teamModal.cancelEdit"
    @team-updated="handleTeamUpdated"
  >
    <template #members>
      <TeamMemberSection
        :team="team"
        :members="members"
        :loading="loadingMembers"
        @add-member="openAddMemberModal"
        @remove-member="(member) => removeMembers([member])"
        @bulk-remove="removeMembers"
      />
    </template>

    <template #qr-code>
      <TeamQRSection
        :team="team"
        :qr-code="currentQRCode"
        :loading="loadingQRCode"
        :generating="generatingQR"
        :qr-stats="qrStats"
        @generate="handleGenerateQR"
      />
    </template>
  </TeamDetailModal>

  <!-- 選擇成員加入團隊 Modal -->
  <SelectMemberToTeamModal
    :visible="showSelectMemberModal"
    :team-id="team.id"
    :team-name="team.name"
    :current-member-ids="currentMemberIds"
    @close="closeSelectMemberModal"
    @adding="handleMembersAdding"
  />
</template>

<script setup lang="ts">
import { createLogger } from '@/utils/logger'

// 禁用自動屬性繼承，手動綁定到主 div (解決 fragment 警告)
  defineOptions({
    inheritAttrs: false
  })
  const props = withDefaults(
    defineProps<{
      team: Team
      loading?: boolean
    }>(),
    { loading: false }
  )
  const emit = defineEmits<{
    'toggle-status': [team: Team]
    'remove-team': [team: Team]
    'member-updated': []
    'team-updated': []
  }>()
  const frontendLogger = createLogger('TeamCard')
  import { ref, watch, computed } from 'vue'
  import SelectMemberToTeamModal from '@/components/team/SelectMemberToTeamModal.vue'
  import TeamQRSection from '@/components/team/qr-section/TeamQRSection.vue'
  import TeamMemberSection from '@/components/team/member-section/TeamMemberSection.vue'
  import TeamDetailModal from '@/components/team/modal/TeamDetailModal.vue'
  import { useTeamModal } from '@/composables/team-management/useTeamModal'
  import { deletingTeamIds } from '@/composables/team-management/useTeamOperations'
  import type {
    AddMembersResult,
    AvailableMember,
    TeamRoleInTeam,
  } from '@/composables/team-management/useSelectMemberToTeam'
  import { nowISO } from '@/utils/timestamp'
  import { teamApi } from '@/api/team'
  import { useConfirmDialog } from '@/composables/useConfirmDialog'
  import { useToast } from '@/composables/useToast'
  import { useAuthStore } from '@/stores/auth'
  import { useTeamStore } from '@/stores/team'
  import { useQRCodeStore } from '@/stores/qrcode'
  import Dropdown from '@/components/ui/Dropdown.vue'
  import DropdownItem from '@/components/ui/DropdownItem.vue'
  import { teamMarkBackground, teamMarkInk } from '@/utils/team-tone'
  import type { Team, TeamMember, LiffQRCode } from '@/types'

  // Composables
  const { showConfirm } = useConfirmDialog()
  const { showSuccess, showError } = useToast()
  const authStore = useAuthStore()
  const teamStore = useTeamStore()
  const qrCodeStore = useQRCodeStore()
  const teamModal = useTeamModal()

  // Members beyond the avatar stack

  // 當前用戶資訊
  const currentUser = computed(() => authStore.currentAgent)

  // 組件狀態
  const members = ref<TeamMember[]>([])
  const loadingMembers = ref(false)
  let membersLoaded = false
  // Writes still in flight, re-applied over any member fetch that lands meanwhile
  const pendingAdds = new Map<string, TeamMember>()
  const pendingRemovals = new Set<string>()
  const isDeleting = computed(() => deletingTeamIds.has(props.team.id))

  // 選擇成員加入團隊 Modal 狀態
  const showSelectMemberModal = ref(false)

  // 計算當前團隊成員 ID 列表（用於過濾已在團隊中的成員）
  const currentMemberIds = computed(() => members.value.map(m => m.id))

  // LIFF QR Code 狀態
  const currentQRCode = ref<LiffQRCode | null>(null)
  const loadingQRCode = ref(false)
  const generatingQR = ref(false)
  const qrStats = ref<{ scanCount: number; assignmentCount: number } | null>(null)

  const markBackground = computed(() => teamMarkBackground(props.team.id))
  const markInk = computed(() => teamMarkInk(props.team.id))

  // 工具函數
  const getTeamInitial = (name: string): string => {
    return name.charAt(0).toUpperCase()
  }

  // Register lifecycle callbacks for modal
  teamModal.onModalOpen(async () => {
    // 每次打開 modal 都重新載入成員資料，確保 memberCount 與真實數據同步
    await loadTeamMembers()

    // 修正：每次打開 modal 都重新載入 QR Code，確保與其他元件同步
    // 移除 if (!currentQRCode.value) 檢查，總是載入最新資料
    await loadTeamQRCode()
  })

  // Modal 控制功能
  const showTeamDetails = () => {
    if (isDeleting.value) {
      return
    }
    teamModal.openModal()
  }

  // Handle team updated event
  const handleTeamUpdated = () => {
    emit('team-updated')
  }

  // 載入團隊成員 - 使用新的多團隊 API 以確保與 agent_teams 表同步
  const loadTeamMembers = async () => {
    // The loader would replace a list that is already on screen
    loadingMembers.value = !membersLoaded
    try {
      // 使用新的多團隊 API: GET /teams/agent-teams/team/:teamId/members
      // 這個 API 從 agent_teams 表查詢，與 addMemberToTeam 使用的表一致
      const response = await teamApi.getTeamMembersWithTeams(props.team.id)
      if (response.success && response.data) {
        // 轉換數據格式：後端返回 displayName/isActive，前端需要 name/status
        const fetched = response.data.map(
          member =>
            ({
              id: member.id,
              loginId: member.email || member.id,
              name: member.displayName, // 後端: displayName → 前端: name
              email: member.email,
              role: member.role as 'admin' | 'agent',
              status: member.isActive ? 'active' : 'inactive', // 後端: isActive(bool) → 前端: status(string)
              teams: member.teams,
              teamCount: member.teams?.length || 0,
              createdAt: new Date().toISOString(),
              updatedAt: new Date().toISOString(),
            }) as TeamMember
        )
        members.value = [
          ...fetched.filter(m => !pendingRemovals.has(m.id)),
          ...[...pendingAdds.values()].filter(a => !fetched.some(m => m.id === a.id)),
        ]
        membersLoaded = true
        // 即時同步 memberCount 到 store，確保 TeamCard 和 TeamDetailModal 顯示正確數量
        teamStore.updateTeamLocal(props.team.id, { memberCount: members.value.length })
      } else {
        console.error('載入團隊成員失敗:', response.error)
        showError('載入團隊成員失敗')
      }
    } catch (error) {
      console.error('載入團隊成員失敗:', error)
      showError('載入團隊成員失敗')
    } finally {
      loadingMembers.value = false
    }
  }

  // 顯示選擇成員加入團隊 Modal
  const openAddMemberModal = () => {
    showSelectMemberModal.value = true
  }

  // 關閉選擇成員 Modal
  const closeSelectMemberModal = () => {
    showSelectMemberModal.value = false
  }

  const syncMemberCount = () => {
    // A list that never loaded says nothing about the count
    if (!membersLoaded) {
      return
    }
    teamStore.updateTeamLocal(props.team.id, { memberCount: members.value.length })
  }

  const teamsOf = (agentId: string) => teamStore.members.find(m => m.id === agentId)?.teams ?? []

  type Membership = NonNullable<TeamMember['teams']>[number]

  const joinTeamLocal = (agentId: string, membership: Membership) => {
    const teams = teamsOf(agentId)
    if (!teams.some(t => t.teamId === membership.teamId)) {
      teamStore.updateMemberLocal(agentId, { teams: [...teams, membership] })
    }
  }

  const leaveTeamLocal = (agentId: string, teamId: number) => {
    teamStore.updateMemberLocal(agentId, {
      teams: teamsOf(agentId).filter(t => t.teamId !== teamId),
    })
  }

  // 選擇成員後立即顯示，請求失敗的成員再移除
  const handleMembersAdding = async (
    picked: AvailableMember[],
    role: TeamRoleInTeam,
    result: Promise<AddMembersResult>
  ) => {
    const teamId = props.team.id
    const added = picked.filter(p => !members.value.some(m => m.id === p.id))
    for (const person of added) {
      const row: TeamMember = {
        id: person.id,
        loginId: person.email,
        name: person.displayName,
        email: person.email,
        role: person.role,
        status: 'active',
        createdAt: nowISO(),
        updatedAt: nowISO(),
      }
      pendingAdds.set(person.id, row)
      members.value = [...members.value, row]
      joinTeamLocal(person.id, {
        teamId,
        teamName: props.team.name,
        roleInTeam: role,
        isPrimary: teamsOf(person.id).length === 0,
        joinedAt: nowISO(),
      })
    }
    syncMemberCount()

    const { failedIds, retry } = await result

    added.forEach(p => pendingAdds.delete(p.id))
    const failed = added.filter(p => failedIds.includes(p.id)).map(p => p.id)
    if (failed.length > 0) {
      members.value = members.value.filter(m => !failed.includes(m.id))
      failed.forEach(id => leaveTeamLocal(id, teamId))
      syncMemberCount()
    }
    if (retry) {
      showSelectMemberModal.value = true
    }
    if (failedIds.length < picked.length) {
      emit('member-updated')
    }
  }

  // 移除成員：畫面先移除，失敗的成員放回原位
  const removeMembers = async (targets: TeamMember[]) => {
    const teamId = props.team.id
    const taken = targets.filter(t => !pendingRemovals.has(t.id))
    const [first] = taken
    if (!first) {
      return
    }
    const order = members.value.map(m => m.id)
    const memberships = new Map(
      taken.map(t => [t.id, teamsOf(t.id).find(m => m.teamId === teamId)])
    )
    taken.forEach(t => {
      pendingRemovals.add(t.id)
      leaveTeamLocal(t.id, teamId)
    })
    members.value = members.value.filter(m => !pendingRemovals.has(m.id))
    syncMemberCount()

    const restore = (failed: TeamMember[]) => {
      for (const member of failed) {
        const membership = memberships.get(member.id)
        if (membership) {
          joinTeamLocal(member.id, membership)
        }
        if (members.value.some(m => m.id === member.id)) {
          continue
        }
        const next = members.value.findIndex(m => order.indexOf(m.id) > order.indexOf(member.id))
        const list = [...members.value]
        list.splice(next === -1 ? list.length : next, 0, member)
        members.value = list
      }
      syncMemberCount()
    }

    const nameOf = (m: TeamMember) => m.name || m.loginId
    const single = targets.length === 1
    const failTitle = single ? '移除成員失敗' : '批量移除成員失敗'
    try {
      let failedIds: string[] = []
      let error: string | undefined
      if (single) {
        const response = await teamApi.removeMemberFromTeam(teamId, first.id)
        if (!response.success) {
          failedIds = [first.id]
          error = response.error || failTitle
        }
      } else {
        const response = await teamApi.bulkRemoveMembersFromTeam(
          teamId,
          taken.map(t => t.id)
        )
        if (response.success && response.data) {
          failedIds = response.data.failed?.map(f => f.agentId) ?? []
          if (failedIds.length > 0) {
            const names = taken.filter(t => failedIds.includes(t.id)).map(nameOf)
            error = `部分成員移除失敗: ${names.join('、')}`
          }
        } else {
          failedIds = taken.map(t => t.id)
          error = response.error || failTitle
        }
      }

      taken.forEach(t => pendingRemovals.delete(t.id))
      restore(taken.filter(t => failedIds.includes(t.id)))

      const removed = taken.length - failedIds.length
      if (removed > 0) {
        showSuccess(single ? '成員移除成功' : `成功移除 ${removed} 位成員`)
        emit('member-updated')
      }
      if (error) {
        showError(error)
      }
    } catch (error) {
      console.error('移除成員失敗:', error)
      taken.forEach(t => pendingRemovals.delete(t.id))
      restore(taken)
      showError(single ? '移除成員時發生錯誤' : '批量移除成員時發生錯誤')
    }
  }

  // LIFF QR Code 相關方法
  // 使用 Pinia Store 統一管理 LIFF QR 碼狀態，與 TeamManagement 共享
  const loadTeamQRCode = async () => {
    loadingQRCode.value = true
    try {
      frontendLogger.debug(`[TeamCard] 從 Store 載入 LIFF QR Code: team ${props.team.id}`)
      // 使用 Store 的 loadQRCode 方法，統一快取管理
      const qrCode = await qrCodeStore.loadQRCode(props.team.id)
      currentQRCode.value = qrCode

      if (qrCode) {
        frontendLogger.debug(`[TeamCard] LIFF QR Code 載入成功`)
        // 同時載入統計資料
        const stats = await qrCodeStore.getQRStats(props.team.id)
        if (stats) {
          qrStats.value = {
            scanCount: stats.scanCount,
            assignmentCount: stats.assignmentCount,
          }
        }
      } else {
        frontendLogger.debug(`[TeamCard] 團隊尚未有 LIFF QR Code: team ${props.team.id}`)
      }
    } catch (error) {
      console.error('載入 LIFF QR Code 失敗:', error)
      currentQRCode.value = null
      qrStats.value = null
    } finally {
      loadingQRCode.value = false
    }
  }

  // 格式化當前時間
  const formatCurrentTime = (): string => {
    return new Date().toLocaleString('zh-TW', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    })
  }

  // 記錄活動日誌（前端記錄，實際活動由後端 API 自動記錄）
  const logQRCodeActivity = (action: 'generate' | 'regenerate', success: boolean) => {
    const user = currentUser.value
    const logEntry = {
      timestamp: new Date().toISOString(),
      action: action === 'regenerate' ? 'QR_CODE_REGENERATE' : 'QR_CODE_GENERATE',
      teamId: props.team.id,
      teamName: props.team.name,
      userId: user?.id || 'unknown',
      userName: user?.displayName || 'Unknown User',
      userRole: user?.role || 'unknown',
      success,
      previousQRCode: action === 'regenerate' ? currentQRCode.value?.id : null,
    }

    // 輸出到控制台供調試（實際活動由後端 API 自動記錄到資料庫）
    frontendLogger.debug('[Activity Log] QR Code Operation:', logEntry)
  }

  // 使用 Pinia Store 統一管理 QR 碼狀態
  const handleGenerateQR = async () => {
    const isRegeneration = !!currentQRCode.value

    // 如果是重新生成，顯示確認對話框
    if (isRegeneration) {
      const user = currentUser.value
      const userName = user?.displayName || 'Unknown User'
      const userRole = user?.role === 'admin' ? '管理員' : '客服'
      const currentTime = formatCurrentTime()

      const confirmed = await showConfirm({
        title: '確認重新生成 QR Code',
        message: `此操作無法復原！重新生成將會：

  • 使舊的 QR Code 立即失效
  • 已印刷的宣傳品將無法使用
  • 重置掃描次數統計

操作人員：${userName}（${userRole}）
操作時間：${currentTime}
目標團隊：${props.team.name}`,
        type: 'danger',
        confirmText: '確認重新生成',
        cancelText: '取消',
      })

      if (!confirmed) {
        return
      }
    }

    try {
      generatingQR.value = true

      // 使用 Store 的 generateQRCode 方法
      // 該方法會先檢查現有 QR（如不是重新生成），無現有才生成新的
      frontendLogger.debug(
        `[TeamCard] 透過 Store ${isRegeneration ? '重新' : ''}生成 QR: team ${props.team.id}`
      )
      const qrCode = await qrCodeStore.generateQRCode(
        props.team.id,
        props.team.name,
        isRegeneration
      )

      if (qrCode) {
        // 記錄活動
        logQRCodeActivity(isRegeneration ? 'regenerate' : 'generate', true)

        // 更新本地狀態（與 Store 同步）
        currentQRCode.value = qrCode

        showSuccess(isRegeneration ? 'QR Code 已重新生成' : 'QR Code 生成成功')
      } else {
        logQRCodeActivity(isRegeneration ? 'regenerate' : 'generate', false)
        showError(qrCodeStore.error || '生成 QR Code 失敗')
      }
    } catch (error) {
      console.error('生成 QR Code 失敗:', error)
      logQRCodeActivity(isRegeneration ? 'regenerate' : 'generate', false)
      showError('生成 QR Code 時發生錯誤')
    } finally {
      generatingQR.value = false
    }
  }

  // 監聯 team 變化，重置 modal 狀態
  watch(
    () => props.team.id,
    () => {
      teamModal.closeModal()
      members.value = []
      membersLoaded = false
      pendingAdds.clear()
      pendingRemovals.clear()
      showSelectMemberModal.value = false
      currentQRCode.value = null
    }
  )
</script>

<style scoped>
.team-card {
  display: grid;
  grid-template-columns: 52px minmax(0, 1fr) auto auto;
  gap: 14px;
  align-items: center;
  padding: 14px 20px;
  cursor: pointer;
}
/* an off team stays legible: only the mark loses its colour, text keeps AA contrast */
.team-card.is-off .team-mark {
  background: var(--ui-fill);
  color: var(--ui-muted);
}
.team-card.is-off .team-name {
  color: var(--ui-ink-2);
}
.team-mark {
  display: grid;
  width: 52px;
  height: 52px;
  place-items: center;
  border-radius: 16px;
  font: 600 21px var(--ui-font-display);
}
.team-main {
  min-width: 0;
}
.team-name {
  overflow: hidden;
  font: 600 17px / 1.3 var(--ui-font-display);
  letter-spacing: -0.01em;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.team-desc {
  display: -webkit-box;
  margin: 3px 0 0;
  overflow: hidden;
  font-size: 14px;
  line-height: 1.45;
  color: var(--ui-muted);
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
}
.go {
  width: 16px;
  height: 16px;
  color: var(--ui-faint);
}
.team-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  margin-top: 8px;
}
.team-acts {
  display: flex;
  align-items: center;
  gap: 6px;
}
.more-btn {
  display: grid;
  width: 34px;
  height: 34px;
  place-items: center;
  border: 0;
  border-radius: 50%;
  background: var(--ui-fill);
  color: var(--ui-ink-2);
  cursor: pointer;
  transition: background var(--ui-dur) var(--ui-ease);
}
.more-btn:hover {
  background: var(--ui-fill-strong);
}
.more-btn:disabled {
  cursor: not-allowed;
  opacity: 0.4;
}
.more-btn svg {
  width: 18px;
  height: 18px;
}

@media (max-width: 768px) {
  /* The whole card opens the team, so the phone keeps only the overflow menu, top right: no crowded action row */
  .team-card {
    grid-template-columns: 44px minmax(0, 1fr) auto;
    grid-template-areas: 'mark main acts';
    align-items: start;
    padding: 16px;
  }
  .team-mark {
    grid-area: mark;
    width: 44px;
    height: 44px;
    border-radius: 14px;
    font-size: 18px;
  }
  .team-main {
    grid-area: main;
  }
  .team-acts .go {
    display: none;
  }
  .team-acts {
    grid-area: acts;
    margin: -6px -8px 0 0;
  }
}

.team-card.is-deleting {
  opacity: 0.6;
  cursor: progress;
}
</style>
