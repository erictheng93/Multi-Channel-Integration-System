import { execFile, spawnSync } from 'node:child_process'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, expect, it } from 'vitest'

const flagNames = ['websocketConnections', 'durableObjectMessaging', 'distributedLocking', 'batchMessageProcessing', 'realTimeTypingIndicators']
let enabled: boolean
let percentage: number
let flags: Record<string, boolean>
let writes: Record<string, unknown>[]
const server = createServer(async (req, res) => {
  res.setHeader('Content-Type', 'application/json')
  let input = ''
  for await (const chunk of req) { input += chunk }
  if (req.url === '/api/auth/login' && req.method === 'POST' && JSON.parse(input).password === 'mock-password') {
    res.setHeader('Set-Cookie', ['mcis_access=stub; Path=/api; HttpOnly', 'mcis_csrf=nonce; Path=/'])
    return res.end('{"success":true}')
  }
  if (!req.headers.cookie?.includes('mcis_access=stub')) { res.writeHead(401); return res.end('{}') }
  if (req.url === '/api/websocket/migration-status' && req.method === 'GET') {
    return res.end(JSON.stringify({ status: 'ok', websocketEnabled: enabled, rolloutPercentage: percentage, featureFlags: flags }))
  }
  if (req.url === '/api/websocket/migration-config' && req.method === 'POST' && req.headers['x-csrf-token'] === 'nonce') {
    const patch = JSON.parse(input)
    writes.push(patch)
    enabled = patch.enableWebSocket ?? enabled
    percentage = patch.rolloutPercentage
    flags = { ...flags, ...patch.featureFlags }
    return res.end('{"success":true}')
  }
  res.writeHead(404)
  return res.end('{}')
})

beforeEach(async () => {
  enabled = false
  percentage = 100
  flags = Object.fromEntries(flagNames.map(key => [key, true]))
  writes = []
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
})
afterEach(async () => {
  await new Promise<void>(resolve => server.close(() => resolve()))
})

function run(program: string, args: string[], answer: string) {
  return new Promise<string>((resolve, reject) => {
    const child = execFile(program, args, {
      env: { ...process.env, API_BASE: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
        ADMIN_EMAIL: 'admin@example.test', ADMIN_PASSWORD: 'mock-password' },
    }, (error, stdout) => error ? reject(error) : resolve(stdout))
    child.stdin?.end(answer + '\n')
  })
}

it('resets the flags with session cookies while preserving a disabled connection switch', async () => {
  await run('bash', ['scripts/reset-migration-config.sh'], 'yes')
  expect(writes).toEqual([{ rolloutPercentage: 0, migrationStrategy: 'gradual',
    featureFlags: Object.fromEntries(flagNames.map(key => [key, false])) }])
  await run('bash', ['scripts/reset-migration-config.sh'], '')
  expect(writes).toHaveLength(1)
  expect(enabled).toBe(false)
})

it.skipIf(spawnSync('pwsh', ['-Version']).status !== 0)('only disables globally on explicitly confirmed emergency rollback', async () => {
  enabled = true
  const args = ['-NoProfile', '-File', 'scripts/emergency-rollback.ps1']
  await run('pwsh', args, '')
  await expect(run('pwsh', [...args, '-RollbackLevel', 'safe'], '')).rejects.toThrow()
  await run('pwsh', [...args, '-RollbackLevel', 'emergency'], 'no')
  expect(writes).toEqual([])
  await run('pwsh', [...args, '-RollbackLevel', 'emergency'], 'YES')
  expect(writes).toEqual([{ enableWebSocket: false, confirmDisable: true, rolloutPercentage: 0 }])
}, 15000)
