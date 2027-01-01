# Configuration Guide

All personal configurations, secrets, and chat data are intentionally **gitignored** so you can customize the bot safely without exposing private data.

---

## 1. Environment Variables (`.env`)

Copy `.env.example` to `.env` and fill in your values:

```bash
cp .env.example .env
```

| Variable | Default | Required | Description |
| :--- | :--- | :---: | :--- |
| `NODE_ENV` | `development` | No | `development`, `production`, or `test` (`development` enables `pino-pretty`) |
| `LOG_LEVEL` | `info` | No | `fatal`, `error`, `warn`, `info`, `debug`, `trace`, `silent` |
| `AI_PROVIDER` | `gemini` | No | Active AI provider (`gemini`) |
| `GEMINI_API_KEY` | — | **Yes** | Google AI Studio API key (required for bot startup, optional for `import:wa`) |
| `GEMINI_MODEL` | `gemini-3-flash-preview` | No | Primary Gemini model |
| `GEMINI_FALLBACK_MODELS` | `gemini-3.1-flash-lite,gemini-flash-latest` | No | Comma-separated fallback models used when primary hits `429`/`503`/`404` |
| `GEMINI_SAFETY_THRESHOLD` | `OFF` | No | Gemini safety filter threshold across core harm categories (`OFF`, `BLOCK_NONE`, `BLOCK_ONLY_HIGH`, `BLOCK_MEDIUM_AND_ABOVE`, `BLOCK_LOW_AND_ABOVE`). Content still blocked by Gemini fail-safes to `escalate`. |
| `GROQ_API_KEY` | — | No | Optional 100% free Groq API key (no card required) for text-only fallback when Gemini fails (`429`/`503`/network error). Redacted in logs. |
| `GROQ_MODEL` | `llama-3.3-70b-versatile` | No | Primary Groq fallback model |
| `GROQ_FALLBACK_MODELS` | `llama-3.1-8b-instant` | No | Comma-separated Groq fallback models |
| `OPENROUTER_API_KEY` | — | No | Optional 100% free OpenRouter API key (no card required) for secondary text-only fallback. Redacted in logs. |
| `OPENROUTER_MODEL` | `openrouter/free` | No | Primary OpenRouter fallback model (keep `:free` / `openrouter/free` for `$0` usage) |
| `OPENROUTER_FALLBACK_MODELS` | `""` | No | Comma-separated OpenRouter fallback models |
| `DATABASE_URL` | `file:./data/agung-twin.db` | No | libSQL / SQLite connection URL |
| `WA_AUTH_DIR` | `./data/auth` | No | Directory storing Baileys multi-file WhatsApp session credentials |
| `PERSONA_PATH` | `./config/persona.md` | No | Path to your persona instructions |
| `CONTACTS_PATH` | `./config/contacts.json` | No | Path to your whitelisted contacts JSON |
| `STYLE_SAMPLES_DIR` | `./data/style-samples` | No | Directory containing imported `.json` chat style samples |
| `RESPONSE_MODE` | `normal` | No | Response speed preset: `fast` (debounce 3.5s/15s, delay 2-6s, 120ms/char), `normal` (12s/60s, 10-30s, 150ms/char), or `slow` (20s/90s, 35-90s, 185ms/char) |
| `DEBOUNCE_MS` | Preset | No | Optional idle wait (ms) override after last incoming bubble |
| `DEBOUNCE_MAX_WAIT_MS` | Preset | No | Optional maximum wait (ms) override if contact keeps typing continuously |
| `REPLY_DELAY_MIN_MS` | Preset | No | Optional minimum human-like response window (ms) override |
| `REPLY_DELAY_MAX_MS` | Preset | No | Optional maximum human-like response window (ms) override |
| `AUTO_PAUSE_MINUTES` | `30` | No | Default pause duration (minutes) when owner replies manually from phone |
| `HISTORY_LIMIT` | `25` | No | Number of recent messages loaded into prompt context |
| `TELEGRAM_BOT_TOKEN` | — | No | Optional Telegram Bot API token (must be paired with `TELEGRAM_CHAT_ID`; redacted in logs) |
| `TELEGRAM_CHAT_ID` | — | No | Optional numeric Telegram chat/user ID for owner escalation alerts & remote commands (must be paired with `TELEGRAM_BOT_TOKEN`) |
| `TELEGRAM_COMMANDS_ENABLED` | `true` | No | Enable 2-way Telegram remote commands (long-polling `getUpdates`, strictly restricted to `TELEGRAM_CHAT_ID`) |

### Optional: Telegram Bot Owner Alerts

When both `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID` are set, owner escalation alerts (incoming calls, View Once media, AI escalations, and AI quota/outage alerts) are delivered to **both** Telegram and WhatsApp Note-to-Self. When `TELEGRAM_COMMANDS_ENABLED=true` (default), you can also send remote commands (`!status`, `!mode`, `!profile`, `!memories`, `!remember`, `!forget`, `!pause`, `!resume`, `!help`, or `/` aliases like `/start`, `/status`) directly from Telegram — strictly restricted to `TELEGRAM_CHAT_ID`.

Setup steps:
1. Message `@BotFather` on Telegram and run `/newbot` to create a bot and copy its `TELEGRAM_BOT_TOKEN`.
2. Open a chat with your new bot in Telegram and send `/start` (a bot cannot message you until you initiate the chat).
3. Get your numeric `TELEGRAM_CHAT_ID` (e.g., via `@userinfobot` or `https://api.telegram.org/bot<TOKEN>/getUpdates`).
4. Add both variables to `.env` and restart the bot. Leave both unset/commented if you only want WhatsApp Note-to-Self alerts.

---

## 2. Contact Whitelist (`config/contacts.json`)

Copy the template and add only the contacts you want the bot to handle:

```bash
cp config/contacts.example.json config/contacts.json
```

Example entry:

```json
[
  {
    "id": "target-1",
    "channel": "whatsapp",
    "externalId": "6280000000000@s.whatsapp.net",
    "displayName": "Nama Target",
    "relationship": "teman dekat / rekan",
    "styleNotes": "Santai, akrab, sering kirim beberapa bubble berturut-turut.",
    "languageStyle": "auto",
    "closeness": "normal",
    "enabled": true,
    "responseMode": "normal",
    "autoPauseMinutes": 30,
    "styleSampleFile": "target-1.json"
  }
]
```

### Field Notes
- **`externalId`**: Accepts `628xxx@s.whatsapp.net`, `08xxx`, or `+628xxx` (automatically normalized to `@s.whatsapp.net`). Incoming `@lid` messages from that contact are automatically resolved to their canonical `@s.whatsapp.net` JID.
- **`styleNotes`**: Per-contact tone guidance injected into the prompt (e.g., dialect/formality hints, nicknames, or topics).
- **`languageStyle`**: Optional dialect/language mode (`local`, `general`, or `auto` [default]). `local` strictly follows the regional/local mode in your persona, `general` strictly uses casual standard Indonesian, and `auto` infers from `styleNotes`, saved memories, and recent/incoming chat vocabulary (defaulting safely to `general`).
- **`closeness`**: Optional relationship closeness level (`close`, `normal` [default], or `distant`) that guides tone, waiting expressions, follow-up question style, and openness: `close` is more open and relaxed (handles casual adult/edgy banter naturally without being stiff or preachy), while `normal` and `distant` keep replies brief, calm, and necessary-only with polite distance.
- **Per-contact overrides**: `responseMode` (`fast`, `normal`, `slow`), `debounceMs`, `replyDelayMinMs`, `replyDelayMaxMs`, and `autoPauseMinutes` are optional and fall back to `.env` defaults (or live `!mode` when set).
- **`styleSampleFile`**: Filename inside `STYLE_SAMPLES_DIR` (e.g., `target-1.json`).

> Restart the bot after editing `config/contacts.json` so updated contacts sync to SQLite.

---

## 3. Persona Engineering (`config/persona.md`)

Copy the template:

```bash
cp config/persona.example.md config/persona.md
```

`config/persona.md` is **reloaded on every incoming message batch**, so you can tune wording, slang, and escalation rules without restarting the server.

Recommended sections to include:
- **Identity & Daily Context**: Name, timezone, typical work/activity (so the AI never invents false activities).
- **Anti-AI Rules**: Instruct the model not to end every reply with a follow-up question and never to use markdown formatting (`**bold**`, bullet lists).
- **Micro-Language & Regional Variants**: Exact spelling, lowercase ratio, abbreviations, and clear separation between regional/local slang (`local`) vs. general casual Indonesian (`general`) driven by `languageStyle`, `closeness`, and `styleNotes`.
- **Closeness-Based Openness**: Differentiate `close` (more open, relaxed, handles casual edgy/adult banter naturally) vs. `normal` / `distant` (brief, calm, necessary-only replies) matching `config/persona.example.md`.
- **Strict Escalation Triggers**: Schedules/appointments, money/transfers, emotional conflict, unknown personal facts, or bot suspicion.

---

## 4. Importing WhatsApp Chat History (`pnpm import:wa`)

Export a 1-on-1 chat from WhatsApp (**Export Chat → Without Media**) on Android or iOS, place the `.txt` file in `data/imports/`, and run:

```bash
pnpm import:wa -- --file data/imports/chat.txt --owner "Your WhatsApp Name" --contact-id target-1
```

What the importer (`src/importers/whatsapp-export.ts`) does:
- Parses both Android (`DD/MM/YY, HH.MM - Name: ...`) and iOS (`[DD/MM/YY, HH.MM.SS] Name: ...`) formats, including multi-line messages.
- Strips Unicode directional marks and filters system/omitted-media/deleted/call-log lines.
- Computes aggregate style stats (`totalOwnerMessages`, `avgCharsPerBubble`, `multiBubbleRatio`, `lowercaseRatio`, `topWords`) and extracts up to 20 recent back-and-forth exchanges into `data/style-samples/<contact-id>.json`.
- If `--owner` matches 0 messages, the CLI exits with code `1` and lists the sender names detected in the file.

---

## 5. Gemini Models & Free Tier Notes

- **API Version**: `GeminiProvider` uses `v1beta` so preview and lite models work out of the box.
- **Model Selection**:
  - `gemini-3-flash-preview`: Strong persona & Indonesian nuance; supports multimodal (images & voice notes).
  - `gemini-3.1-flash-lite`: Very fast, low latency, high stability under free-tier load — ideal as primary for speed or as first fallback.
- **Free Tier Quotas**: Limits are enforced per Google Cloud project across **RPM** (requests/minute), **TPM** (tokens/minute), and **RPD** (requests/day, resetting midnight Pacific Time). API keys do not expire by time alone unless revoked or the project is disabled. Note that free-tier prompts/outputs may be used by Google for product improvement; switch to a paid tier if you require zero-retention guarantees.

### Optional: 100% Free AI Fallback Chain (`$0` / No Credit Card)

When `GROQ_API_KEY` and/or `OPENROUTER_API_KEY` are set, the bot enables a zero-dependency fallback chain:

`Gemini (primary, text + media)` → `Groq Free Tier (text-only)` → `OpenRouter :free (text-only)`

- **Media safeguard**: Batches containing images or voice notes are **never** routed to text-only fallback providers; if Gemini fails on a media batch, the bot skips text-only fallbacks and escalates safely.
- **Safety block safeguard**: Content blocked by a provider's safety filter (`SAFETY` / `content_filter`) escalates immediately and is **never** bypassed to another provider.
- **Cost guarantee**: Keep `OPENROUTER_MODEL=openrouter/free` (or explicit `:free` model IDs) so usage stays `$0` with hard `429` caps. Both `GROQ_API_KEY` and `OPENROUTER_API_KEY` are automatically redacted from logs.
