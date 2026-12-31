import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createClient } from '@libsql/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDatabase, type DatabaseHandle } from '../src/db/index.js';
import { BotRepository, syncContactsOnStartup } from '../src/db/repository.js';

describe('BotRepository', () => {
  let dbHandle: DatabaseHandle;
  let repo: BotRepository;

  beforeEach(async () => {
    dbHandle = await createDatabase('file::memory:');
    repo = new BotRepository(dbHandle.db);
  });

  afterEach(() => {
    dbHandle.close();
  });

  it('stores contacts, ordered recent messages, and deduplicated memories', async () => {
    await repo.upsertContact({
      id: 'target-1',
      channel: 'whatsapp',
      externalId: '628111@s.whatsapp.net',
      displayName: 'Budi',
      relationship: 'teman',
      styleNotes: 'santai',
      languageStyle: 'auto',
      closeness: 'normal',
      enabled: true,
    });

    await repo.appendMessage({
      contactId: 'target-1',
      role: 'user',
      content: 'pagi',
      createdAt: 100,
    });
    await repo.appendMessage({
      contactId: 'target-1',
      role: 'assistant',
      content: 'pagi juga',
      createdAt: 200,
    });
    await repo.appendMessage({
      contactId: 'target-1',
      role: 'user',
      content: 'udah makan?',
      createdAt: 300,
    });

    const recent = await repo.getRecentMessages('target-1', 2);
    expect(recent.map((m) => m.content)).toEqual(['pagi juga', 'udah makan?']);

    await repo.addMemories('target-1', ['Suka kopi susu', 'suka kopi susu', 'Alergi udang']);
    const memories = await repo.getMemories('target-1');
    expect(memories.map((m) => m.fact)).toEqual(['Suka kopi susu', 'Alergi udang']);
  });

  it('persists and updates languageStyle and closeness via upsertContact', async () => {
    const inserted = await repo.upsertContact(
      {
        id: 'target-profile',
        channel: 'whatsapp',
        externalId: '628222@s.whatsapp.net',
        displayName: 'Sari',
        relationship: 'sahabat',
        styleNotes: 'akrab',
        languageStyle: 'local',
        closeness: 'close',
        enabled: true,
      },
      1000
    );

    expect(inserted.languageStyle).toBe('local');
    expect(inserted.closeness).toBe('close');

    const updated = await repo.upsertContact(
      {
        id: 'target-profile',
        channel: 'whatsapp',
        externalId: '628222@s.whatsapp.net',
        displayName: 'Sari',
        relationship: 'rekan kerja',
        styleNotes: 'rapi',
        languageStyle: 'general',
        closeness: 'distant',
        enabled: true,
      },
      2000
    );

    expect(updated.languageStyle).toBe('general');
    expect(updated.closeness).toBe('distant');
    expect(updated.relationship).toBe('rekan kerja');
    expect(updated.updatedAt).toBe(2000);
  });

  it('migrates legacy SQLite contacts table without losing existing contacts, messages, or memories', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'agung-twin-db-migration-'));
    const dbFile = join(tmpDir, 'legacy.db');
    const dbUrl = `file:${dbFile}`;

    let legacyClient: ReturnType<typeof createClient> | undefined;
    let migratedHandle: DatabaseHandle | undefined;
    let reopenedHandle: DatabaseHandle | undefined;

    try {
      legacyClient = createClient({ url: dbUrl });
      await legacyClient.execute(`
        CREATE TABLE contacts (
          id TEXT PRIMARY KEY NOT NULL,
          channel TEXT NOT NULL,
          external_id TEXT NOT NULL UNIQUE,
          display_name TEXT NOT NULL,
          relationship TEXT NOT NULL,
          style_notes TEXT NOT NULL DEFAULT '',
          enabled INTEGER NOT NULL DEFAULT 1,
          paused_until INTEGER,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        )
      `);
      await legacyClient.execute(`
        CREATE TABLE messages (
          id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
          contact_id TEXT NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
          role TEXT NOT NULL,
          content TEXT NOT NULL,
          media_type TEXT,
          external_message_id TEXT,
          created_at INTEGER NOT NULL
        )
      `);
      await legacyClient.execute(`
        CREATE TABLE memories (
          id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
          contact_id TEXT NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
          fact TEXT NOT NULL,
          source TEXT NOT NULL DEFAULT 'auto',
          created_at INTEGER NOT NULL
        )
      `);
      await legacyClient.execute({
        sql: `INSERT INTO contacts (id, channel, external_id, display_name, relationship, style_notes, enabled, paused_until, created_at, updated_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        args: ['legacy-1', 'whatsapp', '628333@s.whatsapp.net', 'Dina', 'teman', 'santai', 1, null, 100, 100],
      });
      await legacyClient.execute({
        sql: `INSERT INTO messages (contact_id, role, content, created_at) VALUES (?, ?, ?, ?)`,
        args: ['legacy-1', 'user', 'halo lama', 150],
      });
      await legacyClient.execute({
        sql: `INSERT INTO memories (contact_id, fact, source, created_at) VALUES (?, ?, ?, ?)`,
        args: ['legacy-1', 'Tinggal di Bandung', 'manual', 160],
      });
      legacyClient.close();
      legacyClient = undefined;

      migratedHandle = await createDatabase(dbUrl);
      const pragmaInfo = await migratedHandle.client.execute('PRAGMA table_info(contacts)');
      const columnNames = pragmaInfo.rows.map((row) => String(row.name ?? row[1] ?? ''));
      expect(columnNames).toContain('language_style');
      expect(columnNames).toContain('closeness');

      const migratedRepo = new BotRepository(migratedHandle.db);
      const legacyContact = await migratedRepo.getContactById('legacy-1');
      expect(legacyContact).toMatchObject({
        id: 'legacy-1',
        displayName: 'Dina',
        languageStyle: 'auto',
        closeness: 'normal',
      });

      const legacyMessages = await migratedRepo.getRecentMessages('legacy-1', 10);
      expect(legacyMessages.map((m) => m.content)).toEqual(['halo lama']);

      const legacyMemories = await migratedRepo.getMemories('legacy-1');
      expect(legacyMemories.map((m) => m.fact)).toEqual(['Tinggal di Bandung']);

      migratedHandle.close();
      migratedHandle = undefined;

      // Re-opening should be idempotent
      reopenedHandle = await createDatabase(dbUrl);
      const reopenedRepo = new BotRepository(reopenedHandle.db);
      const reopenedContact = await reopenedRepo.getContactById('legacy-1');
      expect(reopenedContact?.languageStyle).toBe('auto');
      expect(reopenedContact?.closeness).toBe('normal');
    } finally {
      legacyClient?.close();
      migratedHandle?.close();
      reopenedHandle?.close();
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('adds only missing closeness column when legacy contacts table already has language_style', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'agung-twin-db-partial-migration-'));
    const dbFile = join(tmpDir, 'partial.db');
    const dbUrl = `file:${dbFile}`;

    let legacyClient: ReturnType<typeof createClient> | undefined;
    let migratedHandle: DatabaseHandle | undefined;

    try {
      legacyClient = createClient({ url: dbUrl });
      await legacyClient.execute(`
        CREATE TABLE contacts (
          id TEXT PRIMARY KEY NOT NULL,
          channel TEXT NOT NULL,
          external_id TEXT NOT NULL UNIQUE,
          display_name TEXT NOT NULL,
          relationship TEXT NOT NULL,
          style_notes TEXT NOT NULL DEFAULT '',
          language_style TEXT NOT NULL DEFAULT 'auto',
          enabled INTEGER NOT NULL DEFAULT 1,
          paused_until INTEGER,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        )
      `);
      await legacyClient.execute({
        sql: `INSERT INTO contacts (id, channel, external_id, display_name, relationship, style_notes, language_style, enabled, paused_until, created_at, updated_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        args: ['partial-1', 'whatsapp', '628444@s.whatsapp.net', 'Tono', 'teman', 'santai', 'local', 1, null, 100, 100],
      });
      legacyClient.close();
      legacyClient = undefined;

      migratedHandle = await createDatabase(dbUrl);
      const pragmaInfo = await migratedHandle.client.execute('PRAGMA table_info(contacts)');
      const columnNames = pragmaInfo.rows.map((row) => String(row.name ?? row[1] ?? ''));
      expect(columnNames).toContain('language_style');
      expect(columnNames).toContain('closeness');

      const migratedRepo = new BotRepository(migratedHandle.db);
      const contact = await migratedRepo.getContactById('partial-1');
      expect(contact).toMatchObject({
        id: 'partial-1',
        displayName: 'Tono',
        languageStyle: 'local',
        closeness: 'normal',
      });
    } finally {
      legacyClient?.close();
      migratedHandle?.close();
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('updates languageStyle and closeness selectively via updateContactProfile', async () => {
    await repo.upsertContact(
      {
        id: 'target-upd',
        channel: 'whatsapp',
        externalId: '628555@s.whatsapp.net',
        displayName: 'Lina',
        relationship: 'teman',
        styleNotes: 'santai',
        languageStyle: 'auto',
        closeness: 'normal',
        enabled: true,
      },
      1000
    );

    const afterCloseness = await repo.updateContactProfile('target-upd', { closeness: 'close' }, 2000);
    expect(afterCloseness).toMatchObject({
      id: 'target-upd',
      closeness: 'close',
      languageStyle: 'auto',
      updatedAt: 2000,
    });

    const afterStyle = await repo.updateContactProfile('target-upd', { languageStyle: 'local' }, 3000);
    expect(afterStyle).toMatchObject({
      id: 'target-upd',
      closeness: 'close',
      languageStyle: 'local',
      updatedAt: 3000,
    });

    const missing = await repo.updateContactProfile('unknown-id', { closeness: 'distant' }, 4000);
    expect(missing).toBeUndefined();
    expect(await repo.getBotState('profile_override:unknown-id:closeness')).toBeUndefined();
  });

  it('preserves live !profile overrides across upsertContact and hydrates via syncContactsOnStartup', async () => {
    const baseConfig = {
      id: 'target-live',
      channel: 'whatsapp' as const,
      externalId: '628666@s.whatsapp.net',
      displayName: 'Dina',
      relationship: 'teman',
      styleNotes: 'santai',
      languageStyle: 'auto' as const,
      closeness: 'normal' as const,
      enabled: true,
    };

    await repo.upsertContact(baseConfig, 1000);
    await repo.updateContactProfile('target-live', { closeness: 'close' }, 2000);

    // Config file changes languageStyle (not overridden) while closeness stays overridden
    const hydrated = await syncContactsOnStartup(
      repo,
      [{ ...baseConfig, languageStyle: 'local', closeness: 'distant' }],
      3000
    );

    expect(hydrated[0]).toMatchObject({
      id: 'target-live',
      languageStyle: 'local',
      closeness: 'close',
    });

    const row = await repo.getContactById('target-live');
    expect(row).toMatchObject({
      languageStyle: 'local',
      closeness: 'close',
      updatedAt: 3000,
    });
  });

  it('supports memory insert count, contact-scoped deleteMemory, and clearMemories', async () => {
    await repo.upsertContact({
      id: 'mem-a',
      channel: 'whatsapp',
      externalId: '628771@s.whatsapp.net',
      displayName: 'A',
      relationship: 'teman',
      styleNotes: '',
      languageStyle: 'auto',
      closeness: 'normal',
      enabled: true,
    });
    await repo.upsertContact({
      id: 'mem-b',
      channel: 'whatsapp',
      externalId: '628772@s.whatsapp.net',
      displayName: 'B',
      relationship: 'teman',
      styleNotes: '',
      languageStyle: 'auto',
      closeness: 'normal',
      enabled: true,
    });

    expect(await repo.addMemories('mem-a', ['Suka teh', 'suka teh', 'Punya kucing'], 'manual')).toBe(2);
    expect(await repo.addMemories('mem-a', ['SUKA TEH'], 'manual')).toBe(0);
    expect(await repo.addMemories('mem-b', ['Kerja di Jakarta'], 'manual')).toBe(1);

    const aMems = await repo.getMemories('mem-a');
    expect(aMems).toHaveLength(2);
    const firstId = aMems[0]!.id;

    // Cross-contact delete must fail
    expect(await repo.deleteMemory('mem-b', firstId)).toBe(false);
    expect(await repo.deleteMemory('mem-a', firstId)).toBe(true);
    expect(await repo.getMemories('mem-a')).toHaveLength(1);

    // Clear only affects target contact
    expect(await repo.clearMemories('mem-a')).toBe(1);
    expect(await repo.getMemories('mem-a')).toHaveLength(0);
    expect(await repo.getMemories('mem-b')).toHaveLength(1);
  });
});
