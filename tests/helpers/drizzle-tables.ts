import type Database from 'better-sqlite3'
import { SQL } from 'drizzle-orm'
import { getTableConfig, type SQLiteTable } from 'drizzle-orm/sqlite-core'

function defaultOf(value: unknown): string {
  if (value === undefined) return ''
  if (value instanceof SQL) return ' DEFAULT CURRENT_TIMESTAMP' // the only SQL default in the schema
  if (typeof value === 'boolean') return ` DEFAULT ${value ? 1 : 0}`
  return typeof value === 'number' ? ` DEFAULT ${value}` : ` DEFAULT '${String(value)}'`
}

/** Create tables from the Drizzle schema: columns, primary key, unique columns and defaults; no foreign keys. */
export function createTables(db: Database.Database, tables: SQLiteTable[]): void {
  for (const table of tables) {
    const { name, columns } = getTableConfig(table)
    db.exec(`CREATE TABLE "${name}" (${columns.map(c =>
      `"${c.name}" ${c.getSQLType()}${c.primary ? ' PRIMARY KEY' : c.isUnique ? ' UNIQUE' : ''}${defaultOf(c.default)}`).join(', ')})`)
  }
}
