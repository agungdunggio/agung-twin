# System Architecture

![Agung Twin System Architecture](./assets/architecture.svg)

## Overview & Design Goals

**Agung Twin** is a personal WhatsApp digital-twin automation engine designed around four core principles:

1. **Human-like Cadence**: Real users rarely reply instantly to a single bubble. The bot waits for multi-bubble bursts to finish (`MessageDebouncer`), supports `fast`/`normal`/`slow` speeds (`!mode`), marks messages as read, shows a proportional `composing` typing indicator, and defaults to a concise single bubble with multi-context quoted replies (`HumanReplySender`).
2. **Strict Whitelist & Safe Escalation**: Only contacts explicitly enabled in `config/contacts.json` are processed, with per-contact `languageStyle` and two-tier `closeness` profiles. Sensitive topics (schedules, money, emotional conflicts, unknown personal facts, bot suspicion, incoming calls, or **View Once** media) trigger an immediate Note-to-Self alert rather than hallucinated replies.
3. **Zero-Friction Owner Takeover**: Replying manually from your phone automatically cancels any queued bot response and pauses auto-reply for that contact. Remote commands (`!status`, `!pause`, `!resume`, `!help`) work directly from WhatsApp *Note-to-Self*.
4. **Channel- & Model-Agnostic Core**: The core orchestrator talks only to `ChannelAdapter` and `AIProvider` interfaces, making it straightforward to add new channels or swap LLM providers.

---

## Component Architecture

```mermaid
flowchart LR
    WA["WhatsApp WebSocket\n(Baileys v7)"] --> Adapter["WhatsAppAdapter\nsrc/channels/whatsapp/client.ts"]
    Adapter --> JID["LID ↔ PN Resolver\njid.ts"]
    Adapter --> Media["Media Extractor ≤10MB\nmedia.ts"]
    Adapter --> Orch["BotOrchestrator\nsrc/core/orchestrator.ts"]

    Orch --> Debouncer["MessageDebouncer\ndebouncer.ts"]
    Orch --> Control["ControlService\ncontrol.ts"]
    Orch --> Sender["HumanReplySender\nhuman-sender.ts"]
    Orch --> Repo["BotRepository\nsrc/db/repository.ts"]

    Debouncer --> Orch
    Orch --> Prompt["PromptBuilder\nsrc/ai/prompt-builder.ts"]
    Prompt --> Gemini["GeminiProvider\ngemini-provider.ts"]
    Gemini --> Zod["replyDecisionSchema\ntypes.ts"]
    Zod --> Orch

    Repo --> SQLite[("SQLite via @libsql/client\nDrizzle ORM")]
```

---

## Message Processing Sequence

```mermaid
sequenceDiagram
    actor Contact as Whitelisted Contact
    participant WA as WhatsAppAdapter (Baileys v7)
    participant Deb as MessageDebouncer
    participant Orch as BotOrchestrator
    participant DB as SQLite (BotRepository)
    participant AI as GeminiProvider (v1beta)
    participant Send as HumanReplySender
    actor Owner as Owner (Note-to-Self)

    Contact->>WA: Bubble 1 ("hey")
    WA->>WA: Resolve @lid → @s.whatsapp.net
    WA->>Orch: onIncomingMessage
    Orch->>DB: appendMessage(role="user")
    Orch->>Deb: enqueue(msg, 12s)

    Contact->>WA: Typing presence + Bubble 2 ("free?")
    WA->>Deb: handlePresence("composing") → extend timer (cap 60s)
    WA->>Deb: enqueue(msg2)

    Note over Deb: 12s idle elapsed
    Deb->>Orch: processBatch(chatId, [msg1, msg2])
    Orch->>DB: Load memories + recent history
    Orch->>Orch: Load persona.md + style-samples/*.json
    Orch->>AI: generateReply(prompt + media parts)
    AI-->>Orch: { action, bubbles, escalationReason, newMemories }

    alt action == "escalate"
        Orch->>Owner: sendOwnerAlert(summary + reason)
    else action == "reply" or "reply_and_escalate"
        Orch->>Send: send(bubbles, 10–30s window)
        Send->>WA: markAsRead(batchIds)
        loop For each bubble (1–3)
            Send->>WA: setTyping(true) → sleep → setTyping(false)
            Send->>WA: sendText(bubble)
            Orch->>DB: appendMessage(role="assistant")
        end
        opt action == "reply_and_escalate"
            Orch->>Owner: sendOwnerAlert(reason + bot reply)
        end
    end
```

---

## Auto-Pause & Takeover State Machine

```mermaid
stateDiagram-v2
    [*] --> Active: Contact enabled in config/contacts.json
    Active --> Paused: Owner replies manually from phone\n(autoPauseMinutes)
    Active --> Paused: Owner sends !pause <contact> [min]
    Active --> GlobalPaused: Owner sends !pause
    Paused --> Active: Pause timer expires\n(auto-cleared on next message)
    Paused --> Active: Owner sends !resume [contact]
    GlobalPaused --> Active: Owner sends !resume
```

Whenever a manual reply is detected (`fromMe = true` and message ID is not in the bot's sent-ID ring buffer), `BotOrchestrator` increments the chat's **generation counter** (`generationByChat`) and cancels the debouncer. Any in-flight AI request or `HumanReplySender` loop checks `isCancelled()` before marking read, typing, or sending.

---

## Database Schema

Stored in SQLite (`file:./data/agung-twin.db`) via `@libsql/client` and Drizzle ORM (`src/db/schema.ts`):

```mermaid
erDiagram
    CONTACTS ||--o{ MESSAGES : has
    CONTACTS ||--o{ MEMORIES : has

    CONTACTS {
        text id PK
        text channel
        text external_id UK
        text display_name
        text relationship
        text style_notes
        text language_style "local | general | auto"
        text closeness "close | normal | distant"
        integer enabled
        integer paused_until
        integer created_at
        integer updated_at
    }

    MESSAGES {
        integer id PK
        text contact_id FK
        text role "user | assistant | owner_manual"
        text content
        text media_type "image | audio | sticker | video"
        text external_message_id
        integer created_at
    }

    MEMORIES {
        integer id PK
        text contact_id FK
        text fact
        text source "auto | manual"
        integer created_at
    }

    BOT_STATE {
        text key PK
        text value
        integer updated_at
    }
```

---

## Module Directory Map

| Path | Responsibility |
| :--- | :--- |
| `src/index.ts` | Application bootstrap, dependency wiring, graceful `SIGINT`/`SIGTERM` shutdown |
| `src/config/env.ts` | Zod-validated environment configuration |
| `src/config/contacts.ts` | Whitelist loader and WhatsApp JID normalization (`08xxx` / `+628xxx` → `@s.whatsapp.net`) |
| `src/config/logger.ts` | Structured `pino` logger (`pino-pretty` in dev) with sensitive-field redaction |
| `src/channels/types.ts` | Channel-agnostic `ChannelAdapter`, `IncomingMessage`, `PresenceEvent`, `CallEvent` contracts |
| `src/channels/whatsapp/client.ts` | Baileys v7 socket lifecycle, allowlist filtering, raw `CB:message` unavailable View Once detection, reconnect backoff, echo filtering |
| `src/channels/whatsapp/jid.ts` | Canonical LID ↔ PN JID resolution (`remoteJidAlt`, bounded cache, `signalRepository.lidMapping`) |
| `src/channels/whatsapp/media.ts` | Text extraction, View Once detection, and streaming media download (`image` / `audio` ≤ 10 MB, `sticker` detection) |
| `src/core/debouncer.ts` | Multi-bubble aggregation window extended by `composing`/`recording` presence up to `maxWaitMs` |
| `src/core/human-sender.ts` | Randomized response window, `markAsRead`, proportional `typing`, 1–3 bubble pacing |
| `src/core/control.ts` | `!status`, `!mode`, `!pause`, `!resume`, `!help` command handler and manual-takeover pause logic |
| `src/core/orchestrator.ts` | Central coordinator, generation-based cancellation, View Once & escalation alerts, context loading |
| `src/ai/types.ts` | `AIProvider` interface and null-tolerant Zod `replyDecisionSchema` |
| `src/ai/prompt-builder.ts` | Assembles persona, contact profile, style samples, memories, history, and incoming batch |
| `src/ai/gemini-provider.ts` | `@google/genai` (`v1beta`) client with `safetySettings`, `AbortSignal`, transient retry (`429`/`5xx`), and fallback chain |
| `src/db/schema.ts` | Drizzle SQLite schema (`contacts`, `messages`, `memories`, `bot_state`) |
| `src/db/index.ts` | `@libsql/client` connection and idempotent table initialization |
| `src/db/repository.ts` | Data access methods and case-insensitive memory deduplication |
| `src/importers/whatsapp-export.ts` | Android/iOS `.txt` chat parser, system/omitted-media filter, and style stats extractor |
| `src/cli/import-wa.ts` | CLI entry point for `pnpm import:wa` |

---

## Key Architectural Decisions

- **Baileys v7 LID ↔ PN Canonicalization**: WhatsApp multi-device increasingly delivers 1-on-1 messages using `@lid` (Linked ID) JIDs instead of `@s.whatsapp.net` phone-number JIDs. `jid.ts` resolves `@lid` via `remoteJidAlt`, an in-memory map, and `signalRepository.lidMapping.getPNForLID`, while remembering the incoming `remoteJid` so read receipts, typing indicators, and replies route back reliably.
- **`@libsql/client` over `better-sqlite3`**: Chosen so the project runs cleanly on modern Node.js runtimes (Node 22–25+) without native C++ addon compilation issues.
- **Generation Counter Race Protection**: If the owner replies manually while Gemini is mid-request or `HumanReplySender` is mid-typing, bumping `generationByChat` aborts delivery cleanly before any bubble leaks out.
- **Gemini `v1beta` + Retry/Fallback + Null-Safe Zod**: `@google/genai` defaults to `v1`, whereas newer preview/lite models require `v1beta`. `GeminiProvider` explicitly targets `v1beta`, retries transient `429`/`503`/`5xx` spikes, falls back across `GEMINI_FALLBACK_MODELS`, and normalizes `null` JSON fields via Zod transforms.
