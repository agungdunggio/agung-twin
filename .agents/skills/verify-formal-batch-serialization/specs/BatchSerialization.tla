------------------------ MODULE BatchSerialization ------------------------
EXTENDS Naturals, FiniteSets

CONSTANTS MaxBatch, MaxMsgId

VARIABLES
  nextId,
  buffer,
  queued,
  activeBatch,
  activeCount,
  revokedBeforeActive,
  repliedIds

vars == <<nextId, buffer, queued, activeBatch, activeCount, revokedBeforeActive, repliedIds>>

MsgIds == 1..MaxMsgId

TypeOK ==
  /\ nextId \in 1..(MaxMsgId + 1)
  /\ buffer \subseteq MsgIds
  /\ queued \subseteq MsgIds
  /\ activeBatch \subseteq MsgIds
  /\ activeCount \in {0, 1}
  /\ revokedBeforeActive \subseteq MsgIds
  /\ repliedIds \subseteq MsgIds

EnqueueMsg ==
  /\ nextId <= MaxMsgId
  /\ Cardinality(buffer) < MaxBatch
  /\ buffer' = buffer \cup {nextId}
  /\ nextId' = nextId + 1
  /\ UNCHANGED <<queued, activeBatch, activeCount, revokedBeforeActive, repliedIds>>

RevokeMsg ==
  \E id \in (buffer \cup queued):
    /\ buffer' = buffer \ {id}
    /\ queued' = queued \ {id}
    /\ revokedBeforeActive' = revokedBeforeActive \cup {id}
    /\ UNCHANGED <<nextId, activeBatch, activeCount, repliedIds>>

FlushToActive ==
  /\ buffer # {}
  /\ activeCount = 0
  /\ activeBatch' = buffer
  /\ activeCount' = 1
  /\ buffer' = {}
  /\ UNCHANGED <<nextId, queued, revokedBeforeActive, repliedIds>>

FlushToQueued ==
  /\ buffer # {}
  /\ activeCount = 1
  /\ Cardinality(queued \cup buffer) <= MaxBatch
  /\ queued' = queued \cup buffer
  /\ buffer' = {}
  /\ UNCHANGED <<nextId, activeBatch, activeCount, revokedBeforeActive, repliedIds>>

FinishActive ==
  /\ activeCount = 1
  /\ repliedIds' = repliedIds \cup activeBatch
  /\ IF queued # {}
     THEN /\ activeBatch' = queued
          /\ queued' = {}
          /\ activeCount' = 1
     ELSE /\ activeBatch' = {}
          /\ queued' = {}
          /\ activeCount' = 0
  /\ UNCHANGED <<nextId, buffer, revokedBeforeActive>>

Next ==
  \/ EnqueueMsg
  \/ RevokeMsg
  \/ FlushToActive
  \/ FlushToQueued
  \/ FinishActive

Spec == Init /\ [][Next]_vars

Init ==
  /\ nextId = 1
  /\ buffer = {}
  /\ queued = {}
  /\ activeBatch = {}
  /\ activeCount = 0
  /\ revokedBeforeActive = {}
  /\ repliedIds = {}

AtMostOneActiveBatch ==
  activeCount <= 1

BatchBoundsRespected ==
  /\ Cardinality(buffer) <= MaxBatch
  /\ Cardinality(queued) <= MaxBatch
  /\ Cardinality(activeBatch) <= MaxBatch

RevokedMessageNeverReplied ==
  (revokedBeforeActive \cap repliedIds) = {}

=============================================================================
