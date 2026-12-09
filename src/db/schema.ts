import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';

export const contacts = sqliteTable('contacts', {
  id: text('id').primaryKey(),
  channel: text('channel').notNull(),
  externalId: text('external_id').notNull().unique(),
  displayName: text('display_name').notNull(),
  relationship: text('relationship').notNull(),
  styleNotes: text('style_notes').notNull().default(''),
  languageStyle: text('language_style', { enum: ['local', 'general', 'auto'] })
    .notNull()
    .default('auto'),
  closeness: text('closeness', { enum: ['close', 'normal', 'distant'] })
    .notNull()
    .default('normal'),
  enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
  pausedUntil: integer('paused_until'),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
});

export const messages = sqliteTable('messages', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  contactId: text('contact_id')
    .notNull()
    .references(() => contacts.id, { onDelete: 'cascade' }),
  role: text('role', { enum: ['user', 'assistant', 'owner_manual'] }).notNull(),
  content: text('content').notNull(),
  mediaType: text('media_type', { enum: ['image', 'audio', 'sticker', 'video'] }),
  externalMessageId: text('external_message_id'),
  createdAt: integer('created_at').notNull(),
});

export const memories = sqliteTable('memories', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  contactId: text('contact_id')
    .notNull()
    .references(() => contacts.id, { onDelete: 'cascade' }),
  fact: text('fact').notNull(),
  source: text('source', { enum: ['auto', 'manual'] }).notNull().default('auto'),
  createdAt: integer('created_at').notNull(),
});

export const botState = sqliteTable('bot_state', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
  updatedAt: integer('updated_at').notNull(),
});

export type ContactRow = typeof contacts.$inferSelect;
export type MessageRow = typeof messages.$inferSelect;
export type MemoryRow = typeof memories.$inferSelect;
