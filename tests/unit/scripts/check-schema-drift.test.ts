import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'

// The stub `npx` is the only thing on PATH, so the real wrangler (production D1) is unreachable.
function runWithStub(stub: string) {
  const bun = execFileSync('bun', ['-e', 'console.log(process.execPath)'], { encoding: 'utf8' }).trim()
  const dir = mkdtempSync(join(tmpdir(), 'drift-'))
  try {
    writeFileSync(join(dir, 'npx'), `#!/bin/sh\n${stub}\n`)
    chmodSync(join(dir, 'npx'), 0o755)
    return spawnSync(bun, ['scripts/check-schema-drift.ts'], { encoding: 'utf8', env: { PATH: dir, HOME: dir } })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

it.skipIf(process.platform === 'win32').each([
  ['a failed query', `echo '{"error":{"text":"auth"}}'; exit 1`, 'QUERY FAILED'],
  ['a table missing in D1', `echo '[{"results":[],"success":true}]'`, 'MISSING from D1']
])('blocks the deploy on %s', (_name, stub, message) => {
  const run = runWithStub(stub)
  expect(run.status).toBe(1)
  expect(run.stdout).toContain(message)
  expect(run.stdout).not.toContain('Safe to deploy')
}, 60_000)
