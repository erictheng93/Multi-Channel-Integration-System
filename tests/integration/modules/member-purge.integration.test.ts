// The nightly purge of members deleted more than 30 days ago, against every table of the schema with
// foreign keys enforced: a row left pointing at the member would make the purge fail.

import Database from 'better-sqlite3'
import { is } from 'drizzle-orm'
import { SQLiteTable, getTableConfig } from 'drizzle-orm/sqlite-core'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import * as schema from '@/db/schema'
import { MemberService } from '@modules/teams/services/member-service'
import { createTables } from '../../helpers/drizzle-tables'
import { d1Of } from '../../helpers/sqlite-d1'

const NOW = Date.parse('2026-06-30T00:00:00.000Z')
const daysAgo = (days: number) => new Date(NOW - days * 86_400_000).toISOString()
const TABLES = Object.values(schema).filter((value): value is SQLiteTable => is(value, SQLiteTable))

/** Every column in the schema that references agents.id. */
const REFERENCES = TABLES.flatMap(table => {
  const { name, foreignKeys, columns } = getTableConfig(table)
  return foreignKeys
    .filter(fk => getTableConfig(fk.reference().foreignTable as SQLiteTable).name === 'agents')
    .map(fk => ({ table: name, columns, column: fk.reference().columns[0].name }))
})

describe('purging deleted members', () => {
  let db: Database.Database
  const purge = () => new MemberService(d1Of(db)).purgeDeletedMembers(NOW)
  const ids = () => db.prepare('SELECT id FROM agents ORDER BY id').pluck().all()

  beforeEach(() => {
    db = new Database(':memory:')
    db.pragma('foreign_keys = OFF')
    createTables(db, TABLES, { foreignKeys: true })
    const add = db.prepare("INSERT INTO agents (id, email, password_hash, display_name, role, is_active, deleted_at) VALUES (?, ? || '@x', 'H', ?, 'agent', ?, ?)")
    add.run('system', 'system', 'System', 0, null)
    add.run('active', 'active', 'Active', 1, null)
    add.run('recent', 'recent', 'Recent', 0, daysAgo(29))
    add.run('old', 'old', 'Old', 0, daysAgo(31))
  })
  afterEach(() => db.close())

  it('removes only members deleted more than 30 days ago', async () => {
    db.pragma('foreign_keys = ON')
    expect(await purge()).toBe(1)
    expect(ids()).toEqual(['active', 'recent', 'system'])
    expect(await purge()).toBe(0)
  })

  it('keeps a member who was added again after the purge started', async () => {
    db.prepare("UPDATE agents SET deleted_at = ? WHERE id = 'recent'").run(daysAgo(40))
    // 'recent' is purged first; 'old' comes back meanwhile
    db.exec("CREATE TRIGGER readd AFTER DELETE ON agents WHEN old.id = 'recent' BEGIN UPDATE agents SET deleted_at = NULL WHERE id = 'old'; END")
    expect(await purge()).toBe(1)
    expect(ids()).toEqual(['active', 'old', 'system'])
  })

  it('knows about the references it has to clear', () => {
    expect(REFERENCES.length).toBeGreaterThan(10)
  })

  it.each(REFERENCES)('clears $table.$column', async ({ table, columns, column }) => {
    // Other parents are irrelevant here, so the row is written while foreign keys are off
    const required = columns.filter(c => c.name === column || c.primary || (c.notNull && c.default === undefined))
    db.prepare(`INSERT INTO "${table}" (${required.map(c => `"${c.name}"`).join(', ')}) VALUES (${required.map(() => '?').join(', ')})`)
      .run(...required.map(c => c.name === column ? 'old' : 1))
    db.pragma('foreign_keys = ON')

    expect(await purge()).toBe(1)
    expect(ids()).not.toContain('old')
    expect(db.prepare(`SELECT count(*) FROM "${table}" WHERE "${column}" = 'old'`).pluck().get()).toBe(0)
  })
})
