import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { expect, it } from 'vitest'

// Runs in an empty throwaway repo: with no .env.production there is nothing it could build or deploy.
it('refuses a dirty tree before doing anything else', () => {
  const dir = mkdtempSync(join(tmpdir(), 'deploy-'))
  try {
    execFileSync('git', ['init', '-q', dir])
    writeFileSync(join(dir, 'stale.txt'), 'x')
    const run = spawnSync('bun', [resolve('scripts/deploy-pages.ts')], { cwd: dir, encoding: 'utf8' })
    expect(run.status).toBe(1)
    expect(run.stderr).toContain('uncommitted changes')
    expect(run.stderr).toContain('stale.txt')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}, 30_000)
