<p align="center">
  <img src="docs/assets/icon.png" alt="Agung Twin Icon" width="128" />
</p>

<h1 align="center">Agung Twin</h1>

<p align="center">
  🌐 <strong>English</strong> · <a href="README.id.md">Bahasa Indonesia</a>
</p>

<p align="center">
  <a href="https://github.com/agungdunggio/agung-twin/actions/workflows/ci.yml"><img src="https://github.com/agungdunggio/agung-twin/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="https://github.com/agungdunggio/agung-twin/releases"><img src="https://img.shields.io/github/v/release/agungdunggio/agung-twin" alt="Release" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-blue.svg" alt="License: MIT" /></a>
  <img src="https://img.shields.io/badge/Node.js-22%2B-339933?logo=node.js&logoColor=white" alt="Node" />
  <img src="https://img.shields.io/badge/TypeScript-7-3178C6?logo=typescript&logoColor=white" alt="TypeScript" />
</p>

A personal digital-twin WhatsApp automation bot powered by **Baileys v7**, **Google Gemini (`@google/genai`)**, and **SQLite (`@libsql/client` + Drizzle ORM)**.  
Designed to reply to whitelisted contacts with human-like timing and your real typing style — while staying strictly safe through automatic manual-takeover pauses, Note-to-Self controls, and instant escalations.

---

## Architecture Overview

![agung-twin System Architecture](docs/assets/architecture.svg)

## Key Features

- **Smart Multi-Bubble Debounce + Presence Tracking**: Buffers consecutive incoming bubbles (`12s` default) and extends the timer automatically while the contact is `composing` or `recording` (capped at `60s`).
- **Human-like Delivery & Modes**: Picks a randomized response window (`fast`, `normal`, or `slow` via `!mode`), marks messages as read, shows proportional typing indicators, defaults to concise single-bubble replies with multi-context quoted replies (`replyTo`), and supports post-pause smart catch-up.
- **Baileys v7 LID ↔ PN Resolution**: Seamlessly maps WhatsApp multi-device `@lid` JIDs to canonical `@s.whatsapp.net` contacts.
- **Persona, Dialect & Closeness Profiles**: Combines `config/persona.md` and WhatsApp `.txt` chat exports with per-contact `languageStyle` (`local` / `general` / `auto`) and two-tier `closeness` (`close` more open/relaxed vs. `normal`/`distant` brief and necessary-only).
- **Multimodal, View Once & Safe Escalation**: Understands photos and voice notes (`≤ 10 MB`), detects **View Once ("sekali lihat")** media (including Linked Device unavailable stanzas) to escalate without hallucinating replies, applies configurable `GEMINI_SAFETY_THRESHOLD` (`OFF` default) with fail-safe escalation, and fans out owner alerts to **WhatsApp *Note-to-Self*** and optional **Telegram Bot** push notifications.
- **Auto-Pause & Remote Commands**: Replying manually from your phone (including media-only stickers/photos/voice notes) immediately cancels queued bot replies and pauses that contact, and revoked buffered contact messages are cleaned up automatically. Control everything remotely via WhatsApp *Note-to-Self* or optional 2-way Telegram commands (restricted to `TELEGRAM_CHAT_ID`): `!status`, `!mode`, `!profile`, `!memories`, `!remember`, `!forget`, `!pause`, `!resume`, and `!help`.
- **Resilient AI Pipeline**: Built-in retry on transient `429`/`503`/`5xx`/network errors with Gemini model fallback (`gemini-3-flash-preview` → `gemini-3.1-flash-lite` → `gemini-flash-latest`), optional 100% free text-only fallback providers (`Groq Free Tier` → `OpenRouter :free`), and a 60-minute cooldown owner alert if all models/quotas fail.

---

## Documentation

| Document | Description |
| :--- | :--- |
| [System Architecture](docs/architecture.md) | Component flow, sequence diagram, auto-pause state machine, SQLite ERD, and design decisions |
| [Tech Stack](docs/tech-stack.md) | Runtime, libraries, extensibility interfaces, and rationale |
| [Configuration Guide](docs/configuration.md) | `.env` reference, contact whitelist, persona engineering, WhatsApp `.txt` importer, and Gemini models |
| [Operations & Deployment](docs/operations.md) | Dev workflow, 24/7 Docker setup, Note-to-Self commands, security, and troubleshooting |

---

## Quick Start

1. **Install dependencies**
   ```bash
   pnpm install
   ```

2. **Create local configuration files** *(all gitignored)*
   ```bash
   cp .env.example .env
   cp config/persona.example.md config/persona.md
   cp config/contacts.example.json config/contacts.json
   ```
   Fill in:
   - `GEMINI_API_KEY` in `.env`
   - Target contacts (`628xxxx@s.whatsapp.net`) and `styleNotes` in `config/contacts.json`
   - Your persona & escalation rules in `config/persona.md`

3. **(Optional) Import writing style from a WhatsApp chat export (`.txt`)**
   ```bash
   pnpm import:wa -- --file ./data/imports/chat.txt --owner "Your Name" --contact-id target-1
   ```

4. **Start the bot & pair WhatsApp**
   ```bash
   pnpm dev
   ```
   Scan the QR code printed in the terminal via **WhatsApp → Linked Devices**, then send `!status` in **Note-to-Self** to verify.

---

## Running 24/7 with Docker

Stop any local `pnpm dev` instance first so two processes do not share `./data/auth`, then:

```bash
docker compose up -d --build
docker compose logs -f
```

---

## Scripts & Verification

```bash
pnpm type-check   # TypeScript check
pnpm test         # Run Vitest unit tests
pnpm build        # Compile to dist/
```

---

## Development Workflow & Governance

- **`main`** is the protected release branch (PR-only, no direct or force pushes, requires owner review).
- **`dev`** is the integration branch for testing new improvements and bug fixes.
- All changes start with a GitHub **Issue**, are developed on a dedicated branch from `dev`, and are merged via **Pull Request** using the `/pr` summary/evidence/merge-danger template.
- See [AGENTS.md](AGENTS.md), [CONTRIBUTING.md](CONTRIBUTING.md), [CHANGELOG.md](CHANGELOG.md), and [SECURITY.md](SECURITY.md) for details.

## Disclaimer

Intended for personal productivity and experimentation with explicit consent/awareness. Avoid spamming or unsolicited bulk messaging; review WhatsApp's Terms of Service before deploying on your primary account.
