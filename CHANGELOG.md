# Changelog

All notable changes to **Agung Twin** will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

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
