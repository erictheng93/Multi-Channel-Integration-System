import { mount } from '@vue/test-utils'
import { expect, it } from 'vitest'
import Modal from './Modal.vue'

it('locks scrolling and handles Escape when mounted already open', async () => {
  const wrapper = mount(Modal, { props: { show: true } })
  try {
    expect(document.body.style.overflow).toBe('hidden')
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    expect(wrapper.emitted('close')).toHaveLength(1)

    await wrapper.setProps({ show: false })
    expect(document.body.style.overflow).toBe('')
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    expect(wrapper.emitted('close')).toHaveLength(1)
  } finally {
    wrapper.unmount()
  }
})
