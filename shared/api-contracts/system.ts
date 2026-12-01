import { defineApiContract } from './core'

export type SystemStatsPeriod = '1h' | '24h' | '7d' | '30d'

export const systemContracts = {
  settings: defineApiContract<Record<string, never>, void, unknown>({ method: 'GET', path: () => '/system/settings' }),
  updateSettings: defineApiContract<Record<string, never>, unknown, void>({ method: 'PUT', path: () => '/system/settings' }),
  stats: defineApiContract<{ period?: SystemStatsPeriod }, void, unknown>({
    method: 'GET',
    path: ({ period }) => `/system/stats${period ? `?period=${period}` : ''}`
  }),
  dashboardStats: defineApiContract<Record<string, never>, void, unknown>({
    method: 'GET',
    path: () => '/system/stats'
  })
} as const
