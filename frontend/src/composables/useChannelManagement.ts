import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { channelsApi, parseConfig, parseStats, parseWebhookConfig } from '@/api/channels'
import type { ChannelIntegration, ChannelPlatform } from '@/api/channels'
import { ROLES } from '@/constants/roles'
import { useAuthStore } from '@/stores/auth'
import { useToast } from '@/composables/useToast'
import { useConfirmDialog } from '@/composables/useConfirmDialog'

export function useChannelManagement() {
  const authStore = useAuthStore()
  const router = useRouter()
  const { showSuccess, showError, showInfo } = useToast()
  const { showDanger } = useConfirmDialog()

  const channels = ref<ChannelIntegration[]>([])
  const isLoading = ref(false)
  const loadFailed = ref(false)
  const selectedPlatform = ref<ChannelPlatform | null>(null)
  const showConfigDialog = ref(false)
  const showDetailsModal = ref(false)
  const selectedChannel = ref<ChannelIntegration | undefined>(undefined)
  const activeDropdown = ref<number | null>(null)
  // One pending write per channel
  const busy = ref(new Map<number, 'toggle' | 'verify' | 'delete'>())
  const findChannel = (id: number) => channels.value.find(ch => ch.id === id)
  const errorText = (error: unknown) => (error instanceof Error ? error.message : '未知錯誤')

  const filteredChannels = computed(() => {
    if (selectedPlatform.value === null) {
      return channels.value
    }
    return channels.value.filter(ch => ch.platform === selectedPlatform.value)
  })

  const loadChannels = async () => {
    isLoading.value = true
    loadFailed.value = false
    try {
      const response = await channelsApi.list()
      if (response.success) {
        channels.value = response.data
      } else {
        loadFailed.value = true
      }
    } catch (error) {
      loadFailed.value = true
      console.error('Failed to load channels:', error)
    } finally {
      isLoading.value = false
    }
  }

  const refreshChannels = () => {
    loadChannels()
  }

  const filterByPlatform = (platform: ChannelPlatform | null) => {
    selectedPlatform.value = platform
  }

  const getChannelCount = (platform: ChannelPlatform): number => {
    return channels.value.filter(ch => ch.platform === platform).length
  }

  const getPlatformIcon = (platform: ChannelPlatform): string => {
    const icons = {
      line: '',
      facebook: '',
      whatsapp: '',
      shopee: ''
    }
    return icons[platform] || ''
  }

  const getPlatformName = (platform: ChannelPlatform): string => {
    const names = {
      line: 'LINE',
      facebook: 'Facebook',
      whatsapp: 'WhatsApp',
      shopee: '蝦皮'
    }
    return names[platform] || platform
  }

  const getChannelId = (channel: ChannelIntegration): string => {
    const config = parseConfig(channel)
    if (channel.platform === 'line') { return config.channelId || 'N/A' }
    if (channel.platform === 'facebook') { return config.pageId || 'N/A' }
    if (channel.platform === 'whatsapp') { return config.phoneNumber || 'N/A' }
    if (channel.platform === 'shopee') { return config.shopId === undefined ? 'N/A' : String(config.shopId) }
    return 'N/A'
  }

  const getWebhookUrl = (channel: ChannelIntegration): string => {
    const webhookCfg = parseWebhookConfig(channel)
    return webhookCfg.url || ''
  }

  const getStats = (channel: ChannelIntegration) => {
    return parseStats(channel)
  }

  const formatDate = (dateStr: string): string => {
    const date = new Date(dateStr)
    return date.toLocaleString('zh-TW')
  }

  const openAddChannelDialog = () => {
    selectedChannel.value = undefined
    showConfigDialog.value = true
  }

  const closeConfigDialog = () => {
    showConfigDialog.value = false
    selectedChannel.value = undefined
  }

  // Also called after an edit, so an existing card is replaced; the dialog closes itself
  const handleChannelCreated = (channel: ChannelIntegration) => {
    const index = channels.value.findIndex(ch => ch.id === channel.id)
    if (index === -1) {
      channels.value.unshift(channel)
    } else {
      channels.value[index] = { ...channels.value[index], ...channel }
    }
  }

  const markVerified = (channelId: number) => {
    const channel = findChannel(channelId)
    if (channel) { channel.isVerified = true }
  }

  const toggleDropdown = (channelId: number) => {
    activeDropdown.value = activeDropdown.value === channelId ? null : channelId
  }

  const viewChannelDetails = (channel: ChannelIntegration) => {
    selectedChannel.value = channel
    showDetailsModal.value = true
    activeDropdown.value = null
  }

  const toggleChannelStatus = async (channel: ChannelIntegration) => {
    const { id } = channel
    if (busy.value.has(id)) { return }
    busy.value.set(id, 'toggle')
    // Optimistic: flip now, roll back if the server refuses
    const next = !channel.isActive
    channel.isActive = next
    try {
      const response = await channelsApi.update(id, { isActive: next })
      if (!response.success) { throw new Error(response.error) }
      showSuccess(next ? '頻道已啟用' : '頻道已停用')
    } catch (error) {
      const current = findChannel(id)
      if (current && current.isActive === next) { current.isActive = !next }
      console.error('Failed to toggle channel status:', error)
      showError('切換頻道狀態失敗', errorText(error))
    } finally {
      busy.value.delete(id)
    }
  }

  const verifyChannel = async (channel: ChannelIntegration) => {
    activeDropdown.value = null
    const { id } = channel
    if (busy.value.has(id)) { return }
    busy.value.set(id, 'verify')
    try {
      const response = await channelsApi.verify(id)
      if (response.verified) {
        markVerified(id)
        showSuccess('頻道驗證成功！')
      } else {
        showError('驗證失敗', response.message)
      }
    } catch (error: unknown) {
      showError('驗證錯誤', errorText(error))
    } finally {
      busy.value.delete(id)
    }
  }

  const viewStats = async (channel: ChannelIntegration) => {
    activeDropdown.value = null
    try {
      const response = await channelsApi.getStats(channel.id)
      if (response.success && response.data) {
        showInfo('統計資料', `發送：${response.data.totalMessagesSent}，接收：${response.data.totalMessagesReceived}`)
      } else {
        showError('載入統計失敗', response.error)
      }
    } catch (error) {
      console.error('Failed to load stats:', error)
      showError('載入統計失敗', errorText(error))
    }
  }

  const editChannel = (channel: ChannelIntegration) => {
    selectedChannel.value = channel
    showConfigDialog.value = true
    activeDropdown.value = null
  }

  const deleteChannel = async (channel: ChannelIntegration) => {
    activeDropdown.value = null
    const { id } = channel
    if (busy.value.has(id)) { return }
    const confirmed = await showDanger('刪除頻道', `確定要刪除頻道「${getPlatformName(channel.platform)}」嗎？`, { confirmText: '刪除' })
    if (!confirmed || busy.value.has(id)) { return }
    busy.value.set(id, 'delete')
    try {
      const response = await channelsApi.delete(id)
      if (!response.success) { throw new Error(response.error) }
      channels.value = channels.value.filter(ch => ch.id !== id)
      showSuccess('頻道已刪除')
    } catch (error) {
      console.error('Failed to delete channel:', error)
      showError('刪除失敗', errorText(error))
    } finally {
      busy.value.delete(id)
    }
  }

  const copyWebhookUrl = async (channel: ChannelIntegration) => {
    const url = getWebhookUrl(channel)
    if (!url) {
      showError('Webhook URL 不可用')
      return
    }

    try {
      await navigator.clipboard.writeText(url)
      showSuccess('Webhook URL 已複製到剪貼簿')
    } catch (error) {
      console.error('Failed to copy webhook URL:', error)
      showError('複製失敗', errorText(error))
    }
  }

  const closeDropdown = () => {
    activeDropdown.value = null
  }

  onMounted(() => {
    if (authStore.currentAgent?.role !== ROLES.ADMIN) {
      router.push('/conversations')
      return
    }
    loadChannels()

    if (typeof document !== 'undefined') {
      document.addEventListener('click', closeDropdown)
    }
  })

  onBeforeUnmount(() => {
    if (typeof document !== 'undefined') {
      document.removeEventListener('click', closeDropdown)
    }
  })

  return {
    activeDropdown,
    busy,
    channels,
    closeConfigDialog,
    copyWebhookUrl,
    deleteChannel,
    editChannel,
    filterByPlatform,
    filteredChannels,
    formatDate,
    getChannelCount,
    getChannelId,
    getPlatformIcon,
    getPlatformName,
    getStats,
    getWebhookUrl,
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
  }
}
