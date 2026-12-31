---
name: verify-formal-batch-serialization
description: >-
  Formal verification specification and TLC check procedure for invariant I3
  (Per-Chat Batch Serialization, Bounded Buffering & Revoke Cleanup) covering
  BotOrchestrator, MessageDebouncer, and WhatsAppAdapter REVOKE handling.
---

# Formal Verification: Batch Serialization & Revoke Cleanup (`I3`)

Checks invariant **I3** from [`docs/INVARIANTS.md`](../../../docs/INVARIANTS.md) using a finite-state TLA+ model ([`specs/BatchSerialization.tla`](specs/BatchSerialization.tla)) and TLC configuration ([`specs/BatchSerialization.cfg`](specs/BatchSerialization.cfg)).

## Property Statement (`I3`)

1. **`AtMostOneActiveBatch`**: At most one `executeBatch` runs per `chatId` at any time (`activeCount \in {0, 1}`).
2. **`BatchBoundsRespected`**: `buffer`, `queued`, and `activeBatch` cardinalities never exceed `MaxBatch`.
3. **`RevokedMessageNeverReplied`**: Any message removed by `protocolMessage` (`REVOKE`) before entering `activeBatch` is removed from `buffer` and `queued` and is never included in `repliedIds`.

## Code-to-Spec Binding & Replay Table

| Spec Variable / Action | Source Implementation |
| --- | --- |
| `EnqueueMsg` | `BotOrchestrator.handleIncoming` → `MessageDebouncer.enqueue` (`boundBatchMessages`) |
| `RevokeMsg` | `WhatsAppAdapter.handleUpsertMessage` (`extractRevokedMessageId`) → `BotOrchestrator.handleMessageRevoked` → `MessageDebouncer.removeMessage` + `queuedBatchesByChat` filter |
| `FlushToActive` / `FlushToQueued` | `MessageDebouncer.flush` → `BotOrchestrator.processBatch` |
| `FinishActive` | `BotOrchestrator.processBatch` `while` loop draining `queuedBatchesByChat` |

## Bounds & Assumptions

Finite TLC bounds in [`specs/BatchSerialization.cfg`](specs/BatchSerialization.cfg):
- `MaxBatch = 3` (models `MAX_BATCH_MESSAGES = 20`)
- `MaxMsgId = 4` (distinct incoming message IDs `1..MaxMsgId`)

Assumptions:
- Single whitelisted, enabled DM chat.
- A message revoked *after* it has already been dispatched to `activeBatch` (AI generation in flight) is outside the pre-flush buffer guarantee.

## Running TLC

Requires Java (e.g., OpenJDK 17+) and `tla2tools.jar` set via `TLA2TOOLS_JAR`. **Do not auto-install `tla2tools.jar`.**

```bash
test -n "$TLA2TOOLS_JAR" && java -cp "$TLA2TOOLS_JAR" tlc2.TLC \
  -config .agents/skills/verify-formal-batch-serialization/specs/BatchSerialization.cfg \
  .agents/skills/verify-formal-batch-serialization/specs/BatchSerialization.tla
```

If `tla2tools.jar` or Java is missing, report the formal check as **blocked** in the PR and hand-off reply. Never claim "formally verified" from Vitest tests alone.
