import { shallowMount } from '@vue/test-utils'
import { expect, it, vi } from 'vitest'
import ReportParameterForm from './ReportParameterForm.vue'

it('lets the date range reach the Taipei day, even before 08:00 Taipei', () => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-01-01T20:00:00.000Z'))
  try {
    const wrapper = shallowMount(ReportParameterForm, {
      props: { title: '', description: '', format: 'json', timeRange: 'custom', startDate: '', endDate: '', options: {}, errors: {} }
    })
    expect(wrapper.get('#endDate').attributes('max')).toBe('2026-01-02')
  } finally {
    vi.useRealTimers()
  }
})
