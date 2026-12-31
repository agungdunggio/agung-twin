---
name: verify-formal-takeover-pause
description: >-
  Formal verification specification and TLC check procedure for invariant I2
  (Owner Manual Takeover & Pause Supremacy) covering BotOrchestrator,
  ControlService, HumanReplySender, and WhatsAppAdapter fromMe detection.
---

# Formal Verification: Takeover & Pause Supremacy (`I2`)

Checks invariant **I2** from [`docs/INVARIANTS.md`](../../../docs/INVARIANTS.md) using a finite-state TLA+ model ([`specs/TakeoverPause.tla`](specs/TakeoverPause.tla)) and TLC configuration ([`specs/TakeoverPause.cfg`](specs/TakeoverPause.cfg)).

## Property Statement (`I2`)

1. Whenever the owner sends a manual reply (text, caption, or media-only `fromMe = true` outside `botSentIds`), or pauses globally/per-contact:
   - `generation` increments and any active `inFlight` AI/sending work is cancelled (`inFlightGen < generation`).
   - Pending debouncer buffer, paused catch-up queue, and queued batch for that chat are cleared/suppressed.
   - `owner_manual` is persisted as the latest message role and `pausedUntil` is set.
2. **Safety (`NoStaleSendAfterTakeoverOrPause`)**: No bubble may be sent when the work's generation is stale, when global pause is active, or when the contact is currently paused (`clock < pausedUntil`).
3. **Safety (`CatchupOnlyWhenLatestIsUserAndActive`)**: Post-pause catch-up only fires when `pausedQueueCount > 0`, `!globalPaused`, `clock >= pausedUntil`, `!debouncerPending`, and `latestMsgRole = "user"`.

## Code-to-Spec Binding & Replay Table

| Spec Variable / Action | Source Implementation |
| --- | --- |
| `OwnerManualReply` | `WhatsAppAdapter.handleUpsertMessage` (`extractSelfMessageContent`) → `BotOrchestrator.handleSelfMessage` → `ControlService.triggerManualTakeover` |
| `OwnerPauseGlobal` / `OwnerPauseContact` | `ControlService.handlePauseCommand` → `BotOrchestrator.handleSelfMessage` (`!pause`) |
| `OwnerResume` | `ControlService.handleResumeCommand` → `BotOrchestrator.handleSelfMessage` (`!resume`) |
| `IncomingUserMsg` | `BotOrchestrator.handleIncoming` |
| `DebounceFlush` | `MessageDebouncer.flush` → `BotOrchestrator.processBatch` / `executeBatch` |
| `FinishAIAndStartSend` | `BotOrchestrator.executeBatch` (post-`generateReply` cancellation & active check) |
| `SendBubble` | `HumanReplySender.send` (`isCancelled()` guard before every side effect) |
| `PauseExpiryCatchup` | `BotOrchestrator.handlePauseExpiry` |

## Bounds & Assumptions

Finite TLC bounds in [`specs/TakeoverPause.cfg`](specs/TakeoverPause.cfg):
- `MaxTicks = 4` (discrete time steps)
- `MaxGen = 4` (max generation increments)
- `MaxQueue = 2` (bounded per-chat pending queue slots)

Assumptions:
- Single whitelisted, enabled DM chat (`I1` is tested separately).
- `botSentIds` accurately filters bot echoes before `handleSelfMessage`.
- Non-reply protocol/reaction/key-distribution stubs are filtered by `extractSelfMessageContent` so they do not trigger `OwnerManualReply`.
- Database reads/writes are sequential per action; real SQLite durability is covered by `tests/db-repository.test.ts`.

## Running TLC

Requires Java (e.g., OpenJDK 17+) and `tla2tools.jar` set via `TLA2TOOLS_JAR`. **Do not auto-install `tla2tools.jar`.**

```bash
test -n "$TLA2TOOLS_JAR" && java -cp "$TLA2TOOLS_JAR" tlc2.TLC \
  -config .agents/skills/verify-formal-takeover-pause/specs/TakeoverPause.cfg \
  .agents/skills/verify-formal-takeover-pause/specs/TakeoverPause.tla
```

If `tla2tools.jar` or Java is missing, report the formal check as **blocked** in the PR and hand-off reply. Never claim "formally verified" from Vitest tests alone.
