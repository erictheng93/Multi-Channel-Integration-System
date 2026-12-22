import { describe, it, expect } from 'vitest'
import { readSheet } from './sheetData'

describe('readSheet period', () => {
  it('counts a single whole Taipei day as one day', () => {
    const data = { period: { startDate: '2026-12-04T16:00:00.000Z', endDate: '2026-12-05T15:59:59.999Z' } }
    expect(readSheet('conversation_summary', { report: null, content: { data }, failed: false, recent: [] }).days).toBe(1)
  })
})
