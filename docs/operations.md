# Operations, Control & Troubleshooting

## 1. Local Development Workflow

```bash
pnpm type-check   # TypeScript type-checking (tsc --noEmit)
pnpm test         # Run Vitest suite
pnpm build        # Compile TypeScript to dist/
pnpm dev          # Start in watch mode (tsx watch src/index.ts)
```

On first launch (when `data/auth/` is empty), a WhatsApp QR code is printed in the terminal. Scan it from **WhatsApp → Linked Devices**.

---

## 2. Production Docker Deployment (24/7)

Ensure you do **not** run local `pnpm dev` and Docker at the same time with the same `data/auth/` directory (WhatsApp invalidates competing sessions on the same device credentials).

```bash
# Stop local dev first, then build and start container
docker compose up -d --build

# Follow logs (also shows QR code on first run)
docker compose logs -f
```

`docker-compose.yml` mounts `./data:/app/data` and `./config:/app/config:ro` (read-only), runs as non-root `USER node` with `cap_drop: [ALL]` and `no-new-privileges:true`, and preserves your WhatsApp auth session, SQLite database, persona, and contacts across container rebuilds.

---

## 3. Remote Control via WhatsApp (Note-to-Self)

Send commands in WhatsApp **Message Yourself / Note-to-Self** (chatting with your own linked number):

| Command | Effect |
| :--- | :--- |
| `!status` | Show global status (`AKTIF` / `PAUSED`), active response mode, and per-contact pause timers |
| `!mode [fast\|normal\|slow]` | Check or switch live response speed mode (`fast`, `normal`, `slow`) |
| `!profile` / `!profile <nama/id>` | List all contacts' `languageStyle` & `closeness` or inspect one contact |
| `!profile <nama/id> closeness <close\|normal\|distant>` | Update a contact's `closeness` live in SQLite (effective immediately without restart) |
| `!profile <nama/id> style <local\|general\|auto>` | Update a contact's `languageStyle` live in SQLite (effective immediately without restart) |
| `!memories [nama/id]` | List memory counts per contact or inspect up to 50 stored memories with their IDs |
| `!remember <nama/id> <fakta>` | Add a manual memory fact for a contact (case-insensitive deduplication, max 300 chars) |
| `!forget <nama/id> <id\|all>` | Delete a single memory by ID (`3` or `#3`) or clear all memories for a contact |
| `!pause` | Pause all auto-replies globally |
| `!pause 60` | Pause all contacts for 60 minutes |
| `!pause target-1 30` | Pause a specific contact (by `id`, `displayName`, or `externalId`) for 30 minutes |
| `!resume` | Resume all contacts and clear global pause |
| `!resume target-1` | Resume a specific contact |
| `!help` | Display command reference |

### Owner Alert Routing & 2-Way Telegram Commands
- If `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID` are configured, escalation alerts (incoming calls, View Once media, AI `escalate` / `reply_and_escalate`, and AI quota/all-fallback-failed alerts with a 60-minute cooldown) are sent to **both** Telegram and WhatsApp Note-to-Self.
- When `TELEGRAM_COMMANDS_ENABLED=true` (default), remote commands (`!status`, `!mode`, `!profile`, `!memories`, `!remember`, `!forget`, `!pause`, `!resume`, `!help`, and `/` aliases such as `/start`, `/status`) are also accepted from Telegram, strictly restricted to `TELEGRAM_CHAT_ID` (`from.is_bot === false`). Unauthorized messages are dropped (logged only as `{ authorized: false }` without message text or chat IDs).
- WhatsApp Note-to-Self command replies remain in WhatsApp Note-to-Self; Telegram command replies are sent back to `TELEGRAM_CHAT_ID`.

### Automatic Manual Takeover
Whenever you reply manually from your phone to a whitelisted contact:
1. Any pending debounced batch or typing sequence for that contact is immediately cancelled.
2. Your manual message is recorded in SQLite (`role = 'owner_manual'`) so future AI replies stay context-aware.
3. Auto-reply for that contact is paused for `autoPauseMinutes` (default `30`, or `2` during dev testing).

---

## 4. Security & Privacy Practices

- **Never commit local config or data**: `.env`, `config/contacts.json`, `config/persona.md`, `data/`, and `*.db*` are excluded by `.gitignore` and `.dockerignore`.
- **Protect `data/auth/`**: Anyone with those credential files controls your linked WhatsApp session.
- **Test with a secondary number first**: Link a spare WhatsApp number while tuning `persona.md` and timing before connecting your primary number.
- **Keep `enabled: false` for contacts you aren't ready to automate**: Only whitelisted, enabled contacts are ever processed; group chats (`@g.us`) and status broadcasts (`status@broadcast`) are dropped before JID resolution or media download.
- **Log redaction & bounded media**: Pino automatically redacts sensitive fields (`apiKey`, `GEMINI_API_KEY`, `TELEGRAM_BOT_TOKEN`, `botToken`, `TELEGRAM_CHAT_ID`, `headers.authorization`, `text`, `chatId`, `ownJids`). Incoming media enforces a `10 MB` streaming limit, and **View Once ("sekali lihat")** media is escalated to Note-to-Self without downloading or guessing content.

---

## 5. Troubleshooting

| Symptom | Cause & Fix |
| :--- | :--- |
| **Incoming messages from a whitelisted contact are ignored** | In Baileys v7, 1-on-1 chats may arrive with an `@lid` JID. `src/channels/whatsapp/jid.ts` resolves `@lid` via `remoteJidAlt` and `signalRepository.lidMapping.getPNForLID`. Ensure `externalId` in `config/contacts.json` uses the contact's full international number (`628xxxx@s.whatsapp.net`) and restart after editing `contacts.json`. |
| **`404 models/... is not found for API version v1`** | Preview/lite Gemini models require `v1beta`. `GeminiProvider` explicitly sets `apiVersion: 'v1beta'`. |
| **`503 UNAVAILABLE` / `429 RESOURCE_EXHAUSTED`** | Temporary high demand or free-tier RPM/RPD limit. `GeminiProvider` automatically retries transient errors (2x) and falls back through `GEMINI_FALLBACK_MODELS` (e.g., `gemini-3.1-flash-lite`). If all primary + fallback models fail, the bot escalates safely and sends a concise owner alert (with a 60-minute cooldown) to Telegram + Note-to-Self. |
| **`WhatsApp logged out` in logs** | Stop the bot, delete `data/auth/`, restart `pnpm dev`, and scan the fresh QR code. |
| **Bot replies to Note-to-Self or doesn't respond to `!status`** | Make sure the bot number and the target `externalId` are **different** phone numbers. Commands starting with `!` only execute in Note-to-Self. |
| **View Once ("sekali lihat") media is escalated instead of auto-replied** | Linked devices often receive `<unavailable type="view_once*"/>` stanzas without an encrypted media payload. `WhatsAppAdapter` detects both wrapped View Once payloads and Linked Device unavailable stanzas, then alerts Note-to-Self so you can open them directly on your phone. |
| **Gemini safety block escalations** | `GEMINI_SAFETY_THRESHOLD` defaults to `OFF` for casual banter tolerance, but hard Google policy blocks (`SAFETY` / `PROHIBITED_CONTENT`) safely fall back to `action: "escalate"` so nothing unexpected is sent. |
