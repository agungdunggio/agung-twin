import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { createClient, type Client } from '@libsql/client';
import { drizzle, type LibSQLDatabase } from 'drizzle-orm/libsql';
import * as schema from './schema.js';

export type AppDatabase = LibSQLDatabase<typeof schema>;

export interface DatabaseHandle {
  db: AppDatabase;
  client: Client;
  close: () => void;
}

const INIT_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS contacts (
    id TEXT PRIMARY KEY NOT NULL,
    channel TEXT NOT NULL,
    external_id TEXT NOT NULL UNIQUE,
    display_name TEXT NOT NULL,
    relationship TEXT NOT NULL,
    style_notes TEXT NOT NULL DEFAULT '',
    language_style TEXT NOT NULL DEFAULT 'auto',
    closeness TEXT NOT NULL DEFAULT 'normal',
    enabled INTEGER NOT NULL DEFAULT 1,
    paused_until INTEGER,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
    contact_id TEXT NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
    role TEXT NOT NULL,
    content TEXT NOT NULL,
    media_type TEXT,
    external_message_id TEXT,
    created_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_messages_contact_created ON messages (contact_id, created_at)`,
  `CREATE TABLE IF NOT EXISTS memories (
    id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
    contact_id TEXT NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
    fact TEXT NOT NULL,
    source TEXT NOT NULL DEFAULT 'auto',
    created_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_memories_contact ON memories (contact_id)`,
  `CREATE TABLE IF NOT EXISTS bot_state (
    key TEXT PRIMARY KEY NOT NULL,
    value TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
];

async function ensureContactsColumns(client: Client): Promise<void> {
  const info = await client.execute('PRAGMA table_info(contacts)');
  const columns = new Set(
    info.rows.map((row) => String(row.name ?? row[1] ?? ''))
  );

  if (!columns.has('language_style')) {
    await client.execute(
      `ALTER TABLE contacts ADD COLUMN language_style TEXT NOT NULL DEFAULT 'auto'`
    );
  }

  if (!columns.has('closeness')) {
    await client.execute(
      `ALTER TABLE contacts ADD COLUMN closeness TEXT NOT NULL DEFAULT 'normal'`
    );
  }
}

export async function createDatabase(databaseUrl: string): Promise<DatabaseHandle> {
  if (databaseUrl.startsWith('file:')) {
    const filePath = databaseUrl.slice('file:'.length);
    if (filePath && filePath !== ':memory:') {
      mkdirSync(dirname(filePath), { recursive: true });
    }
  }

  const client = createClient({ url: databaseUrl });
  await client.execute('PRAGMA foreign_keys = ON');
  for (const sql of INIT_STATEMENTS) {
    await client.execute(sql);
  }
  await ensureContactsColumns(client);

  const db = drizzle(client, { schema });
  return {
    db,
    client,
    close: () => client.close(),
  };
}
