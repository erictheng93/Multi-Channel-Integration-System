import type Database from 'better-sqlite3'
import { SQL } from 'drizzle-orm'
import { getTableConfig, type SQLiteTable } from 'drizzle-orm/sqlite-core'

function defaultOf(value: unknown): string {
  if (value === undefined) return ''
  if (value instanceof SQL) return ' DEFAULT CURRENT_TIMESTAMP' // the only SQL default in the schema
  if (typeof value === 'boolean') return ` DEFAULT ${value ? 1 : 0}`
  return typeof value === 'number' ? ` DEFAULT ${value}` : ` DEFAULT '${String(value)}'`
}

/**
 * Create tables from the Drizzle schema: columns, primary key, unique columns and defaults.
 * Foreign keys only on request: every referenced table must then be in `tables`.
 */
export function createTables(db: Database.Database, tables: SQLiteTable[], options: { foreignKeys?: boolean } = {}): void {
  for (const table of tables) {
    const { name, columns, foreignKeys } = getTableConfig(table)
    const references = options.foreignKeys ? foreignKeys.map(fk => {
      const { columns: from, foreignColumns: to, foreignTable } = fk.reference()
      return `FOREIGN KEY ("${from[0].name}") REFERENCES "${getTableConfig(foreignTable as SQLiteTable).name}" ("${to[0].name}")` +
        (fk.onDelete ? ` ON DELETE ${fk.onDelete}` : '')
    }) : []
    db.exec(`CREATE TABLE "${name}" (${[...columns.map(c =>
      `"${c.name}" ${c.getSQLType()}${c.primary ? ' PRIMARY KEY' : c.isUnique ? ' UNIQUE' : ''}${defaultOf(c.default)}`), ...references].join(', ')})`)
  }
}
