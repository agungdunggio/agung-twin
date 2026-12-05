import { z } from 'zod';
import type { IncomingMessage } from '../channels/types.js';
import type { ContactRow, MessageRow } from '../db/schema.js';
import type { StyleSampleData } from '../importers/whatsapp-export.js';

export const replyDecisionSchema = z.object({
  action: z.enum(['reply', 'escalate', 'reply_and_escalate']),
  bubbles: z
    .array(z.string())
    .nullish()
    .transform((v) => (v ?? []).map((b) => b.trim()).filter(Boolean)),
  escalationReason: z
    .string()
    .nullish()
    .transform((v) => {
      const trimmed = v?.trim();
      return trimmed ? trimmed : undefined;
    }),
  newMemories: z
    .array(z.string())
    .nullish()
    .transform((v) => (v ?? []).map((m) => m.trim()).filter(Boolean)),
});

export type ReplyDecision = z.infer<typeof replyDecisionSchema>;

export interface ReplyGenerationInput {
  personaText: string;
  contact: ContactRow;
  styleSamples?: StyleSampleData;
  memories: string[];
  recentHistory: MessageRow[];
  currentBatch: IncomingMessage[];
}

export interface AIProvider {
  generateReply(input: ReplyGenerationInput): Promise<ReplyDecision>;
}
