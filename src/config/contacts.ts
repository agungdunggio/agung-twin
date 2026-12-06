import { access, readFile } from 'node:fs/promises';
import { z } from 'zod';
import { responseModeSchema } from '../core/response-mode.js';

export const contactLanguageStyleSchema = z.enum(['local', 'general', 'auto']);
export type ContactLanguageStyle = z.infer<typeof contactLanguageStyleSchema>;

export const contactClosenessSchema = z.enum(['close', 'normal', 'distant']);
export type ContactCloseness = z.infer<typeof contactClosenessSchema>;

export const contactConfigSchema = z.object({
  id: z.string().min(1),
  channel: z.enum(['whatsapp']).default('whatsapp'),
  externalId: z.string().min(1),
  displayName: z.string().min(1),
  relationship: z.string().min(1),
  styleNotes: z.string().default(''),
  languageStyle: contactLanguageStyleSchema.default('auto'),
  closeness: contactClosenessSchema.default('normal'),
  enabled: z.boolean().default(true),
  responseMode: responseModeSchema.optional(),
  debounceMs: z.number().int().min(500).optional(),
  replyDelayMinMs: z.number().int().min(0).optional(),
  replyDelayMaxMs: z.number().int().min(0).optional(),
  autoPauseMinutes: z.number().int().min(1).optional(),
  styleSampleFile: z.string().min(1).optional(),
});

export type ContactConfig = z.infer<typeof contactConfigSchema>;

const contactsFileSchema = z.array(contactConfigSchema);

/**
 * Normalizes phone numbers (`08xxx`, `+628xxx`, `628xxx`) or JIDs into a WhatsApp JID.
 */
export function normalizeWhatsAppJid(input: string): string {
  const trimmed = input.trim();
  if (trimmed.includes('@')) {
    return trimmed;
  }

  let digits = trimmed.replace(/\D/g, '');
  if (digits.startsWith('0')) {
    digits = `62${digits.slice(1)}`;
  }
  return `${digits}@s.whatsapp.net`;
}

export async function loadContactsConfig(filePath: string): Promise<ContactConfig[]> {
  try {
    await access(filePath);
  } catch {
    throw new Error(
      `Contacts config not found at "${filePath}". Copy "config/contacts.example.json" to "${filePath}" and fill in your target contact.`
    );
  }

  const raw = await readFile(filePath, 'utf-8');
  const parsed = contactsFileSchema.parse(JSON.parse(raw));
  return parsed.map((contact) => ({
    ...contact,
    externalId:
      contact.channel === 'whatsapp'
        ? normalizeWhatsAppJid(contact.externalId)
        : contact.externalId,
  }));
}
