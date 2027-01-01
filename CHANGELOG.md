# Changelog

All notable changes to **Agung Twin** will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.6.0] - 2027-01-01

### Added
- Zero-dependency 100% free (`$0` / no credit card required) text-only AI fallback chain (`Gemini → Groq Free Tier → OpenRouter :free`) via `OpenAICompatibleProvider`, `FallbackAIProvider`, and `createAIProvider` (#64, #65).
- Optional `GROQ_API_KEY`, `GROQ_MODEL`, `GROQ_FALLBACK_MODELS`, `OPENROUTER_API_KEY`, `OPENROUTER_MODEL`, and `OPENROUTER_FALLBACK_MODELS` env configuration, `LOGGER_REDACT_PATHS` secret redaction, bounded HTTP error body reading, media-batch skip safeguard, safety-block non-bypass, documentation, and unit tests (#64, #65).

### Fixed
- Retry transient network errors (`fetch failed`, `ECONNRESET`, `ETIMEDOUT`, `EAI_AGAIN`, `socket hang up`) in `GeminiProvider` and surface `providerFailure` so fallback providers can take over (#64, #65).

## [0.5.0] - 2026-12-31

### Added
- Note-to-Self memory management commands (`!memories`, `!remember`, `!forget`) with contact-scoped deletion/clearing and a 300-character fact bound (#56, #61).
- 2-way Telegram Bot remote commands (`TelegramCommandPoller` long-polling `getUpdates`, `TELEGRAM_COMMANDS_ENABLED` defaulting to `true`), strictly restricted to `TELEGRAM_CHAT_ID` with `from.is_bot === false`, pre-startup stale message filtering, `/` command aliases, and shared `BotOrchestrator.executeOwnerCommand` (#57, #62).
- Project-scoped formal verification skills and TLC2-verified TLA+ specifications for `I2` (`.agents/skills/verify-formal-takeover-pause/`) and `I3` (`.agents/skills/verify-formal-batch-serialization/`) alongside `docs/INVARIANTS.md` (#51, #52, #53, #54, #58, #59).

### Fixed
- Trigger owner manual takeover and persist `owner_manual` history (with `mediaType`) for media-only `fromMe` replies (stickers, photos, voice notes, videos, documents, locations, contacts, view-once) without downloading media bytes, while ignoring bot echoes and protocol/reaction stubs (#53, #58).
- Handle incoming `protocolMessage` (`REVOKE`) deletions from allowlisted contacts by cleaning adapter caches, removing revoked messages from `MessageDebouncer` (cancelling timers when empty), paused catch-up queues, `queuedBatchesByChat`, and SQLite (`role = 'user'`) (#54, #59).
- Preserve live `!profile` overrides (`languageStyle`, `closeness`) across restarts via `bot_state` override markers in `BotRepository` and startup hydration via `syncContactsOnStartup` (#55, #60).

### Changed
- Aligned agent/contributor workflow (`AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, `CONTRIBUTING.md`, `.github/pull_request_template.md`) and `.gitignore` coverage for local AI tool state (#49, #50, #51, #52).
- Updated dependencies: `@whiskeysockets/baileys` `7.2.1` → `7.3.0` (#48), `@google/genai` `3.9.0` → `3.12.0` (#47), `tsx` `4.23.15` → `4.23.16`, and `typescript` `7.0.2` → `7.1.2` (#44).

## [0.4.0] - 2026-12-16

### Added
- Optional Telegram Bot push notification notifier (`TELEGRAM_BOT_TOKEN` + `TELEGRAM_CHAT_ID`) via built-in Node `fetch()`, fanning out escalation alerts (schedules/money, View Once media, incoming calls, and AI outages) in parallel with WhatsApp Note-to-Self while redacting bot tokens in logs (#37, #38).
- Live per-contact `!profile <nama/id> [closeness|style <nilai>]` Note-to-Self command to inspect or update `languageStyle` and `closeness` in SQLite without restarting (#37, #38).
- AI quota / all-fallback-failed owner alert with a 60-minute cooldown so persistent Gemini outages notify the owner without spamming (#37, #38).

### Changed
- Updated dependencies: `@whiskeysockets/baileys` `7.0.1` → `7.2.1` (#41), `@google/genai` `3.7.0` → `3.9.0` (#40), and `@types/node` `26.6.11` → `26.6.12` (#39).

## [0.3.0] - 2026-12-09

### Added
- Configurable `GEMINI_SAFETY_THRESHOLD` environment variable (default `OFF`) applying Gemini `safetySettings` across core harm categories while preserving fail-safe escalation when Gemini still blocks content (#32, #33).
- Two-tier `closeness` openness guidance in `PromptBuilder` and `config/persona.example.md` (`close` more open/relaxed vs `normal`/`distant` brief and necessary-only) (#32, #33).
- Automatic WhatsApp View Once ("sekali lihat") media detection (`viewOnceMessage`, `viewOnceMessageV2`, `viewOnceMessageV2Extension`, `ptvMessage`, inner `viewOnce` flags) and Note-to-Self escalation without downloading or hallucinating replies (#32, #33).

### Fixed
- Detect Linked Device unavailable View Once payloads (`msg.key.isViewOnce` with `msg.message === undefined` and raw `CB:message` `<unavailable type="*view_once*"/>` stanzas without `<enc>`/`<plaintext>`) with bounded FIFO deduplication so live View Once messages reliably trigger a single escalation alert (#34, #35).

### Documentation
- Synced `README.md`, `README.id.md`, `docs/configuration.md`, `docs/operations.md`, and `docs/architecture.md` with View Once escalation, `GEMINI_SAFETY_THRESHOLD`, two-tier `closeness` openness, `languageStyle`, `!mode`, security hardening, and updated SQLite ERD.

## [0.2.2] - 2026-12-08

### Security
- Drop `@g.us` group chats and `status@broadcast` before JID resolution or media download, and enforce the `watchJids` allowlist before `extractWhatsAppContent` in `WhatsAppAdapter` (#29, #30).
- Enforce declared `fileLength` checks and streaming byte-limit aborts (`downloadMediaMessage(..., 'stream')`) against `MAX_MEDIA_BYTES` (10 MB) in `src/channels/whatsapp/media.ts` (#29, #30).
- Bound message batches (`MAX_BATCH_MESSAGES = 20`, `MAX_BATCH_MEDIA_COUNT = 5`, `MAX_BATCH_MEDIA_BYTES = 20 MB`) across `MessageDebouncer`, paused catch-up queues, coalesced batches, and `GeminiProvider.generateReply` (#29, #30).
- Bound `lidToPn` and `preferredRemoteJid` caches with FIFO eviction (`500` entries) in `WhatsAppAdapter` and `resolveCanonicalJid` (#29, #30).
- Propagate `AbortSignal` into `GeminiProvider.generateReply`, check cancellation before saving `newMemories`, cap `replyDecisionSchema` output fields, and frame/sanitize untrusted memories and prompt lines in `buildReplyPrompt` (#29, #30).
- Enable SQLite `PRAGMA foreign_keys = ON`, cap default `getMemories(contactId, limit = 50)`, sanitize contact JID device suffixes and `styleSampleFile` path traversal, validate `STYLE_SAMPLES_DIR` containment + Zod schema on style samples, and redact sensitive fields (`apiKey`, `GEMINI_API_KEY`, `headers.authorization`, `text`, `chatId`, `ownJids`) in Pino logs (#29, #30).
- Harden container runtime: pin `pnpm@10.30.3` and run as non-root `USER node` in `Dockerfile`; mount `./config:/app/config:ro` with `no-new-privileges:true` and `cap_drop: [ALL]` in `docker-compose.yml` (#29, #30).

## [0.2.1] - 2026-12-07

### Fixed
- Serialize per-chat `processBatch` execution and coalesce overlapping message bursts so replies never interleave out of order (#26, #27).
- Auto-quote stale single-message or unquoted first-bubble batches via `resolveQuotedMessageId` when newer incoming messages arrive before sending (#26, #27).
- Strengthen multi-context `replyTo` and 1-bubble-per-topic prompt guidance plus unambiguous single-gap `replyTo` repair for 3+ message batches (#26, #27).

## [0.2.0] - 2026-12-06

### Added
- Realistic word/character typing pacing, incoming/outgoing WhatsApp quoted replies, and `fast`/`normal`/`slow` response modes via `!mode` (#12, #14).
- Post-pause smart catch-up reply for unanswered messages and AI `action: "ignore"` for pure conversation closers (#13, #16).
- Contact `languageStyle` (`local` / `general` / `auto`) and `closeness` (`close` / `normal` / `distant`) profiles with automatic dialect inference and backward-compatible SQLite migration (#19, #21).
- Project-scoped `workspace-cleanup` Antigravity agent skill with dry-run-first cleanup script and Vitest integration suite (#22, #23).
- Repository 1-bit icon in README headers (#9, #10), GitHub Actions CI verification workflow, and Dependabot configuration (#1, #2).

### Changed
- Default replies to a single concise bubble for simple single messages and suppress quoted replies (`replyTo`) when the incoming batch contains only 1 message (#18, #20).
- Documented mandatory release & Semantic Versioning workflow (`major` / `minor` / `patch`, `package.json`, `CHANGELOG.md`, git tag, and GitHub Release) in `AGENTS.md`, `GEMINI.md`, and `CLAUDE.md`.

## [0.1.0] - 2026-12-05

### Added
- Channel-agnostic WhatsApp digital twin powered by `@whiskeysockets/baileys` v7 with automatic LID ↔ PN JID resolution (`src/channels/whatsapp/jid.ts`).
- Human-like timing engine: multi-bubble presence-aware `MessageDebouncer` (12–60s) and `HumanReplySender` (10–30s read/typing/1–3 bubble pacing).
- Multimodal Google Gemini provider (`v1beta`) with transient `429`/`503`/`5xx` retry, fallback model chain (`gemini-3-flash-preview` → `gemini-3.1-flash-lite` → `gemini-flash-latest`), and null-tolerant Zod validation.
- SQLite persistence via `@libsql/client` + Drizzle ORM (`contacts`, `messages`, `memories`, `bot_state`) with case-insensitive memory deduplication.
- Owner safety controls: automatic manual-takeover pause, Note-to-Self commands (`!status`, `!pause`, `!resume`, `!help`), and strict escalation alerts (including incoming calls).
- Android/iOS WhatsApp `.txt` export importer (`pnpm import:wa`) and multi-stage Docker / Docker Compose support.
- Bilingual documentation (`README.md` / `README.id.md`), visual architecture diagrams (`docs/`), CI workflow, and governance templates.
