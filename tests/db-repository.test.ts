import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDatabase, type DatabaseHandle } from '../src/db/index.js';
import { BotRepository } from '../src/db/repository.js';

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
});
