/**
 * System Settings Components Unit Tests
 *
 * Verifies props, events, rendering, and user interactions of the settings form
 */

import { describe, it, expect, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import AdvancedSettingsForm from '@/components/system-settings/AdvancedSettingsForm.vue'

// Mock i18n
vi.mock('vue-i18n', () => ({
  useI18n: () => ({
    t: (key: string) => key
  })
}))

describe('System Settings Components', () => {
  describe('AdvancedSettingsForm', () => {
    const mockSettings = { recallWindowSeconds: 0 }

    it('offers the recall window and no setting that nothing reads', () => {
      const wrapper = mount(AdvancedSettingsForm, {
        props: { settings: mockSettings, saving: false }
      })

      expect(wrapper.findAll('input, select, [role="switch"]').map(el => el.attributes('id'))).toEqual([
        'recallWindowSeconds'
      ])
    })

    it('should emit the chosen window when saving', async () => {
      const wrapper = mount(AdvancedSettingsForm, {
        props: { settings: mockSettings, saving: false }
      })

      await wrapper.find<HTMLSelectElement>('#recallWindowSeconds').setValue(30)
      await wrapper.find('form').trigger('submit.prevent')

      expect(wrapper.emitted('save')![0][0]).toEqual({ recallWindowSeconds: 30 })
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
