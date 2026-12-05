# Tech Stack & Dependencies

This document lists the libraries, tools, and design rationales behind **agung-twin**.

## Runtime & Language

| Technology | Version / Role | Why It Was Chosen |
| :--- | :--- | :--- |
| **Node.js** | `22+` (LTS / Current) | Native ESM support, modern `fetch`/WebSocket ecosystem, small Alpine/Debian Slim container footprint |
| **TypeScript** | `^7.0.2` (strict ESM) | End-to-end type safety across channel events, AI schemas, and DB queries (`NodeNext` module resolution) |
| **tsx** | `^4.23.15` | Instant TypeScript execution and watch mode (`pnpm dev`) + CLI runner (`pnpm import:wa`) |
| **pnpm** | Workspace package manager | Fast, disk-efficient dependency resolution with strict `pnpm-lock.yaml` |

## Messaging & Channel Integration

| Package | Version | Role |
| :--- | :--- | :--- |
| **`@whiskeysockets/baileys`** | `^7.0.1` | Official-protocol WhatsApp Web multi-device client (QR pairing, presence updates, read receipts, media download, call events, LID mapping) |
| **`qrcode-terminal`** | `^0.12.0` | Renders WhatsApp Linked Devices QR codes directly in terminal / Docker logs |

> **Extensibility:** `BotOrchestrator` only depends on `ChannelAdapter` (`src/channels/types.ts`). Adding another channel (e.g., Telegram or Discord) only requires implementing that interface.

## AI & Schema Validation

| Package | Version | Role |
| :--- | :--- | :--- |
| **`@google/genai`** | `^3.7.0` | Google Gemini SDK (`v1beta`) supporting structured JSON output and multimodal parts (images & audio voice notes) |
| **`zod`** | `^4.6.7` | Runtime validation for `.env`, `config/contacts.json`, and AI JSON decisions (`replyDecisionSchema`) |

> **Extensibility:** `GeminiProvider` implements `AIProvider` (`src/ai/types.ts`). You can swap in OpenAI, Anthropic, or a local Ollama provider by implementing `generateReply(input)`.

## Storage & ORM

| Package | Version | Role |
| :--- | :--- | :--- |
| **`@libsql/client`** | `^0.18.0` | Pure-JS / N-API-friendly SQLite driver (`file:./data/agung-twin.db`) that avoids native C++ build failures on newer Node.js versions (e.g., Node 25) |
| **`drizzle-orm`** | `^0.45.4` | Lightweight, type-safe SQLite query builder for `contacts`, `messages`, `memories`, and `bot_state` |
| **`drizzle-kit`** | `^0.31.11` | Schema migration / push tooling (`pnpm db:generate`, `pnpm db:push`) |

## Observability, Config & Testing

| Package | Version | Role |
| :--- | :--- | :--- |
| **`dotenv`** | `^18.0.10` | Loads `.env` configuration in local and CLI runs |
| **`pino` + `pino-pretty`** | `^10.4.0` / `^13.2.0` | Fast structured JSON logging in production with human-readable colored logs in development |
| **`vitest`** | `^5.1.2` | Fast ESM-native unit test runner covering debouncing, human-sender pacing, LID resolution, Gemini retry/fallback, WA export parsing, control commands, and SQLite repository |

## Deployment

- **Docker** (`Dockerfile`): Multi-stage `node:22-slim` build (`deps` → `build` → minimal `runner` with production dependencies only).
- **Docker Compose** (`docker-compose.yml`): Single-service setup with `restart: unless-stopped` and persistent volume mounts for `./data` and `./config`.
