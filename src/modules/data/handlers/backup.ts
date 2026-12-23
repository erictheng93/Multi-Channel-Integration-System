// Data Backup handler — admin-only manual backups + visibility into the
// automatic (GitHub Actions) backups stored in R2 `mcis-backups`.
//
// Routes (mounted at /api/data/backup):
//   GET  /            list backups per prefix (paged) + last automatic backup + policy
//   POST /run         create an on-demand full DB backup -> R2 manual/
//   GET  /download    stream a backup object for download (?key=...)
import { Hono } from 'hono';
import type { Bindings } from '@/types';
import { jwtAuth, requireRole } from '@/middleware/auth';
import { nowISO } from '@/utils/timestamp';
import { ActivityService, ACTIVITY_ACTIONS, RESOURCE_TYPES } from '@modules/activities';
import { activityMeta } from '@modules/activities/utils/activity-meta';
import {
  BACKUP_LIST_MAX_PAGES_PER_PREFIX,
  BACKUP_LIST_PAGE_SIZE,
  BACKUP_POLICY,
  BACKUP_PREFIXES,
} from '@modules/data/services/backup-policy';

const backupHandler = new Hono<{ Bindings: Bindings }>();

/** `<tier>/<file>` where tier is a known backup prefix and file has no path or header metacharacters. */
export function isBackupKey(key: string): boolean {
  const slash = key.indexOf('/');
  const tier = key.slice(0, slash);
  return (
    slash > 0 &&
    (BACKUP_PREFIXES as readonly string[]).includes(tier) &&
    /^[A-Za-z0-9_-][A-Za-z0-9._-]*$/.test(key.slice(slash + 1))
  );
}

// All backup operations are admin-only (a backup = the whole DB, incl. PII).
backupHandler.use('*', jwtAuth, requireRole('admin'));

function escapeSqlValue(v: unknown): string {
  if (v === null || v === undefined) return 'NULL';
  if (typeof v === 'number' || typeof v === 'bigint') return String(v);
  if (typeof v === 'boolean') return v ? '1' : '0';
  return `'${String(v).replace(/'/g, "''")}'`;
}

const PAGE = 1000;

interface DumpTable {
  name: string;
  /** Unique, stable paging key: the rowid, or the primary key of a WITHOUT ROWID table. */
  key: string[];
  withoutRowid: boolean;
  primaryKey: string[];
  nullable: Set<string>;
  foreignKeys: Array<{ table: string; from: string }>;
}

const quoteId = (name: string): string => `"${name.replace(/"/g, '""')}"`;

/**
 * Order tables parents-first. A foreign key that closes a cycle (including a self reference)
 * cannot be satisfied by ordering, so its nullable columns are inserted as NULL and filled in
 * by UPDATE after every row exists.
 */
function orderByForeignKeys(tables: DumpTable[]) {
  const byName = new Map(tables.map((t) => [t.name.toLowerCase(), t]));
  const ordered: DumpTable[] = [];
  const deferred = new Map<string, Set<string>>();
  const state = new Map<string, 'visiting' | 'done'>();

  const visit = (table: DumpTable): void => {
    state.set(table.name, 'visiting');
    for (const fk of table.foreignKeys) {
      const parent = byName.get(fk.table.toLowerCase());
      if (!parent) continue;
      const parentState = state.get(parent.name);
      if (parentState === undefined) {
        visit(parent);
      } else if (
        parentState === 'visiting' &&
        table.nullable.has(fk.from) &&
        table.primaryKey.length > 0
      ) {
        deferred.set(table.name, (deferred.get(table.name) ?? new Set()).add(fk.from));
      }
    }
    state.set(table.name, 'done');
    ordered.push(table);
  };
  for (const table of tables) {
    if (!state.has(table.name)) visit(table);
  }
  return { ordered, deferred };
}

async function describeTable(db: Bindings['DB'], name: string, sql: string): Promise<DumpTable> {
  const [columns, foreignKeys] = await Promise.all([
    db.prepare(`PRAGMA table_info(${quoteId(name)})`).all<{ name: string; notnull: number; pk: number }>(),
    db.prepare(`PRAGMA foreign_key_list(${quoteId(name)})`).all<{ table: string; from: string }>(),
  ]);
  const primaryKey = columns.results
    .filter((c) => c.pk > 0)
    .sort((a, b) => a.pk - b.pk)
    .map((c) => c.name);
  const withoutRowid = /\bWITHOUT\s+ROWID\b/i.test(sql);
  return {
    name,
    key: withoutRowid ? primaryKey : ['_rowid_'],
    withoutRowid,
    primaryKey,
    nullable: new Set(columns.results.filter((c) => c.notnull === 0 && c.pk === 0).map((c) => c.name)),
    foreignKeys: foreignKeys.results,
  };
}

/**
 * Keyset-paginate a table (stays within D1 response limits, and concurrent writes cannot make
 * a row repeat or be skipped as OFFSET would). `maxRowid` is the dump's cut-off.
 */
async function* tableRows(
  db: Bindings['DB'],
  table: DumpTable,
  maxRowid: number | undefined
): AsyncGenerator<Record<string, unknown>> {
  const keyList = table.withoutRowid ? table.key.map(quoteId).join(', ') : '_rowid_';
  const select = table.withoutRowid ? '*' : '_rowid_ AS "__dump_rowid", *';
  const aliases = table.withoutRowid ? table.key : ['__dump_rowid'];
  let last: unknown[] | undefined;

  for (;;) {
    const where: string[] = [];
    const params: unknown[] = [];
    if (maxRowid !== undefined) {
      where.push('_rowid_ <= ?');
      params.push(maxRowid);
    }
    if (last) {
      where.push(`(${keyList}) > (${last.map(() => '?').join(', ')})`);
      params.push(...last);
    }
    const page = await db
      .prepare(
        `SELECT ${select} FROM ${quoteId(table.name)}${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY ${keyList} LIMIT ?`
      )
      .bind(...params, PAGE)
      .all<Record<string, unknown>>();
    const rows = page.results;
    const tail = rows[rows.length - 1];
    if (!tail) return;
    last = aliases.map((alias) => tail[alias]);
    for (const row of rows) {
      const { __dump_rowid: _rowid, ...values } = row;
      yield values;
    }
    if (rows.length < PAGE) return;
  }
}

/**
 * Yield a full SQL dump of the D1 database, one statement at a time, in restorable order:
 * tables, rows (parents first), then indexes, views and triggers (triggers must not fire while
 * rows load). Schema is blob-free (text/int/real/null), so value serialization is exact.
 */
export async function* dumpStatements(db: Bindings['DB']): AsyncGenerator<string> {
  const schema = await db
    .prepare(
      "SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND tbl_name NOT LIKE '_cf_%' AND sql IS NOT NULL ORDER BY CASE type WHEN 'table' THEN 0 WHEN 'index' THEN 1 WHEN 'view' THEN 2 ELSE 3 END, rowid"
    )
    .all<{ type: string; name: string; sql: string }>();

  const tables: DumpTable[] = [];
  for (const entry of schema.results) {
    if (entry.type === 'table') tables.push(await describeTable(db, entry.name, entry.sql));
  }
  const { ordered, deferred } = orderByForeignKeys(tables);

  // Only rows that exist now are dumped. Read in one batch (one transaction), so a child row
  // written while the dump runs cannot appear without the parent it points to.
  const rowidTables = ordered.filter((t) => !t.withoutRowid);
  const maxima = rowidTables.length
    ? await db.batch<{ m: number | null }>(
        rowidTables.map((t) => db.prepare(`SELECT max(_rowid_) AS m FROM ${quoteId(t.name)}`))
      )
    : [];
  const maxRowid = new Map(rowidTables.map((t, i) => [t.name, maxima[i]?.results[0]?.m ?? 0]));

  yield 'PRAGMA defer_foreign_keys=TRUE;\n';
  for (const entry of schema.results) {
    if (entry.type === 'table') yield `${entry.sql};\n`;
  }

  for (const table of ordered) {
    const nulled = deferred.get(table.name);
    for await (const row of tableRows(db, table, maxRowid.get(table.name))) {
      const cols = Object.keys(row);
      const vals = cols.map((col) => (nulled?.has(col) ? 'NULL' : escapeSqlValue(row[col])));
      yield `INSERT INTO ${quoteId(table.name)} (${cols.map(quoteId).join(', ')}) VALUES (${vals.join(', ')});\n`;
    }
  }

  for (const table of ordered) {
    const columns = [...(deferred.get(table.name) ?? [])];
    if (columns.length === 0) continue;
    for await (const row of tableRows(db, table, maxRowid.get(table.name))) {
      const set = columns.filter((col) => row[col] !== null);
      if (set.length === 0) continue;
      yield `UPDATE ${quoteId(table.name)} SET ${set.map((c) => `${quoteId(c)} = ${escapeSqlValue(row[c])}`).join(', ')} WHERE ${table.primaryKey.map((c) => `${quoteId(c)} = ${escapeSqlValue(row[c])}`).join(' AND ')};\n`;
    }
  }

  // Keep AUTOINCREMENT counters, so ids of deleted rows are not handed out again after a restore.
  if (schema.results.some((e) => e.type === 'table' && /\bAUTOINCREMENT\b/i.test(e.sql))) {
    const sequences = await db
      .prepare('SELECT name, seq FROM sqlite_sequence')
      .all<{ name: string; seq: number }>();
    for (const { name, seq } of sequences.results) {
      yield `DELETE FROM sqlite_sequence WHERE name = ${escapeSqlValue(name)};\n`;
      yield `INSERT INTO sqlite_sequence (name, seq) VALUES (${escapeSqlValue(name)}, ${escapeSqlValue(seq)});\n`;
    }
  }

  for (const entry of schema.results) {
    if (entry.type !== 'table') yield `${entry.sql};\n`;
  }
}

// R2 multipart parts must be >= 5 MiB (except the last), which also bounds memory.
const PART_SIZE = 5 * 1024 * 1024;

/** Stream the dump into R2 via multipart upload; returns the size in bytes. */
export async function putDump(
  bucket: R2Bucket,
  key: string,
  statements: AsyncIterable<string>,
  options: R2PutOptions
): Promise<number> {
  const upload = await bucket.createMultipartUpload(key, options);
  const encoder = new TextEncoder();
  const parts: R2UploadedPart[] = [];
  let chunks: Uint8Array[] = [];
  let buffered = 0;
  let total = 0;

  const flush = async () => {
    const body = new Uint8Array(buffered);
    let at = 0;
    for (const chunk of chunks) {
      body.set(chunk, at);
      at += chunk.length;
    }
    parts.push(await upload.uploadPart(parts.length + 1, body));
    chunks = [];
    buffered = 0;
  };

  try {
    for await (const statement of statements) {
      const bytes = encoder.encode(statement);
      chunks.push(bytes);
      buffered += bytes.length;
      total += bytes.length;
      if (buffered >= PART_SIZE) await flush();
    }
    if (buffered > 0) await flush();
    await upload.complete(parts);
    return total;
  } catch (error) {
    await upload.abort().catch(() => undefined);
    throw error;
  }
}

export interface BackupListItem {
  key: string;
  size: number;
  uploaded: string;
  tier: string;
}

/**
 * List every object under one prefix, following R2's `truncated`/`cursor` so more than 1000
 * objects are never silently dropped. Bounded by BACKUP_LIST_MAX_PAGES_PER_PREFIX; hitting the
 * bound is reported (`incomplete`) rather than hidden.
 */
export async function listPrefix(
  bucket: R2Bucket,
  tier: string
): Promise<{ items: BackupListItem[]; incomplete: boolean }> {
  const items: BackupListItem[] = [];
  let cursor: string | undefined;

  for (let page = 0; page < BACKUP_LIST_MAX_PAGES_PER_PREFIX; page++) {
    const listed = await bucket.list({
      prefix: `${tier}/`,
      limit: BACKUP_LIST_PAGE_SIZE,
      ...(cursor ? { cursor } : {}),
    });
    for (const o of listed.objects) {
      items.push({
        key: o.key,
        size: o.size,
        uploaded: o.uploaded instanceof Date ? o.uploaded.toISOString() : String(o.uploaded),
        tier,
      });
    }
    if (!listed.truncated) return { items, incomplete: false };
    cursor = listed.cursor;
  }
  return { items, incomplete: true };
}

// GET /api/data/backup — list backups per prefix + last automatic backup + schedule/retention policy
backupHandler.get('/', async (c) => {
  const bucket = c.env.R2_BACKUP;
  if (!bucket) {
    return c.json({ success: false, error: 'Backup storage not configured' }, 500);
  }

  const perPrefix = await Promise.all(BACKUP_PREFIXES.map((tier) => listPrefix(bucket, tier)));
  const items = perPrefix
    .flatMap((r) => r.items)
    .sort((a, b) => b.uploaded.localeCompare(a.uploaded));
  const incompletePrefixes = BACKUP_PREFIXES.filter((_, i) => perPrefix[i]?.incomplete);

  const lastAuto = items.find((i) => i.tier === 'daily') || null;
  return c.json({
    success: true,
    data: {
      items,
      lastAuto,
      count: items.length,
      countsByTier: Object.fromEntries(BACKUP_PREFIXES.map((tier, i) => [tier, perPrefix[i]?.items.length ?? 0])),
      incompletePrefixes,
      policy: BACKUP_POLICY,
    },
    timestamp: nowISO(),
  });
});

// POST /api/data/backup/run — on-demand full backup to R2 manual/
backupHandler.post('/run', async (c) => {
  const bucket = c.env.R2_BACKUP;
  if (!bucket) {
    return c.json({ success: false, error: 'Backup storage not configured' }, 500);
  }
  const user = c.get('user');
  const stamp = nowISO().replace(/[:.]/g, '-');
  const key = `manual/mcis-db-${stamp}.sql`;

  const size = await putDump(bucket, key, dumpStatements(c.env.DB), {
    httpMetadata: { contentType: 'application/sql' },
    customMetadata: {
      triggeredBy: String(user?.email || user?.id || 'admin'),
      createdAt: nowISO(),
    },
  });

  await new ActivityService(c.env.DB).logActivity({
    ...activityMeta(c),
    action: ACTIVITY_ACTIONS.SYSTEM_BACKUP,
    resourceType: RESOURCE_TYPES.SYSTEM,
    details: { key, size }
  });

  return c.json({
    success: true,
    data: { key, size },
    message: '備份已建立並上傳至雲端',
    timestamp: nowISO(),
  });
});

// GET /api/data/backup/download?key=... — stream a backup for download
backupHandler.get('/download', async (c) => {
  const bucket = c.env.R2_BACKUP;
  if (!bucket) {
    return c.json({ success: false, error: 'Backup storage not configured' }, 500);
  }
  const key = c.req.query('key');
  if (!key || !isBackupKey(key)) {
    return c.json({ success: false, error: 'Invalid or missing backup key' }, 400);
  }
  const object = await bucket.get(key);
  if (!object) {
    return c.json({ success: false, error: 'Backup not found' }, 404);
  }
  await new ActivityService(c.env.DB).logActivity({
    ...activityMeta(c),
    action: ACTIVITY_ACTIONS.SYSTEM_BACKUP_DOWNLOAD,
    resourceType: RESOURCE_TYPES.SYSTEM,
    details: { key, size: object.size }
  });

  // isBackupKey guarantees a plain [A-Za-z0-9._-] filename, so it is safe in the header.
  const filename = key.slice(key.indexOf('/') + 1);
  c.header('Content-Type', filename.endsWith('.gz') ? 'application/gzip' : 'application/sql');
  c.header('Content-Disposition', `attachment; filename="${filename}"`);
  return c.body(object.body);
});

export default backupHandler;
