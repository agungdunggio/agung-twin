# Changelog

All notable changes to **Agung Twin** will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.1.0] - 2026-12-05

### Added
- Channel-agnostic WhatsApp digital twin powered by `@whiskeysockets/baileys` v7 with automatic LID ↔ PN JID resolution (`src/channels/whatsapp/jid.ts`).
- Human-like timing engine: multi-bubble presence-aware `MessageDebouncer` (12–60s) and `HumanReplySender` (10–30s read/typing/1–3 bubble pacing).
- Multimodal Google Gemini provider (`v1beta`) with transient `429`/`503`/`5xx` retry, fallback model chain (`gemini-3-flash-preview` → `gemini-3.1-flash-lite` → `gemini-flash-latest`), and null-tolerant Zod validation.
- SQLite persistence via `@libsql/client` + Drizzle ORM (`contacts`, `messages`, `memories`, `bot_state`) with case-insensitive memory deduplication.
- Owner safety controls: automatic manual-takeover pause, Note-to-Self commands (`!status`, `!pause`, `!resume`, `!help`), and strict escalation alerts (including incoming calls).
- Android/iOS WhatsApp `.txt` export importer (`pnpm import:wa`) and multi-stage Docker / Docker Compose support.
- Bilingual documentation (`README.md` / `README.id.md`), visual architecture diagrams (`docs/`), CI workflow, and governance templates.
