import { z } from 'zod';
import type { IncomingMessage } from '../channels/types.js';
import type { ContactRow, MessageRow } from '../db/schema.js';
import type { StyleSampleData } from '../importers/whatsapp-export.js';

const replyToItemSchema = z
  .union([z.number(), z.null(), z.undefined()])
  .transform((v): number | null => {
    if (typeof v !== 'number' || !Number.isInteger(v) || v < 1) {
      return null;
    }
    return v;
  });

const rawReplyDecisionSchema = z.object({
  action: z.enum(['reply', 'ignore', 'escalate', 'reply_and_escalate']),
  bubbles: z
    .array(z.string())
    .nullish()
    .transform((v) => v ?? []),
  replyTo: z.array(replyToItemSchema).nullish(),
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

export interface ReplyDecision {
  action: 'reply' | 'ignore' | 'escalate' | 'reply_and_escalate';
  bubbles: string[];
  replyTo?: Array<number | null>;
  escalationReason: string | undefined;
  newMemories: string[];
}

export const replyDecisionSchema = rawReplyDecisionSchema.transform((val): ReplyDecision => {
  const bubbles: string[] = [];
  const alignedReplyTo: Array<number | null> = [];
  const hasReplyTo = Array.isArray(val.replyTo);

  val.bubbles.forEach((rawBubble, idx) => {
    const trimmed = rawBubble.trim();
    if (!trimmed) return;
    bubbles.push(trimmed);
    if (hasReplyTo) {
      alignedReplyTo.push(val.replyTo![idx] ?? null);
    }
  });

  const base: ReplyDecision = {
    action: val.action,
    bubbles,
    escalationReason: val.escalationReason,
    newMemories: val.newMemories,
  };

  if (hasReplyTo) {
    base.replyTo = alignedReplyTo;
  }

  return base;
});

export interface ReplyGenerationInput {
  personaText: string;
  contact: ContactRow;
  styleSamples?: StyleSampleData;
  memories: string[];
  recentHistory: MessageRow[];
  currentBatch: IncomingMessage[];
  isPostPauseCatchup?: boolean;
}

export interface AIProvider {
  generateReply(input: ReplyGenerationInput): Promise<ReplyDecision>;
}
