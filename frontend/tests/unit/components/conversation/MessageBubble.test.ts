/**
 * MessageBubble.vue Unit Tests
 *
 * Tests:
 * - Basic rendering for text, image, and file message types
 * - Customer vs agent message alignment/styling (incoming vs outgoing)
 * - System message rendering
 * - Timestamp display
 * - Sender info display
 * - Message status indicators (sending, delivered, failed)
 * - Action buttons (copy, recall)
 * - Upload progress display
 * - Props validation and defaults
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import MessageBubble from '@/components/conversation/MessageBubble.vue'
import type { Message } from '@/types'

// ============================================================================
// Mocks
// ============================================================================

// Mock composables/message
vi.mock('@/composables/message', () => {
  const { ref, computed } = require('vue')

  return {
    useMessageTime: () => ({
      formatTime: (ts: unknown) => {
        if (!ts) {return ''}
        const d = new Date(typeof ts === 'number' ? ts : String(ts))
        return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
      },
    }),
    useMessageAttachment: (props: { value: { message: Message; attachmentUrl?: string; attachmentName?: string; attachmentSize?: number } }) => {
      const isFile = computed(() => props.value?.message?.messageType === 'file')
      const url = computed(() => props.value?.attachmentUrl || null)
      const name = computed(() => props.value?.attachmentName || '附件')
      const size = computed(() => props.value?.attachmentSize || 0)
      const docAttachment = computed(() =>
        isFile.value && url.value
          ? [{ id: 'att-1', filename: name.value, mimeType: 'application/octet-stream', fileSize: size.value, fileUrl: url.value }]
          : [],
      )
      return {
        attachmentUrl: url,
        attachmentName: name,
        attachmentSize: size,
        fileAttachments: docAttachment,
        imageAttachments: computed(() => []),
        videoAttachments: computed(() => []),
        documentAttachments: docAttachment,
        hasMultipleAttachments: computed(() => false),
        isFileOnlyContent: computed(() => isFile.value && !props.value?.message?.content),
        messageStatus: computed(() => props.value?.message?.deliveryStatus || 'sent'),
        downloadFile: vi.fn(),
        downloadAttachment: vi.fn(),
        handleAttachmentPreview: vi.fn(),
        isAttachmentPending: vi.fn(() => false),
        getAttachmentStatusClass: vi.fn(() => ''),
      }
    },
    useMessageActions: (
      _props: unknown,
      emitters: Record<string, (..._args: unknown[]) => void>,
    ) => ({
      showActions: ref(false),
      showActionsMenu: ref(false),
      handleRightClick: vi.fn(),
      toggleActionsMenu: vi.fn(),
      copyMessage: vi.fn(() => emitters.copy?.({} as Message)),
      recallMessage: vi.fn(() => emitters.recall?.({} as Message)),
      handleRetry: vi.fn(() => emitters.retry?.('msg-1')),
      handleTouchStart: vi.fn(),
      handleTouchEnd: vi.fn(),
      handleTouchMove: vi.fn(),
    }),
    useMessageSticker: () => ({
      stickerMetadata: ref(null),
      stickerUrls: ref([]),
      stickerImageUrl: ref(null),
      currentStickerUrlIndex: ref(0),
      stickerLoadError: ref(false),
      stickerLoading: ref(false),
      onStickerLoadStart: vi.fn(),
      onStickerError: vi.fn(),
      onStickerLoad: vi.fn(),
    }),
    useMessageContent: (props: { value: { message: Message } }) => ({
      processedMessageContent: computed(
        () => props.value?.message?.content || '',
      ),
      actualMessageType: computed(
        () => props.value?.message?.messageType || 'text',
      ),
    }),
    useVideoPlayer: () => ({
      showVideoPreview: ref(false),
      previewVideoAttachment: ref(null),
      openVideoPreview: vi.fn(),
      closeVideoPreview: vi.fn(),
    }),
    useRecallCountdown: (message: { value: Message }) => {
      const isBuffered = computed(() => {
        const m = message.value
        if (m?.metadata?.isRecalled === true) {return false}
        return (m?.deliveryStatus ?? m?.status) === 'buffered' && !!m?.recallDeadline
      })
      const remainingSeconds = computed(() => {
        if (!isBuffered.value || !message.value?.recallDeadline) {return 0}
        return Math.max(0, Math.ceil((new Date(message.value.recallDeadline).getTime() - Date.now()) / 1000))
      })
      return {
        isRecallable: computed(() => isBuffered.value && remainingSeconds.value > 0),
        isAwaitingDelivery: computed(() => isBuffered.value && remainingSeconds.value <= 0),
        remainingSeconds,
        countdownLabel: computed(() => {
          const total = remainingSeconds.value
          return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`
        }),
      }
    },
  }
})

// Mock utilities
vi.mock('@/utils/message', () => ({
  formatFileSize: (bytes: number) => {
    if (bytes < 1024) {return `${bytes} B`}
    return `${(bytes / 1024).toFixed(1)} KB`
  },
  getFileExtension: (filename: string) => {
    const ext = filename.split('.').pop()
    return ext ? `.${ext.toUpperCase()}` : ''
  },
  getFileTypeClass: () => 'file-type-default',
  isImageFile: () => false,
}))

// Mock sub-components
vi.mock('@/components/ui/SafeHtmlRenderer.vue', () => ({
  default: {
    name: 'SafeHtmlRenderer',
    props: ['html'],
    template: '<div class="safe-html" v-html="html"></div>',
  },
}))

vi.mock('@/components/file/FileAttachmentCard.vue', () => ({
  default: {
    name: 'FileAttachmentCard',
    props: ['attachment', 'compact'],
    template: '<div class="file-attachment-card">{{ attachment?.filename }}</div>',
  },
}))

vi.mock('@/components/media/VideoPlayer.vue', () => ({
  default: {
    name: 'VideoPlayer',
    props: ['attachment', 'messageStatus', 'showStatus'],
    template: '<div class="video-player"></div>',
  },
}))

vi.mock('@/components/media/VideoPreviewModal.vue', () => ({
  default: {
    name: 'VideoPreviewModal',
    props: ['show', 'attachment', 'downloadAttachment'],
    template: '<div class="video-preview-modal" v-if="show"></div>',
  },
}))

vi.mock('@/components/conversation/support/ImagePreviewModal.vue', () => ({
  default: {
    name: 'ImagePreviewModal',
    props: ['show', 'imageUrl', 'imageName', 'imageSize'],
    template: '<div class="image-preview-modal" v-if="show"></div>',
  },
}))

// Mock icon components
vi.mock('@/components/icons', () => ({
  CheckIcon: { template: '<svg class="check-icon" />' },
  XIcon: { template: '<svg class="x-icon" />' },
  SearchIcon: { template: '<svg class="search-icon" />' },
  DownloadIcon: { template: '<svg class="download-icon" />' },
  FileIcon: { template: '<svg class="file-icon" />' },
  ImageIcon: { template: '<svg class="image-icon" />' },
  CopyIcon: { template: '<svg class="copy-icon" />' },
  MoreVerticalIcon: { template: '<svg class="more-icon" />' },
  TrashIcon: { template: '<svg class="trash-icon" />' },
}))

// ============================================================================
// Helpers
// ============================================================================

const NOW = new Date('2026-03-06T10:30:00Z')

function createMessage(overrides: Partial<Message> = {}): Message {
  return {
    id: 'msg-1',
    conversationId: 'conv-1',
    senderType: 'customer',
    senderId: 'user-1',
    content: 'Hello, world!',
    messageType: 'text',
    platform: 'line',
    timestamp: NOW.getTime(),
    createdAt: NOW.toISOString(),
    ...overrides,
  } as Message
}

function mountBubble(
  messageOverrides: Partial<Message> = {},
  propsOverrides: Record<string, unknown> = {},
  options: { attachTo?: HTMLElement } = {},
) {
  return mount(MessageBubble, {
    ...options,
    props: {
      message: createMessage(messageOverrides),
      ...propsOverrides,
    },
  })
}

// ============================================================================
// Tests
// ============================================================================

describe('MessageBubble.vue', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  // --------------------------------------------------------------------------
  // Basic Rendering
  // --------------------------------------------------------------------------

  describe('Basic rendering', () => {
    it('renders the root element with message-bubble class', () => {
      const wrapper = mountBubble()
      expect(wrapper.classes()).toContain('message-bubble')
    })

    it('renders text message content via SafeHtmlRenderer', () => {
      const wrapper = mountBubble({ content: 'Test message content' })
      const renderer = wrapper.find('.safe-html.message-text')
      expect(renderer.exists()).toBe(true)
      expect(renderer.html()).toContain('Test message content')
    })

    it('renders image message when type is image and attachmentUrl is provided', () => {
      const wrapper = mountBubble(
        { messageType: 'image', content: '' },
        { attachmentUrl: 'https://example.com/image.png', attachmentName: 'photo.png' },
      )
      const media = wrapper.find('.message-media')
      expect(media.exists()).toBe(true)
      const img = wrapper.find('img.message-image-content')
      expect(img.exists()).toBe(true)
      expect(img.attributes('src')).toBe('https://example.com/image.png')
    })

    it('renders file message when type is file and attachmentUrl is provided', () => {
      const wrapper = mountBubble(
        { messageType: 'file', content: '' },
        {
          attachmentUrl: 'https://example.com/doc.pdf',
          attachmentName: 'doc.pdf',
          attachmentSize: 2048,
        },
      )
      // File rendering is delegated to FileAttachmentCard component
      const fileCard = wrapper.find('.file-attachment-card')
      expect(fileCard.exists()).toBe(true)
      expect(fileCard.text()).toContain('doc.pdf')
    })

    it('renders FileAttachmentCard for each document attachment', () => {
      const wrapper = mountBubble(
        { messageType: 'file', content: '' },
        {
          attachmentUrl: 'https://example.com/doc.pdf',
          attachmentName: 'doc.pdf',
          attachmentSize: 2048,
        },
      )
      const cards = wrapper.findAll('.file-attachment-card')
      expect(cards.length).toBe(1)
    })

    it('wraps file attachments in message-file-attachments container', () => {
      const wrapper = mountBubble(
        { messageType: 'file', content: '' },
        {
          attachmentUrl: 'https://example.com/doc.pdf',
          attachmentName: 'report.pdf',
          attachmentSize: 1024,
        },
      )
      const container = wrapper.find('.message-file-attachments')
      expect(container.exists()).toBe(true)
    })
  })

  // --------------------------------------------------------------------------
  // Incoming vs Outgoing (Customer vs Agent)
  // --------------------------------------------------------------------------

  describe('Incoming vs Outgoing messages', () => {
    it('applies message-incoming class for customer messages', () => {
      const wrapper = mountBubble({ senderType: 'customer' })
      expect(wrapper.classes()).toContain('message-incoming')
      expect(wrapper.classes()).not.toContain('message-outgoing')
    })

    it('applies message-outgoing class for agent messages', () => {
      const wrapper = mountBubble({ senderType: 'agent' })
      expect(wrapper.classes()).toContain('message-outgoing')
      expect(wrapper.classes()).not.toContain('message-incoming')
    })

    it('applies message-delivered class for delivered outgoing messages', () => {
      const wrapper = mountBubble({ senderType: 'agent', deliveryStatus: 'delivered' })
      expect(wrapper.classes()).toContain('message-delivered')
    })

    it('applies message-failed class when the delivery status is failed', () => {
      const wrapper = mountBubble({ senderType: 'agent', deliveryStatus: 'failed' })
      expect(wrapper.classes()).toContain('message-failed')
      expect(wrapper.classes()).not.toContain('message-delivered')
    })

    it('does not apply delivered/failed classes for incoming messages', () => {
      const wrapper = mountBubble({ senderType: 'customer', deliveryStatus: 'failed' })
      // incoming messages should not have message-failed
      expect(wrapper.classes()).not.toContain('message-failed')
      expect(wrapper.classes()).not.toContain('message-delivered')
    })
  })

  // --------------------------------------------------------------------------
  // System Messages
  // --------------------------------------------------------------------------

  describe('System messages', () => {
    it('renders system message as outgoing (auto-replies are agent-side)', () => {
      const wrapper = mountBubble({ senderType: 'system', content: 'System notification' })
      expect(wrapper.classes()).toContain('message-outgoing')
      expect(wrapper.classes()).not.toContain('message-incoming')
    })

    it('displays system message content', () => {
      const wrapper = mountBubble({ senderType: 'system', content: 'Conversation assigned' })
      expect(wrapper.text()).toContain('Conversation assigned')
    })
  })

  // --------------------------------------------------------------------------
  // Sender Info
  // --------------------------------------------------------------------------

  describe('Sender info', () => {
    it('shows sender info for incoming messages when showSender is true', () => {
      const wrapper = mountBubble(
        { senderType: 'customer', senderName: 'Alice' },
        { showSender: true },
      )
      const senderInfo = wrapper.find('.sender-info')
      expect(senderInfo.exists()).toBe(true)
      expect(wrapper.find('.sender-name').text()).toBe('Alice')
    })

    it('hides sender info when showSender is false (default)', () => {
      const wrapper = mountBubble({ senderType: 'customer', senderName: 'Alice' })
      expect(wrapper.find('.sender-info').exists()).toBe(false)
    })

    it('does not show sender info for outgoing messages even if showSender is true', () => {
      const wrapper = mountBubble(
        { senderType: 'agent', senderName: 'Bob' },
        { showSender: true },
      )
      expect(wrapper.find('.sender-info').exists()).toBe(false)
    })

    it('displays sender initials from name', () => {
      const wrapper = mountBubble(
        { senderType: 'customer', senderName: 'Charlie' },
        { showSender: true },
      )
      expect(wrapper.find('.sender-avatar').text()).toBe('C')
    })

    it('defaults sender name for customer when senderName is not provided', () => {
      const wrapper = mountBubble(
        { senderType: 'customer' },
        { showSender: true },
      )
      // Defaults to the Chinese label for customer
      expect(wrapper.find('.sender-name').text()).toContain('客戶')
    })
  })

  // --------------------------------------------------------------------------
  // Timestamp
  // --------------------------------------------------------------------------

  describe('Timestamp display', () => {
    it('displays formatted time from timestamp', () => {
      const wrapper = mountBubble({ timestamp: new Date('2026-03-06T14:30:00Z').getTime() })
      const timeEl = wrapper.find('time.message-time')
      expect(timeEl.exists()).toBe(true)
      // The mock formatTime returns HH:MM
      expect(timeEl.text()).toMatch(/\d{2}:\d{2}/)
    })

    it('renders the time element', () => {
      const wrapper = mountBubble()
      expect(wrapper.find('.message-time').exists()).toBe(true)
    })
  })

  // --------------------------------------------------------------------------
  // Agent Attribution
  // --------------------------------------------------------------------------

  describe('Agent attribution', () => {
    it('shows agent name for outgoing messages with senderName', () => {
      const wrapper = mountBubble({ senderType: 'agent', senderName: 'Agent Smith' })
      const attribution = wrapper.find('.agent-attribution')
      expect(attribution.exists()).toBe(true)
      expect(attribution.text()).toBe('Agent Smith')
    })

    it('does not show agent attribution for incoming messages', () => {
      const wrapper = mountBubble({ senderType: 'customer', senderName: 'Customer A' })
      expect(wrapper.find('.agent-attribution').exists()).toBe(false)
    })

    it('does not show agent attribution when senderName is empty', () => {
      const wrapper = mountBubble({ senderType: 'agent' })
      expect(wrapper.find('.agent-attribution').exists()).toBe(false)
    })
  })

  // --------------------------------------------------------------------------
  // Message Status Indicators
  // --------------------------------------------------------------------------

  describe('Message status indicators', () => {
    it('shows status indicator only for outgoing messages', () => {
      const wrapper = mountBubble({ senderType: 'agent' })
      expect(wrapper.find('.message-status').exists()).toBe(true)
    })

    it('does not show status indicator for incoming messages', () => {
      const wrapper = mountBubble({ senderType: 'customer' })
      expect(wrapper.find('.message-status').exists()).toBe(false)
    })

    it('shows delivered check icon for delivered messages', () => {
      const wrapper = mountBubble(
        { senderType: 'agent', deliveryStatus: 'delivered' },
      )
      expect(wrapper.find('.status-delivered').exists()).toBe(true)
    })

    // Regression: the list always rendered bubbles as delivered, so a failed send (e.g. Shopee
    // 「尚未開通」) showed ✓ and hid the reason and retry button.
    it('shows ✗, the server reason and retry for a failed send, never ✓', () => {
      const wrapper = mountBubble({
        senderType: 'agent',
        deliveryStatus: 'failed',
        metadata: { error: '尚未開通 Shopee Chat API 發訊權限' },
      })
      expect(wrapper.find('.status-failed-wrapper').exists()).toBe(true)
      expect(wrapper.find('.failed-reason').text()).toBe('尚未開通 Shopee Chat API 發訊權限')
      expect(wrapper.find('.status-delivered').exists()).toBe(false)
    })

    it('reads the failure reason from string metadata too (conversation-room endpoint)', () => {
      const wrapper = mountBubble({
        senderType: 'agent',
        deliveryStatus: 'failed',
        metadata: JSON.stringify({ error: '蝦皮發送失敗（x）' }) as unknown as Message['metadata'],
      })
      expect(wrapper.find('.failed-reason').text()).toBe('蝦皮發送失敗（x）')
    })

    it('shows failed icon for failed delivery status', () => {
      const wrapper = mountBubble(
        {
          senderType: 'agent',
          deliveryStatus: 'failed',
          status: 'failed',
        },
      )
      const failedWrapper = wrapper.find('.status-failed-wrapper')
      expect(failedWrapper.exists()).toBe(true)
    })

    it('shows retry button for failed messages', () => {
      const wrapper = mountBubble(
        {
          senderType: 'agent',
          deliveryStatus: 'failed',
          status: 'failed',
        },
      )
      const retryBtn = wrapper.find('.retry-btn')
      expect(retryBtn.exists()).toBe(true)
    })

    it('offers no retry on a failed message that was already resent', () => {
      const wrapper = mountBubble({
        senderType: 'agent',
        deliveryStatus: 'failed',
        metadata: JSON.stringify({ error: 'x', retriedBy: 'msg-2' }) as unknown as Message['metadata'],
      })
      expect(wrapper.find('.retry-btn').exists()).toBe(false)
      expect(wrapper.find('.failed-reason').text()).toBe('已重新傳送')
    })
  })

  // --------------------------------------------------------------------------
  // Upload Progress
  // --------------------------------------------------------------------------

  describe('File attachment status indicators', () => {
    it('renders attachment status indicator for file messages', () => {
      const wrapper = mountBubble(
        { messageType: 'file', content: '' },
        {
          attachmentUrl: 'https://example.com/file.zip',
          attachmentName: 'file.zip',
          attachmentSize: 5000,
        },
      )
      const statusIndicator = wrapper.find('.attachment-status-indicator')
      expect(statusIndicator.exists()).toBe(true)
    })

    it('shows success status for sent file messages', () => {
      const wrapper = mountBubble(
        { messageType: 'file', content: '' },
        {
          attachmentUrl: 'https://example.com/file.zip',
          attachmentName: 'file.zip',
          attachmentSize: 5000,
        },
      )
      const successIcon = wrapper.find('.status-icon.success')
      expect(successIcon.exists()).toBe(true)
    })

    it('renders FileAttachmentCard inside attachment-wrapper', () => {
      const wrapper = mountBubble(
        { messageType: 'file', content: '' },
        {
          attachmentUrl: 'https://example.com/file.zip',
          attachmentName: 'file.zip',
          attachmentSize: 1000,
        },
      )
      const wrapperEl = wrapper.find('.attachment-wrapper')
      expect(wrapperEl.exists()).toBe(true)
      expect(wrapperEl.find('.file-attachment-card').exists()).toBe(true)
    })
  })

  // --------------------------------------------------------------------------
  // CSS Classes based on message type
  // --------------------------------------------------------------------------

  describe('CSS classes based on message type', () => {
    it('applies message-image class for image messages', () => {
      const wrapper = mountBubble(
        { messageType: 'image' },
        { attachmentUrl: 'https://example.com/img.png' },
      )
      expect(wrapper.classes()).toContain('message-image')
    })

    it('applies message-file class for file messages', () => {
      const wrapper = mountBubble(
        { messageType: 'file' },
        { attachmentUrl: 'https://example.com/doc.pdf', attachmentName: 'doc.pdf' },
      )
      expect(wrapper.classes()).toContain('message-file')
    })

    it('does not apply message-image or message-file for text messages', () => {
      const wrapper = mountBubble({ messageType: 'text' })
      expect(wrapper.classes()).not.toContain('message-image')
      expect(wrapper.classes()).not.toContain('message-file')
    })
  })

  // --------------------------------------------------------------------------
  // Media Caption
  // --------------------------------------------------------------------------

  describe('Media caption', () => {
    it('shows caption text below image when content is provided', () => {
      const wrapper = mountBubble(
        { messageType: 'image', content: 'Photo caption here' },
        { attachmentUrl: 'https://example.com/img.png', attachmentName: 'img.png' },
      )
      const caption = wrapper.find('.media-caption')
      expect(caption.exists()).toBe(true)
      expect(caption.text()).toBe('Photo caption here')
    })

    it('shows caption text below file when content is provided', () => {
      const wrapper = mountBubble(
        { messageType: 'file', content: 'See attached report' },
        {
          attachmentUrl: 'https://example.com/report.pdf',
          attachmentName: 'report.pdf',
          attachmentSize: 1000,
        },
      )
      const caption = wrapper.find('.media-caption')
      expect(caption.exists()).toBe(true)
      expect(caption.text()).toBe('See attached report')
    })
  })

  // --------------------------------------------------------------------------
  // Image Message Specifics
  // --------------------------------------------------------------------------

  describe('Image message specifics', () => {
    it('sets lazy loading attribute on image', () => {
      const wrapper = mountBubble(
        { messageType: 'image' },
        { attachmentUrl: 'https://example.com/img.png', attachmentName: 'photo.png' },
      )
      const img = wrapper.find('img.message-image-content')
      expect(img.attributes('loading')).toBe('lazy')
    })

    it('sets alt text from attachmentName', () => {
      const wrapper = mountBubble(
        { messageType: 'image' },
        { attachmentUrl: 'https://example.com/img.png', attachmentName: 'my-photo.png' },
      )
      const img = wrapper.find('img.message-image-content')
      expect(img.attributes('alt')).toBe('my-photo.png')
    })

    it('displays download button in image overlay', () => {
      const wrapper = mountBubble(
        { messageType: 'image' },
        { attachmentUrl: 'https://example.com/img.png', attachmentName: 'img.png' },
      )
      const overlay = wrapper.find('.image-overlay')
      expect(overlay.exists()).toBe(true)
      const actionBtns = wrapper.findAll('.image-action-btn')
      expect(actionBtns.length).toBeGreaterThanOrEqual(2)
    })
  })

  // --------------------------------------------------------------------------
  // File Message Specifics
  // --------------------------------------------------------------------------

  describe('File message specifics', () => {
    it('delegates file rendering to FileAttachmentCard with correct props', () => {
      const wrapper = mountBubble(
        { messageType: 'file', content: '' },
        {
          attachmentUrl: 'https://example.com/file.zip',
          attachmentName: 'file.zip',
          attachmentSize: 1000,
        },
      )
      const card = wrapper.find('.file-attachment-card')
      expect(card.exists()).toBe(true)
      expect(card.text()).toContain('file.zip')
    })

    it('does not render file attachments when attachmentUrl is missing', () => {
      const wrapper = mountBubble(
        { messageType: 'file', content: '' },
        {
          attachmentName: 'file.zip',
          attachmentSize: 0,
        },
      )
      expect(wrapper.find('.file-attachment-card').exists()).toBe(false)
    })
  })

  // --------------------------------------------------------------------------
  // Props Defaults
  // --------------------------------------------------------------------------

  describe('Props defaults', () => {
    it('defaults delivered to true', () => {
      const wrapper = mountBubble({ senderType: 'agent' })
      // With delivered=true and outgoing, should have message-delivered
      expect(wrapper.classes()).toContain('message-delivered')
      expect(wrapper.classes()).not.toContain('message-failed')
    })

    it('defaults showSender to false', () => {
      const wrapper = mountBubble({ senderType: 'customer' })
      expect(wrapper.find('.sender-info').exists()).toBe(false)
    })
  })

  // --------------------------------------------------------------------------
  // Mouse Interactions (Actions)
  // --------------------------------------------------------------------------

  describe('Mouse interactions', () => {
    it('shows action buttons on mouseenter', async () => {
      const wrapper = mountBubble()
      await wrapper.trigger('mouseenter')
      const { nextTick } = require('vue')
      await nextTick()
      expect(wrapper.find('.message-actions').classes()).toContain('is-visible')
    })

    it('hides action buttons on mouseleave', async () => {
      const wrapper = mountBubble()
      await wrapper.trigger('mouseenter')
      const { nextTick } = require('vue')
      await nextTick()
      expect(wrapper.find('.message-actions').classes()).toContain('is-visible')

      await wrapper.trigger('mouseleave')
      await nextTick()
      expect(wrapper.find('.message-actions').classes()).not.toContain('is-visible')
    })

    // WCAG 2.1.1: copy and recall must be reachable without a pointer
    it('keeps the toolbar buttons in the DOM so Tab reaches them', () => {
      const wrapper = mountBubble({ senderType: 'agent' })
      expect(wrapper.find('.action-btn[title="複製"]').exists()).toBe(true)
      expect(wrapper.find('.action-btn[title="更多操作"]').exists()).toBe(true)
    })

    it('takes focus into the menu on keyboard activation and returns it on Escape', async () => {
      const wrapper = mountBubble({ senderType: 'agent' }, {}, { attachTo: document.body })
      const vm = wrapper.vm as unknown as { showActionsMenu: boolean }
      const trigger = wrapper.find('.action-btn[title="更多操作"]')
      // toggleActionsMenu is mocked above, so open the menu through the same ref it would set
      await trigger.trigger('click', { detail: 0 })
      vm.showActionsMenu = true
      await flushPromises()

      const item = document.body.querySelector('.dropdown-item') as HTMLButtonElement
      expect(document.activeElement).toBe(item)

      item.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      await flushPromises()
      expect(document.body.querySelector('.dropdown-item')).toBeNull()
      expect(document.activeElement).toBe(trigger.element)
      wrapper.unmount()
    })

    it('shows copy button in actions', async () => {
      const wrapper = mountBubble()
      await wrapper.trigger('mouseenter')
      const { nextTick } = require('vue')
      await nextTick()
      const copyBtn = wrapper.find('.action-btn[title="複製"]')
      expect(copyBtn.exists()).toBe(true)
    })

    it('keeps the hover toolbar minimal: quick copy + a single more-actions entry', async () => {
      // The rest lives in the popover menu; the hover toolbar
      // now only exposes the one-click copy and the ⋯ entry, so it no longer
      // crowds the bubble or intercepts clicks / text selection.
      const wrapper = mountBubble({ senderType: 'customer' })
      await wrapper.trigger('mouseenter')
      const { nextTick } = require('vue')
      await nextTick()

      expect(wrapper.find('.action-btn[title="複製"]').exists()).toBe(true)
      expect(wrapper.find('.action-btn[title="更多操作"]').exists()).toBe(true)
    })

    it('offers only copy (and recall) in the menu: no reply, forward or select', async () => {
      const wrapper = mountBubble({ senderType: 'customer' })
      const vm = wrapper.vm as unknown as { showActionsMenu: boolean }
      vm.showActionsMenu = true
      await wrapper.vm.$nextTick()

      const items = [...document.body.querySelectorAll('.dropdown-item')].map(el => el.textContent?.trim())
      expect(items).toEqual(['複製'])
      wrapper.unmount()
    })
  })

  // --------------------------------------------------------------------------
  // Sticker Message
  // --------------------------------------------------------------------------

  describe('Sticker message', () => {
    it('renders sticker placeholder when no sticker URL and no processed content change', () => {
      const wrapper = mountBubble({
        messageType: 'sticker',
        content: '[Sticker]',
      })
      const stickerDiv = wrapper.find('.message-sticker')
      expect(stickerDiv.exists()).toBe(true)
    })
  })

  // --------------------------------------------------------------------------
  // Direction-based outgoing detection
  // --------------------------------------------------------------------------

  describe('Direction-based outgoing detection', () => {
    it('treats direction=outgoing as outgoing message', () => {
      const msg = createMessage({ senderType: 'customer' }) as Message & { direction: string }
      ;(msg as Record<string, unknown>).direction = 'outgoing'
      const wrapper = mount(MessageBubble, { props: { message: msg } })
      expect(wrapper.classes()).toContain('message-outgoing')
    })

    it('treats direction=incoming as incoming message', () => {
      const msg = createMessage({ senderType: 'agent' }) as Message & { direction: string }
      ;(msg as Record<string, unknown>).direction = 'incoming'
      const wrapper = mount(MessageBubble, { props: { message: msg } })
      expect(wrapper.classes()).toContain('message-incoming')
    })
  })
})
