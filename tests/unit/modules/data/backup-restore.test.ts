import { describe, it, expect } from 'vitest';
import Database from 'better-sqlite3';
import { dumpStatements } from '@/modules/data/handlers/backup';
import { d1Of } from '@tests/helpers/sqlite-d1';

// Child tables deliberately sort before their parents, as `activities` does before `agents`.
const SCHEMA = `
  CREATE TABLE activities (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES agents(id));
  CREATE TABLE agents (id TEXT PRIMARY KEY, email TEXT NOT NULL, team_id INTEGER REFERENCES teams(id));
  CREATE TABLE messages (id TEXT PRIMARY KEY, reply_to TEXT REFERENCES messages(id), body TEXT);
  CREATE TABLE stats (day TEXT, kind TEXT, n INTEGER, PRIMARY KEY (day, kind)) WITHOUT ROWID;
  CREATE TABLE teams (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT, lead_id TEXT REFERENCES agents(id));
  CREATE UNIQUE INDEX idx_agents_email ON agents(email);
  CREATE VIEW v_agents AS SELECT id, email FROM agents;
  CREATE TRIGGER trg_activity AFTER INSERT ON activities
  BEGIN UPDATE teams SET name = name || '!' WHERE id = 1; END;
`;

const TABLES = ['activities', 'agents', 'messages', 'stats', 'teams', 'sqlite_sequence'];

function snapshot(db: Database.Database) {
  return {
    schema: db.prepare('SELECT type, name, sql FROM sqlite_master ORDER BY type, name').all(),
    rows: TABLES.map((t) => db.prepare(`SELECT * FROM ${t} ORDER BY 1, 2`).all()),
  };
}

describe('dumpStatements', () => {
  it('produces a dump that restores with foreign keys enforced', async () => {
    const source = new Database(':memory:');
    source.pragma('foreign_keys = OFF');
    source.exec(SCHEMA);
    source.exec(`
      INSERT INTO teams (id, name, lead_id) VALUES (1, 'O''Brien', 'a1'), (7, 'gone', NULL);
      DELETE FROM teams WHERE id = 7;
      INSERT INTO agents VALUES ('a1', 'a@example.com', 1);
      INSERT INTO activities VALUES ('x1', 'a1');
      INSERT INTO messages VALUES ('m1', 'm2', 'child first'), ('m2', NULL, '界');
    `);
    const many = source.prepare('INSERT INTO stats VALUES (?, ?, ?)');
    for (let i = 0; i < 2100; i++) many.run(`d${Math.floor(i / 2)}`, `k${i % 2}`, i);
    const bulk = source.prepare('INSERT INTO messages VALUES (?, NULL, ?)');
    for (let i = 0; i < 1500; i++) bulk.run(`n${i}`, 'b');

    let dump = '';
    for await (const statement of dumpStatements(d1Of(source))) dump += statement;

    // exec() runs in autocommit, so every foreign key is checked at its own statement: the
    // strictest case, since a D1 file import may not keep deferral across batches.
    const restored = new Database(':memory:');
    restored.pragma('foreign_keys = ON');
    restored.exec(dump);

    expect(snapshot(restored)).toEqual(snapshot(source));
    expect(restored.pragma('foreign_key_check')).toEqual([]);
  });
});
