import { readFileSync } from 'node:fs';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemberService } from '@/modules/teams/services/member-service';
import { d1Of } from '../helpers/sqlite-d1';

vi.mock('@/services/websocket-access-revocation', () => ({ revalidateWebSocketAccess: vi.fn() }));

// SCHEMA.md is generated from production, so every FK that references agents(id) there is exercised.
const tableSql = [...readFileSync('docs/architecture/SCHEMA.md', 'utf8').matchAll(/```sql\s*(CREATE TABLE[\s\S]*?)```/g)]
  .map((match) => match[1]);

interface Column { name: string; type: string; notnull: number; pk: number; dflt_value: unknown }
interface ForeignKey { table: string; from: string }

describe('hardDeleteMember against the production schema', () => {
  let sqlite: Database.Database;
  let references: Array<{ table: string; column: string }>;

  const count = (table: string, column: string, value: string): number =>
    (sqlite.prepare(`SELECT COUNT(*) AS n FROM "${table}" WHERE "${column}" = ?`).get(value) as { n: number }).n;

  beforeEach(() => {
    sqlite = new Database(':memory:');
    sqlite.pragma('foreign_keys = OFF');
    for (const statement of tableSql) { sqlite.exec(statement); }

    const tables = sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>;
    references = tables.flatMap(({ name }) =>
      (sqlite.pragma(`foreign_key_list("${name}")`) as ForeignKey[])
        .filter((key) => key.table === 'agents')
        .map((key) => ({ table: name, column: key.from })));

    const insert = (table: string, values: Record<string, unknown>) => {
      for (const column of sqlite.pragma(`table_info("${table}")`) as Column[]) {
        const required = (column.notnull || column.pk) && column.dflt_value === null;
        if (required && !(column.name in values)) {
          values[column.name] = /INT|REAL/i.test(column.type) ? 1 : `${table}-${column.name}`;
        }
      }
      const names = Object.keys(values);
      sqlite.prepare(`INSERT INTO "${table}" (${names.map((n) => `"${n}"`).join(',')}) VALUES (${names.map(() => '?').join(',')})`)
        .run(...Object.values(values));
    };

    insert('agents', { id: 'system', email: 'system@internal' });
    insert('agents', { id: 'member-1', email: 'member@example.com' });
    for (const { table, column } of references) { insert(table, { [column]: 'member-1' }); }
    sqlite.pragma('foreign_keys = ON');
  });

  afterEach(() => sqlite.close());

  const remove = () => new MemberService(d1Of(sqlite)).hardDeleteMember('member-1', 'admin-1');

  it('deletes a member with history and keeps the history', async () => {
    expect(references.length).toBeGreaterThan(15);

    await remove();

    expect(count('agents', 'id', 'member-1')).toBe(0);
    for (const { table, column } of references) {
      expect(count(table, column, 'member-1'), `${table}.${column}`).toBe(0);
    }
    for (const table of ['activities', 'broadcasts', 'tags', 'conversation_transfers']) {
      expect((sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n, table).toBe(1);
    }
  });

  it('changes nothing when the final delete fails', async () => {
    sqlite.exec("CREATE TRIGGER block_delete BEFORE DELETE ON agents BEGIN SELECT RAISE(ABORT, 'blocked'); END");

    await expect(remove()).rejects.toThrow();

    for (const { table, column } of references) {
      expect(count(table, column, 'member-1'), `${table}.${column}`).toBe(1);
    }
  });
});
