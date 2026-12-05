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

`docker-compose.yml` mounts `./data:/app/data` and `./config:/app/config`, preserving your WhatsApp auth session, SQLite database, persona, and contacts across container rebuilds.

---

## 3. Remote Control via WhatsApp (Note-to-Self)

Send commands in WhatsApp **Message Yourself / Note-to-Self** (chatting with your own linked number):

| Command | Effect |
| :--- | :--- |
| `!status` | Show global status (`AKTIF` / `PAUSED`), active response mode, and per-contact pause timers |
| `!mode [fast\|normal\|slow]` | Check or switch live response speed mode (`fast`, `normal`, `slow`) |
| `!pause` | Pause all auto-replies globally |
| `!pause 60` | Pause all contacts for 60 minutes |
| `!pause target-1 30` | Pause a specific contact (by `id`, `displayName`, or `externalId`) for 30 minutes |
| `!resume` | Resume all contacts and clear global pause |
| `!resume target-1` | Resume a specific contact |
| `!help` | Display command reference |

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
- **Keep `enabled: false` for contacts you aren't ready to automate**: Only whitelisted, enabled contacts are ever processed; group chats (`@g.us`) and status broadcasts (`status@broadcast`) are always ignored.

---

## 5. Troubleshooting

| Symptom | Cause & Fix |
| :--- | :--- |
| **Incoming messages from a whitelisted contact are ignored** | In Baileys v7, 1-on-1 chats may arrive with an `@lid` JID. `src/channels/whatsapp/jid.ts` resolves `@lid` via `remoteJidAlt` and `signalRepository.lidMapping.getPNForLID`. Ensure `externalId` in `config/contacts.json` uses the contact's full international number (`628xxxx@s.whatsapp.net`) and restart after editing `contacts.json`. |
| **`404 models/... is not found for API version v1`** | Preview/lite Gemini models require `v1beta`. `GeminiProvider` explicitly sets `apiVersion: 'v1beta'`. |
| **`503 UNAVAILABLE` / `429 RESOURCE_EXHAUSTED`** | Temporary high demand or free-tier RPM/RPD limit. `GeminiProvider` automatically retries transient errors (2x) and falls back through `GEMINI_FALLBACK_MODELS` (e.g., `gemini-3.1-flash-lite`). |
| **`WhatsApp logged out` in logs** | Stop the bot, delete `data/auth/`, restart `pnpm dev`, and scan the fresh QR code. |
| **Bot replies to Note-to-Self or doesn't respond to `!status`** | Make sure the bot number and the target `externalId` are **different** phone numbers. Commands starting with `!` only execute in Note-to-Self. |
