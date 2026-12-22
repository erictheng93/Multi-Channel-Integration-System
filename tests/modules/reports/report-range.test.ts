import { describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import type { Bindings } from '@/types';
import { reportDateRange } from '@modules/reports/services/report-range';
import { validateReportGenerationParams } from '@modules/reports/middleware/reports-validation';

const now = Date.parse('2027-01-15T04:00:00.000Z');

const validate = (startDate: string, endDate: string) => {
  const app = new Hono<{ Bindings: Bindings }>();
  app.post('/', validateReportGenerationParams, (c) => c.json({ ok: true }));
  return app.request('/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'message_statistics', title: 't', format: 'json', timeRange: 'custom', startDate, endDate })
  });
};

describe('custom report range', () => {
  it('covers the first to the last instant of the Taipei days', () => {
    expect(reportDateRange(now, 'custom', '2026-12-01', '2026-12-05')).toEqual({
      startDate: '2026-11-30T16:00:00.000Z',
      endDate: '2026-12-05T15:59:59.999Z'
    });
  });

  it('accepts start == end as one whole day', () => {
    expect(reportDateRange(now, 'custom', '2026-12-05', '2026-12-05')).toEqual({
      startDate: '2026-12-04T16:00:00.000Z',
      endDate: '2026-12-05T15:59:59.999Z'
    });
  });

  it('rejects start after end and impossible dates', () => {
    expect(() => reportDateRange(now, 'custom', '2026-12-06', '2026-12-05')).toThrow('Start date');
    expect(() => reportDateRange(now, 'custom', '2026-02-30', '2026-03-05')).toThrow('valid');
  });

  it('lets the validator accept date-only input, including a single day', async () => {
    expect((await validate('2026-01-05', '2026-01-05')).status).toBe(200);
    expect((await validate('2026-01-06', '2026-01-05')).status).toBe(400);
    expect((await validate('2026-02-30', '2026-03-05')).status).toBe(400);
    expect((await validate('2999-01-01', '2999-01-02')).status).toBe(400);
  });
});

describe('calendar report ranges (Taipei)', () => {
  it('last_month crosses the year boundary', () => {
    expect(reportDateRange(now, 'last_month')).toEqual({
      startDate: '2026-11-30T16:00:00.000Z',
      endDate: '2026-12-31T15:59:59.999Z'
    });
  });

  it('current periods start at Taipei midnight on their first day', () => {
    // 2027-01-01 02:00 Taipei is still 2026 in UTC
    const newYear = Date.parse('2026-12-31T18:00:00.000Z');
    for (const range of ['current_month', 'current_quarter', 'current_year'] as const) {
      expect(reportDateRange(newYear, range)).toEqual({
        startDate: '2026-12-31T16:00:00.000Z',
        endDate: '2026-12-31T18:00:00.000Z'
      });
    }
  });

  it('last quarter and last year are whole previous periods', () => {
    expect(reportDateRange(now, 'last_quarter')).toEqual({
      startDate: '2026-09-30T16:00:00.000Z',
      endDate: '2026-12-31T15:59:59.999Z'
    });
    expect(reportDateRange(now, 'last_year')).toEqual({
      startDate: '2025-12-31T16:00:00.000Z',
      endDate: '2026-12-31T15:59:59.999Z'
    });
  });
});
