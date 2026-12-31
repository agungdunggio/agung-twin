--------------------------- MODULE TakeoverPause ---------------------------
EXTENDS Naturals

CONSTANTS MaxTicks, MaxGen, MaxQueue

VARIABLES
  clock,
  generation,
  inFlightGen,
  inFlightStage,
  debouncerPending,
  pausedQueueCount,
  queuedBatchCount,
  pausedUntil,
  globalPaused,
  latestMsgRole,
  lastSentGen,
  lastSentWhileActive,
  lastCatchupRole,
  lastCatchupWhileActive

vars == <<
  clock, generation, inFlightGen, inFlightStage,
  debouncerPending, pausedQueueCount, queuedBatchCount,
  pausedUntil, globalPaused, latestMsgRole,
  lastSentGen, lastSentWhileActive, lastCatchupRole, lastCatchupWhileActive
>>

IsContactActive == (~globalPaused) /\ (clock >= pausedUntil)

TypeOK ==
  /\ clock \in 0..MaxTicks
  /\ generation \in 0..MaxGen
  /\ inFlightGen \in 0..MaxGen
  /\ inFlightStage \in {"idle", "ai", "sending"}
  /\ debouncerPending \in BOOLEAN
  /\ pausedQueueCount \in 0..MaxQueue
  /\ queuedBatchCount \in 0..MaxQueue
  /\ pausedUntil \in 0..(MaxTicks + 2)
  /\ globalPaused \in BOOLEAN
  /\ latestMsgRole \in {"none", "user", "assistant", "owner_manual"}
  /\ lastSentGen \in 0..MaxGen
  /\ lastSentWhileActive \in BOOLEAN
  /\ lastCatchupRole \in {"none", "user", "assistant", "owner_manual"}
  /\ lastCatchupWhileActive \in BOOLEAN

Init ==
  /\ clock = 0
  /\ generation = 0
  /\ inFlightGen = 0
  /\ inFlightStage = "idle"
  /\ debouncerPending = FALSE
  /\ pausedQueueCount = 0
  /\ queuedBatchCount = 0
  /\ pausedUntil = 0
  /\ globalPaused = FALSE
  /\ latestMsgRole = "none"
  /\ lastSentGen = 0
  /\ lastSentWhileActive = TRUE
  /\ lastCatchupRole = "none"
  /\ lastCatchupWhileActive = TRUE

IncomingUserMsg ==
  /\ latestMsgRole' = "user"
  /\ IF IsContactActive
     THEN /\ debouncerPending' = TRUE
          /\ pausedQueueCount' = pausedQueueCount
     ELSE /\ debouncerPending' = debouncerPending
          /\ IF (~globalPaused) /\ (clock < pausedUntil) /\ (pausedQueueCount < MaxQueue)
             THEN pausedQueueCount' = pausedQueueCount + 1
             ELSE pausedQueueCount' = pausedQueueCount
  /\ UNCHANGED <<clock, generation, inFlightGen, inFlightStage, queuedBatchCount, pausedUntil, globalPaused, lastSentGen, lastSentWhileActive, lastCatchupRole, lastCatchupWhileActive>>

DebounceFlush ==
  /\ debouncerPending = TRUE
  /\ IsContactActive
  /\ debouncerPending' = FALSE
  /\ IF inFlightStage = "idle"
     THEN /\ inFlightStage' = "ai"
          /\ inFlightGen' = generation
          /\ queuedBatchCount' = queuedBatchCount
     ELSE /\ IF queuedBatchCount < MaxQueue
             THEN queuedBatchCount' = queuedBatchCount + 1
             ELSE queuedBatchCount' = queuedBatchCount
          /\ UNCHANGED <<inFlightStage, inFlightGen>>
  /\ UNCHANGED <<clock, generation, pausedQueueCount, pausedUntil, globalPaused, latestMsgRole, lastSentGen, lastSentWhileActive, lastCatchupRole, lastCatchupWhileActive>>

FinishAIAndStartSend ==
  /\ inFlightStage = "ai"
  /\ IF (inFlightGen = generation) /\ IsContactActive
     THEN inFlightStage' = "sending"
     ELSE inFlightStage' = "idle"
  /\ UNCHANGED <<clock, generation, inFlightGen, debouncerPending, pausedQueueCount, queuedBatchCount, pausedUntil, globalPaused, latestMsgRole, lastSentGen, lastSentWhileActive, lastCatchupRole, lastCatchupWhileActive>>

SendBubble ==
  /\ inFlightStage = "sending"
  /\ IF (inFlightGen = generation) /\ IsContactActive
     THEN /\ latestMsgRole' = "assistant"
          /\ lastSentGen' = inFlightGen
          /\ lastSentWhileActive' = IsContactActive
          /\ inFlightStage' = "idle"
     ELSE /\ inFlightStage' = "idle"
          /\ UNCHANGED <<latestMsgRole, lastSentGen, lastSentWhileActive>>
  /\ UNCHANGED <<clock, generation, inFlightGen, debouncerPending, pausedQueueCount, queuedBatchCount, pausedUntil, globalPaused, lastCatchupRole, lastCatchupWhileActive>>

AbortStaleInFlight ==
  /\ inFlightStage # "idle"
  /\ inFlightGen # generation
  /\ inFlightStage' = "idle"
  /\ UNCHANGED <<clock, generation, inFlightGen, debouncerPending, pausedQueueCount, queuedBatchCount, pausedUntil, globalPaused, latestMsgRole, lastSentGen, lastSentWhileActive, lastCatchupRole, lastCatchupWhileActive>>

\* Represents both text/caption and media-only owner manual replies (fromMe outside botSentIds)
OwnerManualReply ==
  /\ generation < MaxGen
  /\ generation' = generation + 1
  /\ debouncerPending' = FALSE
  /\ pausedQueueCount' = 0
  /\ queuedBatchCount' = 0
  /\ latestMsgRole' = "owner_manual"
  /\ pausedUntil' = IF clock + 2 <= MaxTicks + 2 THEN clock + 2 ELSE MaxTicks + 2
  /\ lastSentGen' = generation + 1
  /\ lastSentWhileActive' = TRUE
  /\ UNCHANGED <<clock, inFlightGen, inFlightStage, globalPaused, lastCatchupRole, lastCatchupWhileActive>>

OwnerPauseGlobal ==
  /\ generation < MaxGen
  /\ ~globalPaused
  /\ generation' = generation + 1
  /\ globalPaused' = TRUE
  /\ debouncerPending' = FALSE
  /\ pausedQueueCount' = 0
  /\ queuedBatchCount' = 0
  /\ lastSentGen' = generation + 1
  /\ lastSentWhileActive' = TRUE
  /\ UNCHANGED <<clock, inFlightGen, inFlightStage, pausedUntil, latestMsgRole, lastCatchupRole, lastCatchupWhileActive>>

OwnerPauseContact ==
  /\ generation < MaxGen
  /\ generation' = generation + 1
  /\ debouncerPending' = FALSE
  /\ queuedBatchCount' = 0
  /\ pausedUntil' = IF clock + 2 <= MaxTicks + 2 THEN clock + 2 ELSE MaxTicks + 2
  /\ lastSentGen' = generation + 1
  /\ lastSentWhileActive' = TRUE
  /\ UNCHANGED <<clock, inFlightGen, inFlightStage, pausedQueueCount, globalPaused, latestMsgRole, lastCatchupRole, lastCatchupWhileActive>>

OwnerResume ==
  /\ (globalPaused \/ clock < pausedUntil)
  /\ globalPaused' = FALSE
  /\ pausedUntil' = clock
  /\ UNCHANGED <<clock, generation, inFlightGen, inFlightStage, debouncerPending, pausedQueueCount, queuedBatchCount, latestMsgRole, lastSentGen, lastSentWhileActive, lastCatchupRole, lastCatchupWhileActive>>

Tick ==
  /\ clock < MaxTicks
  /\ clock' = clock + 1
  /\ UNCHANGED <<generation, inFlightGen, inFlightStage, debouncerPending, pausedQueueCount, queuedBatchCount, pausedUntil, globalPaused, latestMsgRole, lastSentGen, lastSentWhileActive, lastCatchupRole, lastCatchupWhileActive>>

PauseExpiryCatchup ==
  /\ pausedQueueCount > 0
  /\ IsContactActive
  /\ ~debouncerPending
  /\ IF latestMsgRole = "user"
     THEN /\ lastCatchupRole' = latestMsgRole
          /\ lastCatchupWhileActive' = IsContactActive
          /\ pausedQueueCount' = 0
          /\ IF inFlightStage = "idle"
             THEN /\ inFlightStage' = "ai"
                  /\ inFlightGen' = generation
                  /\ queuedBatchCount' = queuedBatchCount
             ELSE /\ IF queuedBatchCount < MaxQueue
                     THEN queuedBatchCount' = queuedBatchCount + 1
                     ELSE queuedBatchCount' = queuedBatchCount
                  /\ UNCHANGED <<inFlightStage, inFlightGen>>
     ELSE /\ pausedQueueCount' = 0
          /\ UNCHANGED <<inFlightStage, inFlightGen, queuedBatchCount, lastCatchupRole, lastCatchupWhileActive>>
  /\ UNCHANGED <<clock, generation, debouncerPending, pausedUntil, globalPaused, latestMsgRole, lastSentGen, lastSentWhileActive>>

Next ==
  \/ IncomingUserMsg
  \/ DebounceFlush
  \/ FinishAIAndStartSend
  \/ SendBubble
  \/ AbortStaleInFlight
  \/ OwnerManualReply
  \/ OwnerPauseGlobal
  \/ OwnerPauseContact
  \/ OwnerResume
  \/ Tick
  \/ PauseExpiryCatchup

Spec == Init /\ [][Next]_vars

NoStaleSendAfterTakeoverOrPause ==
  lastSentWhileActive /\ (lastSentGen = generation)

CatchupOnlyWhenLatestIsUserAndActive ==
  (lastCatchupRole = "none") \/ (lastCatchupRole = "user" /\ lastCatchupWhileActive)

=============================================================================
