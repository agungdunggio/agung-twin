# Domain & Security Invariants

Lightweight Formal Verification specification for **Agung Twin** (`src/channels`, `src/core`, `src/ai`, `src/db`, `src/notifications`, `src/config`).
Every change to message routing, takeover/pause logic, batching, media handling, AI prompting, or persistence **must** preserve the invariants below.

---

## Invariants (`I1`–`I7`)

### I1 — Strict Allowlist & Non-DM Isolation
- Group chats (`@g.us`) and status broadcasts (`status@broadcast`) are dropped before JID resolution or media download in `WhatsAppAdapter` (`src/channels/whatsapp/client.ts`) and guarded again in `BotOrchestrator.handleIncoming` (`msg.isGroup`).
- When `watchJids` is non-empty, incoming messages from JIDs outside the normalized `watchJids` allowlist are rejected before `extractWhatsAppContent` downloads media or invokes the AI provider; when empty, `BotOrchestrator.handleIncoming` still gates on `configByExternalId`.
- Disabled contacts (`!contact.enabled`) never trigger auto-reply or post-pause catch-up.

### I2 — Owner Manual Takeover & Pause Supremacy *(Formal Verification Target)*
- Whenever the owner sends a manual reply — including text, caption, or media-only messages (`fromMe = true` outside `botSentIds`; non-reply protocol/reaction/key-distribution stubs are ignored in `WhatsAppAdapter`), `BotOrchestrator.handleSelfMessage`:
  1. Increments `generationByChat` and aborts any active `AbortController` in `activeAbortByChat`.
  2. Cancels pending debounce buffers, clears paused catch-up state, and drops queued batches for that chat.
  3. Persists the manual message (`role: 'owner_manual'`) and sets `pausedUntil` via `ControlService.triggerManualTakeover`.
- Global pause (`!pause`) and per-contact pause (`!pause <target> [min]`) immediately cancel queued work and prevent any reply from being sent while `ControlService.isContactActive` is false.
- Both `BotOrchestrator.executeBatch` (before AI call, before saving `newMemories`, before sending) and `HumanReplySender.send` check `isCancelled()` so stale in-flight work never leaks bubbles after takeover or pause.
- Post-pause catch-up (`handlePauseExpiry`) only runs when the contact is still enabled and active, global pause is off, no live debouncer batch is pending, and the latest stored message still has `role === 'user'`.

### I3 — Per-Chat Batch Serialization & Bounded Buffering *(Formal Verification Target)*
- At most one `executeBatch` runs per `chatId` at any time (`activeProcessingChats`). Overlapping batches are coalesced into a single `queuedBatchesByChat` entry per `chatId` (appending messages in arrival order and bounding via `boundBatchMessages`) and processed sequentially so replies never interleave out of order.
- Every batch across `MessageDebouncer`, paused catch-up queues, and `queuedBatchesByChat` is bounded by `boundBatchMessages` (`src/core/debouncer.ts`):
  - `MAX_BATCH_MESSAGES = 20`
  - `MAX_BATCH_MEDIA_COUNT = 5`
  - `MAX_BATCH_MEDIA_BYTES = 20 * 1024 * 1024` (20 MB)
- Single media downloads enforce declared `fileLength` checks and streaming byte-limit aborts against `MAX_MEDIA_BYTES = 10 * 1024 * 1024` (10 MB) in `src/channels/whatsapp/media.ts`.
- When an allowlisted contact revokes a message (`protocolMessage` type `REVOKE`), `WhatsAppAdapter` clears raw/JID caches and `BotOrchestrator.handleMessageRevoked` removes that message from `MessageDebouncer`, paused catch-up queues, `queuedBatchesByChat`, `latestIncomingMessageIdByChat`, and SQLite (`role = 'user'`). If a buffer becomes empty, its timer is cancelled so no empty batch fires.

### I4 — View Once & Sensitive Escalation Fail-Safe
- View Once ("sekali lihat") media — including `viewOnceMessage`, `viewOnceMessageV2`, `viewOnceMessageV2Extension`, `ptvMessage`, inner `viewOnce` flags, and Linked Device unavailable payloads (`<unavailable type="*view_once*"/>` / `msg.key.isViewOnce` with missing `msg.message`) — triggers an owner escalation alert without downloading media or sending an auto-reply.
- Duplicate View Once notifications are suppressed via the bounded `handledViewOnceIds` cache (`MAX_TRACKED_SENT_IDS = 500`).
- Incoming calls, `escalate` / `reply_and_escalate` AI decisions, and provider outages alert the owner via `alertNotifier` (if configured) or WhatsApp Note-to-Self.
- Persistent AI quota/outage alerts (across primary and fallback providers) are rate-limited by `DEFAULT_AI_FAILURE_ALERT_COOLDOWN_MS` (60 minutes) to prevent alert spam.
- Optional text-only fallback providers (`groq`, `openrouter`) are skipped whenever a batch contains media attachments, and safety/content blocks (`SAFETY` / `content_filter`) never bypass to another provider.

### I5 — Bounded In-Memory Caches & Path Containment
- All per-adapter tracking caches use FIFO eviction at `500` entries by default:
  - `botSentIds` (`MAX_TRACKED_SENT_IDS = 500`)
  - `handledViewOnceIds` (`MAX_TRACKED_SENT_IDS = 500`)
  - `incomingJidByMessageId` (`MAX_TRACKED_SENT_IDS = 500`)
  - `incomingRawMessages` (`MAX_CACHED_RAW_MESSAGES = 500`)
  - `lidToPn` and `preferredRemoteJid` (`MAX_CACHED_JIDS = 500`)
- `BotRepository.getMemories` caps returned memories at `50` by default.
- `styleSampleFile` rejects path traversal (`/`, `\`, `..`), enforces `STYLE_SAMPLES_DIR` boundary containment (`targetPath.startsWith(baseDir + sep)`), and validates content with `styleSampleDataSchema`.

### I6 — Privacy, Secret Redaction & Untrusted Prompt Framing
- Runtime secrets and private data (`.env`, `config/contacts.json`, `config/persona.md`, `data/`, `docs-dev/`) are gitignored and never committed.
- Pino logger (`src/config/logger.ts`) redacts `LOGGER_REDACT_PATHS`: `apiKey`, `GEMINI_API_KEY`, `GROQ_API_KEY`, `OPENROUTER_API_KEY`, `TELEGRAM_BOT_TOKEN`, `botToken`, `TELEGRAM_CHAT_ID`, `headers.authorization`, `text`, `chatId`, and `ownJids` (plus nested `*.` variants for secret keys).
- AI output parsed by `replyDecisionSchema` (`src/ai/types.ts`) is bounded (`bubbles` ≤ 5 items / ≤ 2000 chars each, `escalationReason` ≤ 500 chars, `newMemories` ≤ 10 items / ≤ 300 chars each).
- `newMemories` are only persisted when `!isCancelled()` and the contact is still active after `generateReply` completes.

### I7 — Persistence, JID Normalization & Live Profile Consistency
- SQLite initializes with `PRAGMA foreign_keys = ON` (`src/db/index.ts`).
- Contact JIDs normalize device suffixes via `stripDeviceSuffix` (`src/channels/whatsapp/jid.ts`) and preserve LID ↔ PN mappings in bounded caches.
- Memories are deduplicated case-insensitively before insertion.
- Live `!profile` updates persist to SQLite via `BotRepository.updateContactProfile` (with per-field override markers in `bot_state`), survive restarts across `upsertContact`, and immediately sync `languageStyle` and `closeness` back into `BotOrchestrator`'s in-memory `configByExternalId` (and hydrate via `syncContactsOnStartup` on startup).

---

## Verification Matrix

> **Note:** This specification plus Vitest tests (including any property-based tests) are **not** formal proof. Never claim "formally verified" from tests alone.

| Invariant | Primary Modules | Vitest Suites | Formal Check |
| --- | --- | --- | --- |
| I1 (Allowlist & Non-DM) | `src/channels/whatsapp/client.ts`, `src/core/orchestrator.ts` | `tests/whatsapp-security.test.ts`, `tests/contacts-config.test.ts` | Tests only |
| I2 (Takeover & Pause) | `src/core/orchestrator.ts`, `src/core/control.ts`, `src/core/human-sender.ts`, `src/channels/whatsapp/client.ts` | `tests/orchestrator.test.ts`, `tests/control.test.ts`, `tests/human-sender.test.ts`, `tests/whatsapp-security.test.ts` | `.agents/skills/verify-formal-takeover-pause/` |
| I3 (Batching & Bounds) | `src/core/orchestrator.ts`, `src/core/debouncer.ts`, `src/channels/whatsapp/media.ts`, `src/channels/whatsapp/client.ts` | `tests/debouncer.test.ts`, `tests/orchestrator.test.ts`, `tests/quoted-reply.test.ts`, `tests/whatsapp-security.test.ts` | `.agents/skills/verify-formal-batch-serialization/` |
| I4 (View Once & Escalation) | `src/channels/whatsapp/client.ts`, `src/channels/whatsapp/media.ts`, `src/core/orchestrator.ts` | `tests/view-once.test.ts`, `tests/orchestrator.test.ts`, `tests/gemini-provider.test.ts`, `tests/ai-fallback.test.ts`, `tests/telegram-notifier.test.ts` | Tests only |
| I5 (Bounded Caches & Paths) | `src/channels/whatsapp/client.ts`, `src/channels/whatsapp/jid.ts`, `src/core/orchestrator.ts`, `src/db/repository.ts` | `tests/security-hardening.test.ts`, `tests/whatsapp-security.test.ts`, `tests/whatsapp-jid.test.ts` | Tests only |
| I6 (Privacy & Redaction) | `src/config/logger.ts`, `src/ai/types.ts`, `src/ai/prompt-builder.ts`, `src/notifications/telegram.ts` | `tests/security-hardening.test.ts`, `tests/ai-fallback.test.ts`, `tests/telegram-notifier.test.ts`, `tests/prompt-builder.test.ts` | Tests only |
| I7 (DB, JID & Live Profile) | `src/db/index.ts`, `src/db/repository.ts`, `src/channels/whatsapp/jid.ts`, `src/core/control.ts`, `src/core/orchestrator.ts` | `tests/db-repository.test.ts`, `tests/whatsapp-jid.test.ts`, `tests/control.test.ts`, `tests/orchestrator.test.ts` | Tests only |

See also [docs/architecture.md](architecture.md), [docs/configuration.md](configuration.md), and [docs/operations.md](operations.md).
