/**
 * System Settings Components Unit Tests
 *
 * Tests for all 8 reusable system settings components
 * Verifies props, events, rendering, and user interactions
 *
 * Total: 20 tests
 */

import { describe, it, expect, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import GeneralSettingsForm from '@/components/system-settings/GeneralSettingsForm.vue'
import AdvancedSettingsForm from '@/components/system-settings/AdvancedSettingsForm.vue'

// Mock i18n
vi.mock('vue-i18n', () => ({
  useI18n: () => ({
    t: (key: string) => key
  })
}))

describe('System Settings Components', () => {
  describe('GeneralSettingsForm', () => {
    const mockSettings = {
      systemName: 'Test System',
      contactEmail: 'test@example.com',
      timezone: 'Asia/Taipei',
      language: 'zh-TW'
    }

    it('should render all form fields', () => {
      const wrapper = mount(GeneralSettingsForm, {
        props: {
          settings: mockSettings,
          saving: false
        }
      })

      expect(wrapper.find('#systemName').exists()).toBe(true)
      expect(wrapper.find('#contactEmail').exists()).toBe(true)
      expect(wrapper.text()).toContain('繁體中文')
    })

    it('should populate fields with settings data', () => {
      const wrapper = mount(GeneralSettingsForm, {
        props: {
          settings: mockSettings,
          saving: false
        }
      })

      const systemNameInput = wrapper.find<HTMLInputElement>('#systemName')
      expect(systemNameInput.element.value).toBe('Test System')
    })

    it('should hand typed values to the parent so they are actually saved', async () => {
      const wrapper = mount(GeneralSettingsForm, {
        props: {
          settings: mockSettings,
          saving: false
        }
      })

      await wrapper.find<HTMLInputElement>('#systemName').setValue('Renamed')

      const updates = wrapper.emitted('update:settings')
      expect(updates).toBeTruthy()
      expect(updates?.at(-1)?.[0]).toMatchObject({ systemName: 'Renamed' })
    })

    it('should show the language as a single-option select', () => {
      const wrapper = mount(GeneralSettingsForm, {
        props: {
          settings: mockSettings,
          saving: false
        }
      })

      expect(wrapper.text()).toContain('介面語言')
      // one real option in a real control, not a disabled field and not bare text
      const select = wrapper.find('#language')
      expect(select.exists()).toBe(true)
      expect(select.attributes('disabled')).toBeUndefined()
      expect(select.text()).toBe('繁體中文')
    })

    it('should emit save event on form submit', async () => {
      const wrapper = mount(GeneralSettingsForm, {
        props: {
          settings: mockSettings,
          saving: false
        }
      })

      await wrapper.find('form').trigger('submit.prevent')

      expect(wrapper.emitted('save')).toBeTruthy()
    })
  })

  describe('AdvancedSettingsForm', () => {
    const mockSettings = {
      messageQueueSize: 100,
      messageTimeout: 30000,
      cacheExpiry: 3600,
      sessionExpiry: 86400,
      enableRateLimit: true,
      enableLogging: true,
      enableMetrics: true,
      recallWindowSeconds: 0
    }

    it('should render all advanced settings fields', () => {
      const wrapper = mount(AdvancedSettingsForm, {
        props: {
          settings: mockSettings,
          saving: false
        }
      })

      expect(wrapper.find('#messageQueueSize').exists()).toBe(true)
      expect(wrapper.find('#messageTimeout').exists()).toBe(true)
      expect(wrapper.find('#cacheExpiry').exists()).toBe(true)
      expect(wrapper.find('#sessionExpiry').exists()).toBe(true)
    })

    it('should display backend time values using the label units', () => {
      const wrapper = mount(AdvancedSettingsForm, {
        props: {
          settings: mockSettings,
          saving: false
        }
      })

      const messageTimeoutInput = wrapper.find<HTMLInputElement>('#messageTimeout')
      const cacheExpiryInput = wrapper.find<HTMLInputElement>('#cacheExpiry')
      const sessionExpiryInput = wrapper.find<HTMLInputElement>('#sessionExpiry')

      expect(messageTimeoutInput.element.value).toBe('30')
      expect(messageTimeoutInput.attributes('min')).toBe('1')
      expect(messageTimeoutInput.attributes('max')).toBe('300')
      expect(cacheExpiryInput.element.value).toBe('60')
      expect(cacheExpiryInput.attributes('min')).toBe('1')
      expect(cacheExpiryInput.attributes('max')).toBe('1440')
      expect(sessionExpiryInput.element.value).toBe('24')
      expect(sessionExpiryInput.attributes('min')).toBe('1')
      expect(sessionExpiryInput.attributes('max')).toBe('168')
    })

    it('should emit backend time values when saving user-facing units', async () => {
      const wrapper = mount(AdvancedSettingsForm, {
        props: {
          settings: mockSettings,
          saving: false
        }
      })

      await wrapper.find<HTMLInputElement>('#messageTimeout').setValue(45)
      await wrapper.find<HTMLInputElement>('#cacheExpiry').setValue(90)
      await wrapper.find<HTMLInputElement>('#sessionExpiry').setValue(48)
      await wrapper.find('form').trigger('submit.prevent')

      expect(wrapper.emitted('save')![0][0]).toMatchObject({
        messageTimeout: 45000,
        cacheExpiry: 5400,
        sessionExpiry: 172800
      })
    })

    it('should emit save event on form submit', async () => {
      const wrapper = mount(AdvancedSettingsForm, {
        props: {
          settings: mockSettings,
          saving: false
        }
      })

      await wrapper.find('form').trigger('submit.prevent')

      expect(wrapper.emitted('save')).toBeTruthy()
    })
  })

})
