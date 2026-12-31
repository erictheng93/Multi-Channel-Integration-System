/**
 * Member Edit Form Composable
 *
 * Provides form management, validation, and API integration for editing team members.
 *
 * Features:
 * - Form data management with dirty detection
 * - Input validation (required fields, email format)
 * - System Admin protection (cannot reset password for System Administration)
 * - Role change confirmation dialog
 * - Password reset with policy
 * - Team assignment changes (deferred save mode)
 * - Toast notifications for success/error states
 *
 * @module composables/team-management/useMemberEditForm
 */

import { ref, computed, watch, type Ref } from 'vue'
import type { ApiResponse, TeamMember, AgentTeamMembership, Team } from '@/types'
import { teamApi } from '@/api/team'
import { useToast } from '@/composables/useToast'
import { useConfirmDialog } from '@/composables/useConfirmDialog'
import { useTeamStore } from '@/stores/team'
import {
  addPendingTeam,
  applyPendingTeamChanges,
  removePendingTeam,
  setPrimaryTeamPending as buildSetPrimaryTeamPending
} from './memberEditTeamChanges'
import { applyMemberEdit } from './memberEditOptimistic'
import {
  getPasswordMatchStatus,
  isMemberEditFormValid,
  isMemberEditPasswordFormValid,
  validateMemberEditForm,
  validateMemberEditPasswordForm
} from './memberEditValidation'
import type {
  MemberEditFormData,
  MemberEditFormErrors,
  MemberEditPasswordErrors,
  MemberEditPasswordFormData,
  PasswordMatchStatus,
  PendingTeamChange,
  UseMemberEditFormReturn
} from './memberEditTypes'

export type {
  MemberEditFormData,
  MemberEditFormErrors,
  MemberEditPasswordErrors,
  MemberEditPasswordFormData,
  PendingTeamChange,
  UseMemberEditFormReturn
} from './memberEditTypes'

/** Production id of the built-in System Administration agent (agents.id). */
export const SYSTEM_ADMIN_AGENT_ID = 'admin-dacit-001'

/**
 * Member Edit Form Composable
 *
 * @param member - Reactive reference to the member being edited
 * @param allTeams - Reactive reference to all available teams
 * @param onSaveSuccess - Callback when save is successful
 * @returns Form management utilities and state
 *
 * @example
 * ```ts
 * const {
 * formData,
 * isDirty,
 * isFormValid,
 * saveChanges,
 * isSystemAdmin,
 * canResetPassword,
 * pendingTeamChanges,
 * addTeamToPending,
 * removeTeamFromPending
 * } = useMemberEditForm(memberRef, allTeamsRef, () => emit('save'))
 * ```
 */
export function useMemberEditForm(
  member: Ref<TeamMember | null>,
  _allTeams?: Ref<Team[]>, // Reserved for future use
  onSaveSuccess?: () => void
): UseMemberEditFormReturn {
  const { showSuccess, showError } = useToast()
  const { showWarning } = useConfirmDialog()

  // ==================== Form Data ====================

  const formData = ref<MemberEditFormData>({
    displayName: '',
    email: '',
    role: 'agent'
  })

  const passwordForm = ref<MemberEditPasswordFormData>({
    newPassword: '',
    confirmPassword: ''
  })

  // Original data for dirty detection
  const originalData = ref<MemberEditFormData>({
    displayName: '',
    email: '',
    role: 'agent'
  })

  // ==================== Team Changes (Deferred Mode) ====================

  /** Current teams from the server (original state) */
  const currentTeams = ref<AgentTeamMembership[]>([])

  /** Pending team changes to be applied on save */
  const pendingTeamChanges = ref<PendingTeamChange[]>([])

  /**
   * Computed display teams - applies pending changes to current teams
   */
  const displayTeams = computed<AgentTeamMembership[]>(() =>
    applyPendingTeamChanges(currentTeams.value, pendingTeamChanges.value)
  )

  /**
   * Check if there are pending team changes
   */
  const hasTeamChanges = computed(() => pendingTeamChanges.value.length > 0)

  /**
   * Initialize teams from loaded data
   */
  const initTeams = (teams: AgentTeamMembership[]) => {
    currentTeams.value = [...teams]
    pendingTeamChanges.value = []
  }

  /**
   * Add a team to pending changes
   */
  const addTeamToPending = (teamId: number, teamName: string) => {
    pendingTeamChanges.value = addPendingTeam(
      currentTeams.value,
      pendingTeamChanges.value,
      teamId,
      teamName
    )
  }

  /**
   * Remove a team from pending changes
   */
  const removeTeamFromPending = (teamId: number) => {
    pendingTeamChanges.value = removePendingTeam(
      currentTeams.value,
      pendingTeamChanges.value,
      teamId
    )
  }

  /**
   * Set a team as primary (pending)
   */
  const setPrimaryTeamPending = (teamId: number) => {
    pendingTeamChanges.value = buildSetPrimaryTeamPending(
      currentTeams.value,
      pendingTeamChanges.value,
      teamId
    )
  }

  // ==================== Validation Errors ====================

  const formErrors = ref<MemberEditFormErrors>({})
  const passwordErrors = ref<MemberEditPasswordErrors>({})

  // ==================== UI State ====================

  const isSaving = ref(false)
  const isResettingPassword = ref(false)
  const showPasswordSection = ref(false)

  // ==================== Computed Properties ====================

  /**
   * Check if the member is the System Administration account.
   * Matched by its stable agent id: loginId is the displayName on some API paths
   * ("System Administrator" in production) and the email on others.
   */
  const isSystemAdmin = computed(() => {
    if (!member.value) {return false}
    return (
      member.value.id === SYSTEM_ADMIN_AGENT_ID ||
      member.value.loginId === 'System Administration' ||
      member.value.email === 'admin@example.com'
    )
  })

  /**
   * Check if password can be reset (not System Admin)
   */
  const canResetPassword = computed(() => !isSystemAdmin.value)

  /**
   * Check if form has unsaved changes (profile or team changes)
   */
  const isDirty = computed(() => {
    const profileDirty =
      formData.value.displayName !== originalData.value.displayName ||
      formData.value.email !== originalData.value.email ||
      formData.value.role !== originalData.value.role

    return profileDirty || hasTeamChanges.value
  })

  /**
   * Check if the profile form is valid
   */
  const isFormValid = computed(() => isMemberEditFormValid(formData.value))

  /**
   * Check if password form is valid
   */
  const isPasswordFormValid = computed(() => isMemberEditPasswordFormValid(passwordForm.value))

  /**
   * Real-time password match status for immediate user feedback
   * - 'idle': No password entered yet, no feedback needed
   * - 'mismatch': Password entered but doesn't match confirm (show error)
   * - 'match': Passwords match (show success)
   */
  const passwordMatchStatus = computed<PasswordMatchStatus>(() =>
    getPasswordMatchStatus(passwordForm.value)
  )

  // ==================== Methods ====================

  /**
   * Initialize form with member data
   */
  const initForm = (memberData: TeamMember) => {
    const data: MemberEditFormData = {
      displayName: memberData.name || memberData.loginId || '',
      email: memberData.email || '',
      role: memberData.role
    }

    formData.value = { ...data }
    originalData.value = { ...data }

    // Reset password form
    passwordForm.value = {
      newPassword: '',
      confirmPassword: ''
    }

    // Reset errors
    formErrors.value = {}
    passwordErrors.value = {}

    // Close password section
    showPasswordSection.value = false

    // Reset team changes
    pendingTeamChanges.value = []
  }

  /**
   * Validate profile form and set errors
   */
  const validateForm = (): boolean => {
    const errors = validateMemberEditForm(formData.value)
    formErrors.value = errors
    return Object.keys(errors).length === 0
  }

  /**
   * Validate password form and set errors
   */
  const validatePasswordForm = (): boolean => {
    const errors = validateMemberEditPasswordForm(passwordForm.value)
    passwordErrors.value = errors
    return Object.keys(errors).length === 0
  }

  // ==================== Optimistic Update Helpers ====================

  /** Members whose save has not been answered yet */
  const savingIds = new Set<string>()

  /**
   * Send the edit and undo only the operations the server did not apply.
   * The modal is closed by now and the form may hold another member.
   */
  const executeBackgroundSave = async (
    memberId: string,
    changes: PendingTeamChange[],
    applied: ReturnType<typeof applyMemberEdit>,
    submitted: MemberEditFormData | null,
    previousForm: MemberEditFormData
  ): Promise<void> => {
    const failures: string[] = []
    let succeeded = 0
    let uncertain = false

    const attempt = async <T>(
      call: () => Promise<ApiResponse<T>>,
      fail: (_reason: string) => void
    ): Promise<ApiResponse<T> | null> => {
      try {
        const response = await call()
        if (response.success) {return response}
        fail(response.error || '未知錯誤')
      } catch (error) {
        console.error('[Background Save] Request failed:', error)
        // The request may have reached the server
        uncertain = true
        fail(error instanceof Error ? error.message : '網路錯誤')
      }
      return null
    }

    const failProfile = (reason: string) => {
      failures.push(`更新基本資料失敗: ${reason}`)
      applied.undoProfile()
      // Typed values stay in the form as unsaved changes, so they can be sent again
      if (member.value?.id === memberId) {originalData.value = { ...previousForm }}
    }
    const failTeam = (change: PendingTeamChange, reason: string) => {
      const name = applied.teamName(change.teamId)
      if (change.type === 'add') {
        failures.push(`加入團隊「${name}」失敗: ${reason}`)
        applied.undoAdd(change.teamId)
      } else if (change.type === 'remove') {
        failures.push(`離開團隊「${name}」失敗: ${reason}`)
        applied.undoRemove(change.teamId)
      } else {
        failures.push(`設定主要團隊「${name}」失敗: ${reason}`)
        applied.undoPrimary()
      }
      if (member.value?.id === memberId) {
        currentTeams.value = [...(useTeamStore().members?.find(m => m.id === memberId)?.teams ?? [])]
      }
    }

    const single = async <T>(call: () => Promise<ApiResponse<T>>, fail: (_reason: string) => void) => {
      if (await attempt(call, fail)) {succeeded++}
    }

    const adds = changes.filter(c => c.type === 'add')
    const calls: Promise<void>[] = []

    if (submitted) {
      calls.push(single(
        () => teamApi.updateMember(memberId, {
          displayName: submitted.displayName.trim(),
          email: submitted.email.trim(),
          role: submitted.role
        } as Partial<TeamMember>),
        failProfile
      ))
    }

    if (adds.length > 1) {
      calls.push((async () => {
        const response = await attempt(
          () => teamApi.joinMultipleTeams(memberId, adds.map(c => c.teamId), 'member'),
          reason => adds.forEach(c => failTeam(c, reason))
        )
        if (!response) {return}
        const errors = response.data?.errors ?? []
        for (const change of adds) {
          const failed = errors.find(e => e.teamId === change.teamId)
          if (failed) {failTeam(change, failed.error)} else {succeeded++}
        }
      })())
    }

    for (const change of changes) {
      if (change.type === 'add' && adds.length === 1) {
        calls.push(single(
          () => teamApi.joinTeam(memberId, change.teamId, { roleInTeam: 'member' }),
          reason => failTeam(change, reason)
        ))
      } else if (change.type === 'remove') {
        calls.push(single(() => teamApi.leaveTeam(memberId, change.teamId), reason => failTeam(change, reason)))
      }
    }

    await Promise.all(calls)

    // Last: the new primary may be a team that was only just joined
    const primary = changes.find(c => c.type === 'set-primary')
    if (primary) {
      await single(() => teamApi.setPrimaryTeam(memberId, primary.teamId), reason => failTeam(primary, reason))
    }

    if (failures.length === 0) {
      showSuccess('儲存成功', '成員資料已更新')
    } else if (succeeded > 0) {
      showError('部分儲存失敗', `${failures.join('\n')}\n\n其他變更已儲存`)
    } else {
      showError('儲存失敗', failures.join('\n'))
    }

    if (uncertain) {await useTeamStore().loadMembers({ silent: true })}
  }

  /**
   * Save changes to member profile and team assignments
   *
   * Validates and confirms, writes the store at once, then sends in the background.
   * Success is reported only after the server answers.
   */
  const saveChanges = async (): Promise<boolean> => {
    if (!member.value) {return false}

    // ========== Step 1: Validate form (blocking) ==========
    if (!validateForm()) {
      return false
    }

    // ========== Step 2: Role change confirmation (blocking) ==========
    if (formData.value.role !== originalData.value.role) {
      const roleChangingTo = formData.value.role === 'admin' ? '管理員' : '客服人員'
      const roleChangingFrom = originalData.value.role === 'admin' ? '管理員' : '客服人員'

      let message: string
      if (formData.value.role === 'admin') {
        message = '將此成員升級為管理員將授予完整系統管理權限。\n\n確定要繼續嗎？'
      } else {
        message = `將此成員從${roleChangingFrom}降級為${roleChangingTo}將移除管理權限。\n\n確定要繼續嗎？`
      }

      const confirmed = await showWarning('確認角色變更', message, {
        confirmText: '確認變更',
        cancelText: '取消'
      })

      if (!confirmed) {
        return false
      }
    }

    const memberId = member.value.id
    if (savingIds.has(memberId)) {
      showError('儲存中', '上一次的變更尚未完成，請稍候再試')
      return false
    }

    const profileDirty =
      formData.value.displayName !== originalData.value.displayName ||
      formData.value.email !== originalData.value.email ||
      formData.value.role !== originalData.value.role

    if (!profileDirty && !hasTeamChanges.value) {
      showSuccess('沒有變更', '資料沒有變動')
      return true
    }

    const changes = [...pendingTeamChanges.value]
    const submitted = profileDirty ? { ...formData.value } : null
    const previousForm = { ...originalData.value }

    // ========== Step 3: Optimistically update Store (instant!) ==========
    const applied = applyMemberEdit(useTeamStore(), memberId, {
      profile: submitted
        ? { name: submitted.displayName.trim(), email: submitted.email.trim(), role: submitted.role }
        : undefined,
      add: changes.filter(c => c.type === 'add'),
      remove: changes.filter(c => c.type === 'remove').map(c => c.teamId),
      primary: changes.find(c => c.type === 'set-primary')?.teamId,
      knownTeams: currentTeams.value
    })

    originalData.value = { ...formData.value }
    currentTeams.value = [...displayTeams.value]
    pendingTeamChanges.value = []
    onSaveSuccess?.()

    // ========== Step 4: Send in the background; the result toasts when it arrives ==========
    savingIds.add(memberId)
    void executeBackgroundSave(memberId, changes, applied, submitted, previousForm)
      .finally(() => savingIds.delete(memberId))

    return true
  }

  /**
   * Reset member password
   */
  const resetPassword = async (): Promise<boolean> => {
    if (!member.value || !canResetPassword.value) {return false}

    // Validate password form first
    if (!validatePasswordForm()) {
      return false
    }

    isResettingPassword.value = true

    try {
      const response = await teamApi.resetPasswordWithPolicy(member.value.id, {
        newPassword: passwordForm.value.newPassword,
        policy: 'changeable'
      })

      if (response.success) {
        showSuccess('密碼重設成功', '新密碼已設定')

        // Clear password form
        passwordForm.value = {
          newPassword: '',
          confirmPassword: ''
        }
        passwordErrors.value = {}

        // Close password section
        showPasswordSection.value = false

        return true
      } else {
        showError('密碼重設失敗', response.error || '無法重設密碼')
        return false
      }
    } catch (error) {
      console.error('Reset password failed:', error)
      showError('密碼重設失敗', '發生錯誤，請稍後再試')
      return false
    } finally {
      isResettingPassword.value = false
    }
  }

  /**
   * Reset form to original values
   */
  const resetForm = () => {
    formData.value = { ...originalData.value }
    passwordForm.value = {
      newPassword: '',
      confirmPassword: ''
    }
    formErrors.value = {}
    passwordErrors.value = {}
    showPasswordSection.value = false
    // Reset pending team changes
    pendingTeamChanges.value = []
  }

  /**
   * Toggle password section visibility
   */
  const togglePasswordSection = () => {
    showPasswordSection.value = !showPasswordSection.value
    if (!showPasswordSection.value) {
      // Clear password form when closing
      passwordForm.value = {
        newPassword: '',
        confirmPassword: ''
      }
      passwordErrors.value = {}
    }
  }

  // ==================== Watchers ====================

  /**
   * Watch for member changes and reinitialize form
   */
  watch(
    () => member.value,
    newMember => {
      if (newMember) {
        initForm(newMember)
      }
    },
    { immediate: true }
  )

  // ==================== Return ====================

  return {
    // Form data
    formData,
    passwordForm,

    // Validation
    formErrors,
    passwordErrors,
    isFormValid,
    isPasswordFormValid,
    passwordMatchStatus,

    // State
    isDirty,
    isSaving,
    isResettingPassword,
    showPasswordSection,

    // System Admin protection
    isSystemAdmin,
    canResetPassword,

    // Team changes (deferred mode)
    pendingTeamChanges,
    currentTeams,
    displayTeams,
    hasTeamChanges,
    addTeamToPending,
    removeTeamFromPending,
    setPrimaryTeamPending,
    initTeams,

    // Methods
    initForm,
    validateForm,
    validatePasswordForm,
    saveChanges,
    resetPassword,
    resetForm,
    togglePasswordSection
  }
}
