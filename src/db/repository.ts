import { and, asc, desc, eq } from 'drizzle-orm';
import type { ContactConfig } from '../config/contacts.js';
import type { AppDatabase } from './index.js';
import {
  botState,
  contacts,
  memories,
  messages,
  type ContactRow,
  type MemoryRow,
  type MessageRow,
} from './schema.js';

export const MAX_MEMORY_FACT_LENGTH = 300;

function profileOverrideKey(contactId: string, field: 'language_style' | 'closeness'): string {
  return `profile_override:${contactId}:${field}`;
}

export async function syncContactsOnStartup(
  repo: BotRepository,
  configs: ContactConfig[],
  now = Date.now()
): Promise<ContactConfig[]> {
  const hydrated: ContactConfig[] = [];
  for (const cfg of configs) {
    const row = await repo.upsertContact(cfg, now);
    hydrated.push({
      ...cfg,
      languageStyle: row.languageStyle,
      closeness: row.closeness,
    });
  }
  return hydrated;
}

export class BotRepository {
  constructor(private readonly db: AppDatabase) {}

  async upsertContact(config: ContactConfig, now = Date.now()): Promise<ContactRow> {
    const existing = await this.getContactById(config.id);
    if (existing) {
      const [styleOverride, closenessOverride] = await Promise.all([
        this.getBotState(profileOverrideKey(config.id, 'language_style')),
        this.getBotState(profileOverrideKey(config.id, 'closeness')),
      ]);

      await this.db
        .update(contacts)
        .set({
          channel: config.channel,
          externalId: config.externalId,
          displayName: config.displayName,
          relationship: config.relationship,
          styleNotes: config.styleNotes,
          languageStyle:
            styleOverride === 'true' ? existing.languageStyle : (config.languageStyle ?? 'auto'),
          closeness:
            closenessOverride === 'true' ? existing.closeness : (config.closeness ?? 'normal'),
          enabled: config.enabled,
          updatedAt: now,
        })
        .where(eq(contacts.id, config.id));

      return (await this.getContactById(config.id))!;
    }

    await this.db.insert(contacts).values({
      id: config.id,
      channel: config.channel,
      externalId: config.externalId,
      displayName: config.displayName,
      relationship: config.relationship,
      styleNotes: config.styleNotes,
      languageStyle: config.languageStyle ?? 'auto',
      closeness: config.closeness ?? 'normal',
      enabled: config.enabled,
      pausedUntil: null,
      createdAt: now,
      updatedAt: now,
    });

    return (await this.getContactById(config.id))!;
  }

  async getContactById(id: string): Promise<ContactRow | undefined> {
    const rows = await this.db.select().from(contacts).where(eq(contacts.id, id)).limit(1);
    return rows[0];
  }

  async getContactByExternalId(externalId: string): Promise<ContactRow | undefined> {
    const rows = await this.db
      .select()
      .from(contacts)
      .where(eq(contacts.externalId, externalId))
      .limit(1);
    return rows[0];
  }

  async listContacts(): Promise<ContactRow[]> {
    return this.db.select().from(contacts).orderBy(asc(contacts.displayName));
  }

  async setContactPause(contactId: string, pausedUntil: number | null, now = Date.now()): Promise<void> {
    await this.db
      .update(contacts)
      .set({ pausedUntil, updatedAt: now })
      .where(eq(contacts.id, contactId));
  }

  async updateContactProfile(
    contactId: string,
    updates: {
      languageStyle?: ContactRow['languageStyle'];
      closeness?: ContactRow['closeness'];
    },
    now = Date.now()
  ): Promise<ContactRow | undefined> {
    const existing = await this.getContactById(contactId);
    if (!existing) return undefined;

    const payload: {
      updatedAt: number;
      languageStyle?: ContactRow['languageStyle'];
      closeness?: ContactRow['closeness'];
    } = {
      updatedAt: now,
    };

    if (updates.languageStyle !== undefined) {
      payload.languageStyle = updates.languageStyle;
    }
    if (updates.closeness !== undefined) {
      payload.closeness = updates.closeness;
    }

    await this.db.update(contacts).set(payload).where(eq(contacts.id, contactId));
    if (updates.languageStyle !== undefined) {
      await this.setBotState(profileOverrideKey(contactId, 'language_style'), 'true', now);
    }
    if (updates.closeness !== undefined) {
      await this.setBotState(profileOverrideKey(contactId, 'closeness'), 'true', now);
    }
    return this.getContactById(contactId);
  }

  async appendMessage(input: {
    contactId: string;
    role: 'user' | 'assistant' | 'owner_manual';
    content: string;
    mediaType?: 'image' | 'audio' | 'sticker' | 'video' | null;
    externalMessageId?: string | null;
    createdAt?: number;
  }): Promise<void> {
    await this.db.insert(messages).values({
      contactId: input.contactId,
      role: input.role,
      content: input.content,
      mediaType: input.mediaType ?? null,
      externalMessageId: input.externalMessageId ?? null,
      createdAt: input.createdAt ?? Date.now(),
    });
  }

  async getRecentMessages(contactId: string, limit: number): Promise<MessageRow[]> {
    const rows = await this.db
      .select()
      .from(messages)
      .where(eq(messages.contactId, contactId))
      .orderBy(desc(messages.createdAt), desc(messages.id))
      .limit(limit);

    return rows.reverse();
  }

  async deleteMessageByExternalId(contactId: string, externalMessageId: string): Promise<boolean> {
    const result = await this.db
      .delete(messages)
      .where(
        and(
          eq(messages.contactId, contactId),
          eq(messages.externalMessageId, externalMessageId),
          eq(messages.role, 'user')
        )
      )
      .returning({ id: messages.id });
    return result.length > 0;
  }

  async addMemories(
    contactId: string,
    facts: string[],
    source: 'auto' | 'manual' = 'auto',
    now = Date.now()
  ): Promise<number> {
    const cleaned = facts
      .map((f) => f.trim())
      .filter((f) => f.length > 0 && f.length <= MAX_MEMORY_FACT_LENGTH);
    if (cleaned.length === 0) return 0;

    const existing = await this.getMemories(contactId);
    const seen = new Set(existing.map((m) => m.fact.toLowerCase()));

    const unique: string[] = [];
    for (const fact of cleaned) {
      const key = fact.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      unique.push(fact);
    }
    if (unique.length === 0) return 0;

    await this.db.insert(memories).values(
      unique.map((fact) => ({
        contactId,
        fact,
        source,
        createdAt: now,
      }))
    );
    return unique.length;
  }

  async getMemories(contactId: string, limit = 50): Promise<MemoryRow[]> {
    const rows = await this.db
      .select()
      .from(memories)
      .where(eq(memories.contactId, contactId))
      .orderBy(desc(memories.createdAt), desc(memories.id))
      .limit(limit);

    return rows.reverse();
  }

  async deleteMemory(contactId: string, memoryId: number): Promise<boolean> {
    const deleted = await this.db
      .delete(memories)
      .where(and(eq(memories.contactId, contactId), eq(memories.id, memoryId)))
      .returning({ id: memories.id });
    return deleted.length > 0;
  }

  async clearMemories(contactId: string): Promise<number> {
    const deleted = await this.db
      .delete(memories)
      .where(eq(memories.contactId, contactId))
      .returning({ id: memories.id });
    return deleted.length;
  }

  async getBotState(key: string): Promise<string | undefined> {
    const rows = await this.db.select().from(botState).where(eq(botState.key, key)).limit(1);
    return rows[0]?.value;
  }

  async setBotState(key: string, value: string, now = Date.now()): Promise<void> {
    const existing = await this.getBotState(key);
    if (existing !== undefined) {
      await this.db.update(botState).set({ value, updatedAt: now }).where(eq(botState.key, key));
      return;
    }

    await this.db.insert(botState).values({ key, value, updatedAt: now });
  }
}
