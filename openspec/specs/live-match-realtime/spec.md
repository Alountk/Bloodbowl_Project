# live-match-realtime Specification

## Purpose

Interactive 2-coach live match mode for a scheduled fixture: SSE-synced turns, per-team server clocks, score, and a chronological event feed, persisted from day one and visible for live AND played matches. Finished live matches pre-fill the existing result modal; the existing POST validation stays authoritative.

## Requirements

### Requirement: LM-1 · SSE Transport

GET `.../live` MUST stream `text/event-stream` for same-origin `EventSource` (JWT cookie, no separate token); POST `.../live` MUST accept control commands over regular HTTP. WebSockets, custom servers, and new runtime dependencies MUST NOT be used.

#### Scenario: Coach subscribes

- GIVEN an authenticated fixture coach
- WHEN they open GET .../live
- THEN the connection streams `text/event-stream` updates

#### Scenario: Control POST mutates and fans out

- GIVEN an active live match with subscribers
- WHEN a coach POSTs a control command
- THEN the change persists and every subscriber's stream receives the new state

### Requirement: LM-2 · Read and Write Auth Gates

SSE read MUST mirror the fixture-GET matrix: 401 without a session (both auth modes), 404 foreign non-member, 200 owner/any member (STARTED) or any authenticated (OPEN). Control MUST accept only fixture coaches and league admin: spectator members 403, foreign non-members 404 (no existence leak). AUTH_MODE=local realtime routes MUST return 401 (documented parity, not a regression).

#### Scenario: Unauthenticated rejected

- GIVEN no session
- WHEN GET .../live is hit
- THEN it returns 401 in both auth modes

#### Scenario: Owner and member subscribe

- GIVEN a STARTED-league fixture and an owner or member session
- WHEN they open GET .../live
- THEN it returns 200 and streams state

#### Scenario: Foreign user hidden

- GIVEN an authenticated non-member
- WHEN they hit GET or POST .../live
- THEN it returns 404 with no existence leak

#### Scenario: Spectator control denied

- GIVEN a league member who is not a coach
- WHEN they POST a control command
- THEN it returns 403 and no mutation occurs

#### Scenario: Local mode 401 parity

- GIVEN AUTH_MODE=local
- WHEN a realtime route is hit
- THEN it returns 401, identical to the fixture GET

### Requirement: LM-3 · Match Lifecycle and Start Guard

A live match MUST enter the lifecycle only from a `scheduled` fixture with no result; consent on a played or result-loaded fixture MUST return 409 and create no LiveMatch. The match MUST NOT become `live` until the first turn begins. Second-half end MUST mark the LiveMatch finished without creating a MatchResult. A LiveMatch MAY also exit the lifecycle early via a manual reset (deletes the row — `live-match-recovery` LMR-2) or a lazy 8h auto-close (freezes to `finished` — `live-match-recovery` LMR-4).
(Previously: a single start command immediately set the match `live` and started the clock.)

#### Scenario: Consent on scheduled fixture

- GIVEN a scheduled fixture without a result
- WHEN a coach consents
- THEN a LiveMatch is created awaiting the second consent and subscribers receive it

#### Scenario: Replay rejected

- GIVEN a played fixture or one with a result
- WHEN consent is attempted
- THEN it returns 409 and no LiveMatch is created

#### Scenario: Live only via the first turn

- GIVEN a `ready` match with both consents
- WHEN the first turn begins
- THEN the status becomes `live`; until then no clock runs

#### Scenario: Reset exits the lifecycle

- GIVEN a fixture whose LiveMatch is `pending|ready|live`
- WHEN the owner or a developer/admin resets it
- THEN the LiveMatch row is deleted and the fixture returns to `scheduled`/`pending` (`live-match-recovery` LMR-2)

#### Scenario: Expiry exits the lifecycle

- GIVEN a `live` match with `startedAt` 8h+ in the past
- WHEN a league or fixture GET runs
- THEN the match is frozen to `finished` with its scoreboard and the fixture is played (`live-match-recovery` LMR-4)

### Requirement: LM-4 · Turn Model and Invariants

Pure transition functions MUST enforce: only the active side may act (out-of-turn and double actions rejected 409); turn end flips the active side; each half caps at 8 turns, then the half flips and the side that kicked the match opens half 2. A touchdown MUST spend the scorer's turn exactly like a passed turn (same round, half and match boundaries, rulebook pp. 80 and 83): the match ends only when no turns are left.

#### Scenario: Turn alternation enforced

- GIVEN home's turn active
- WHEN away submits a turn action
- THEN it returns 409 and no state changes

#### Scenario: Turn end flips side

- GIVEN home's turn active
- WHEN home ends the turn
- THEN activeSide becomes away and a turn event persists

#### Scenario: Touchdown spends the turn

- GIVEN the second side of round 3 is active
- WHEN it scores a touchdown
- THEN the other side is active on turn 4, and `turn` and `turnStart` events persist

#### Scenario: Touchdown with a rival turn left

- GIVEN turn 8 of half 2 with the side that opens the round active
- WHEN it scores a touchdown
- THEN the match stays live and the rival plays its turn 8

A TD scored during the rival's turn (rulebook p. 80) MUST be recordable only by the scoring coach, as `{ type: "td", side, playerRosterId, rivalTurn: true }` (409 without the marker from the non-active side, with it from the active side, or for the other team). It MUST end the turn being played at once and MUST also spend the scorer's next turn, unless the scorer had no turn left in that half: the skip never carries into the next half.

#### Scenario: Touchdown in the rival's turn

- GIVEN home plays turn 3 and away has not played its turn 3
- WHEN away records a TD with `rivalTurn: true`
- THEN away's turn 3 is skipped and home is active on turn 4

The active coach MUST be able to record the «Tiempo muerto» kick-off event (`{ type: "timeOut" }`, rulebook p. 48): if the kicking team's turn marker is on 6, 7 or 8 the round goes back one, otherwise forward one, without handing over the turn. At most once per drive (409 on a repeat or from the non-active coach).

#### Scenario: Late time out

- GIVEN the receiver is active and the kicking team's marker is on 6
- WHEN the active coach records the time out
- THEN the round goes back one and the same coach stays active

#### Scenario: Eight-turn half flip

- GIVEN turn 8 of half 1 ends
- WHEN the half completes
- THEN half becomes 2, turnNumber resets, away starts, and an endHalf event persists

### Requirement: LM-5 · Unified Match Clock and Per-Side Accumulation

The match clock MUST be unified and server-owned: a persisted `startedAt` marks the first-turn kickoff, and `homeTurnMs`/`awayTurnMs` MUST accumulate server-side only while the active side's turn runs. Values MUST derive from persisted timestamps, never client timers, and recompute correctly after a server restart or reconnect. The clock MUST be informational with no per-turn limit: the turn MUST NOT auto-end at zero (`autoEndTurnOnClockZero`/`onClockExpired` removed). No clock MUST run before the first turn. The deprecated league turn-clock option MUST NOT constrain live matches nor appear in the live DTO.
(Previously: league-configured per-turn clocks with a hard limit that auto-ended the turn at zero.)

> **Rename note** (from RENAMED requirement): `LM-5 · League-Configured Server-Owned Clocks` → `LM-5 · Unified Match Clock and Per-Side Accumulation`. Reason: per-turn league-configured clocks are replaced by a unified server-owned clock with per-side accumulation; the league option is deprecated-not-removed. Migration: references to LM-5 (AC-9/AC-10, unit tests) adopt the unified-clock semantics; the full updated block is this one.

#### Scenario: Clock starts at first-turn kickoff

- GIVEN a `ready` match with no clock running
- WHEN the first turn begins
- THEN `startedAt` is set and the unified clock starts; before that no clock runs

#### Scenario: Active side accumulates

- GIVEN home's turn active
- WHEN time passes
- THEN `homeTurnMs` increases while `awayTurnMs` is unchanged; on turn flip the accumulator swaps

#### Scenario: Informational, no auto-end

- GIVEN a turn running beyond any former limit
- WHEN the accumulated time passes zero
- THEN the turn continues and no event is emitted

#### Scenario: Restart and reconnect recompute

- GIVEN persisted `startedAt`/`homeTurnMs`/`awayTurnMs`
- WHEN the server restarts or a client reconnects
- THEN elapsed time and per-side accumulators resume from the persisted values, not zero

### Requirement: LM-6 · Event Persistence and Sequence

Every TD, completion, casualty, foul, end-of-half, and end-of-match MUST persist a `LiveEvent` row with monotonic `seq` and a JSON payload; the database MUST be the source of truth and an in-memory hub MUST fan out behind a narrow interface. Catch-up by `seq` MUST NEVER be stale. A `foul` payload MUST carry `victimRosterId`; a `casualty` payload MUST carry `victimRosterId`, `cause` (one of `blitz|foul|dodge|crowd|block`), `roll16` (the 1D16 roll the players actually rolled) and the server-DERIVED `band` (resolved from `roll16` via the rulebook table — the client NEVER sends a band); a `permanent` band MUST also carry `roll6` and the derived `permanentAttribute`. A `casualty` payload carries `causerRosterId` (the attacker's own player) when the cause requires one, and ABSENT when the crowd or the player's own dodge caused it. A `casualty` payload MAY carry the additive optional `bothDown: true` marker, and MUST do so ONLY on the non-active coach's both-down record (LM-12) — it is written only when `true`, so a plain block casualty carries no marker. Because payloads are JSON and `LiveEvent.kind` is TEXT, this MUST NOT require a migration (LM-14 precedent); legacy events with `{}`/`{band}` payloads MUST still render as fallback rows without victim/cause detail.
(Previously: the `foul` payload was `{}` and the `casualty` payload carried only `band`.)

#### Scenario: Event recorded with sequence

- GIVEN a TD or a completion occurs
- WHEN the control POST commits
- THEN a LiveEvent with the next seq, kind, scorer, and payload is persisted

#### Scenario: Catch-up returns missing events only

- GIVEN a subscriber at seq N
- WHEN they request catch-up after N
- THEN exactly the events with seq > N arrive, in seq order

#### Scenario: Foul victim and casualty cause persist

- GIVEN a foul POSTed with `victimRosterId` and a casualty recorded with `victimRosterId`, `cause`, `causerRosterId` and `roll16`
- WHEN both commit
- THEN the foul row stores the victim and the casualty row stores the victim, `cause`, the causer, the `roll16` and the server-derived `band`

#### Scenario: Legacy events keep rendering

- GIVEN persisted events whose payloads lack the new fields
- WHEN the feed renders
- THEN they render as fallback rows without victim/cause detail and no error occurs

### Requirement: LM-7 · Disconnect Policy

The unified match clock MUST auto-pause 10 seconds after the ACTIVE coach's SSE connection drops and MUST resume on reconnect; the pause MUST survive server restarts.
(Previously: the grace applied only to league-configured clocks, and leagues with the option off had no grace. The grace now pauses the unified clock via the persisted `paused` flag.)

#### Scenario: Grace pauses the unified clock

- GIVEN the active coach disconnects
- WHEN 10 seconds pass without reconnect
- THEN the unified clock pauses via the persisted `paused` flag and consumes no further time

#### Scenario: Resume on reconnect

- GIVEN a paused unified clock
- WHEN the coach reconnects
- THEN accumulation resumes from the persisted state

### Requirement: LM-8 · New-Device Recovery

A coach MUST recover mid-match on a new device: the first SSE message MUST be the full state snapshot; fresh devices catch up with `since=0`, reconnects with Last-Event-ID; control MUST restore because identity is the user cookie, not the device.

#### Scenario: Snapshot-first subscribe

- GIVEN an active live match
- WHEN a coach subscribes from a new device with since=0
- THEN the first SSE message is the full state (turn, half, clocks, score, events)

#### Scenario: Reconnect catch-up by Last-Event-ID

- GIVEN a stream that dropped at seq N
- WHEN EventSource reconnects with Last-Event-ID N
- THEN events after N are replayed and the UI converges

#### Scenario: Control restored on a new device

- GIVEN the same coach on a new device
- WHEN they POST a control action
- THEN it is accepted (identity is the user cookie)

### Requirement: LM-9 · Result Handoff

A finished LiveMatch MUST pre-fill the existing result modal (scores, per-scorer TD credits); MJP nominations, casualty detail, and other action counts MUST stay user input; the existing POST validation MUST remain authoritative — no auto-results, no parallel result path.

#### Scenario: Prefill from live state

- GIVEN a finished live match
- WHEN a coach opens the result modal
- THEN scores and per-scorer TD lists are pre-filled from live state

#### Scenario: POST validation still authoritative

- GIVEN a pre-filled modal
- WHEN the coach submits the full report
- THEN the existing route validates (mismatched TD sums return 400) and persists

### Requirement: LM-10 · Historical Persistence and Non-Functional Constraints

Live events MUST persist from day one so played matches render the historical timeline. The feature MUST stay rulebook-light (existing tokens, Spanish league copy, no icon library, no new runtime dependencies); realtime e2e MUST run in the auth suite only.

#### Scenario: Events persist from day one

- GIVEN events recorded during a live match
- WHEN the match later plays out
- THEN the persisted events are available to render the played timeline

#### Scenario: Rulebook-light audit

- GIVEN the rendered live UI
- WHEN classes, copy, and dependencies are audited
- THEN only existing tokens and Spanish copy appear, with no icon lib or new deps

#### Scenario: E2E runs in the auth suite only

- GIVEN the Playwright configuration
- WHEN live-match specs execute
- THEN they run under the auth suite and are ignored in local mode

### Requirement: LM-11 · Consent and Ready Phase

`LiveMatchStatus` MUST add `ready`. A live match MUST NOT become `live` until BOTH coaches have consented; each consent MUST persist as a separate boolean on the LiveMatch row. The match SHALL wait indefinitely for the second consent. A coach SHALL retract their consent, clearing their boolean and returning the match to `pending`. Only a fixture coach MAY consent: a spectator member or league admin MUST receive 403, a foreign user 404. `ready → live` MUST occur ONLY via the first turn (begin).

#### Scenario: Second consent reaches ready

- GIVEN a scheduled fixture with home's consent already persisted
- WHEN away consents
- THEN the LiveMatch status becomes `ready` and subscribers receive it

#### Scenario: Consent waits indefinitely

- GIVEN exactly one coach consented
- WHEN the other coach never consents
- THEN the match awaits consent indefinitely with no timeout and no clock

#### Scenario: Consent retracted back to pending

- GIVEN a consented coach
- WHEN they retract
- THEN their consent boolean clears and the match returns to `pending`

#### Scenario: Spectator or admin cannot consent for a coach

- GIVEN a member who is not a coach, or the league admin
- WHEN they POST a consent command
- THEN it returns 403 and no consent boolean changes

#### Scenario: Foreign user consent hidden

- GIVEN an authenticated non-member
- WHEN they POST a consent command
- THEN it returns 404 with no existence leak

#### Scenario: E2E begin step

- GIVEN the auth-suite live-match e2e
- WHEN it drives a live match
- THEN it consents as both coaches and begins via the first turn before asserting "Dar el turno"

### Requirement: LM-12 · Turn-Phase Event Permissions

Event commands MUST be side-gated against `activeSide`: the ACTIVE coach MUST record TDs, fouls, completions and pass-turn; the NON-ACTIVE coach MUST NOT record any of those (409, no mutation). Casualties are recorded DIRECTLY in one phase (no proposal/confirm). The ACTIVE coach MUST record casualties they inflict on an OPPONENT: victim on the opposite side, causer their OWN player, a causer-required cause (`blitz|foul|block`) and the 1D16 roll. The NON-ACTIVE coach MUST record ONLY: (a) a SELF-INFLICTED casualty on their OWN player (cause `dodge|crowd`, NO causer) and (b) a BOTH-DOWN casualty: victim an OPPONENT — the rival's fallen blocker —, cause `block`, causer their OWN player (their defender), and the additive payload marker `bothDown: true`. Every other non-active casualty shape MUST return 409 with no mutation. The `bothDown` marker MUST be accepted ONLY on that non-active shape (victim opposite the caller): an ACTIVE-coach casualty MUST NOT carry it (their defender record is a plain `block` casualty that keeps ★2) and a command violating this MUST return 409. The band MUST derive server-side from the 1D16 roll via the rulebook table (never client-chosen); a `permanent` band MUST carry the REQUIRED 1D6 roll. Actor invariants MUST hold: a foul's victim and a casualty's causer resolve opposite the victim side; dodge/crowd casualties carry no causer. Foul/casualty violations MUST return 409 with no mutation. A casualty MUST NOT flip the turn. The live DTO MUST expose the viewer's side.
(Previously: the casualty branch followed the two-phase proposal/confirm model with `pendingCasualty`; the direct one-phase Design-B model (RAU-83) is now the base this reconciles forward to.)

#### Scenario: Active coach records events

- GIVEN home's turn active and the home coach
- WHEN they record a TD, foul, completion, pass-turn, or a casualty with a rival victim, own causer, causer-required cause and roll16
- THEN each returns 200, persists, and the casualty band derives server-side without flipping the turn

#### Scenario: Non-active TD, foul, or completion rejected

- GIVEN away's turn active
- WHEN the home coach records a TD, foul, or completion
- THEN it returns 409 and no state changes

#### Scenario: Non-active self-inflicted casualty recorded directly

- GIVEN away's turn active
- WHEN the home coach records a casualty on a home player with cause `dodge` or `crowd` and roll16, no causer
- THEN it returns 200, the band derives server-side, and the casualty persists with NO confirmation and NO causer

#### Scenario: Non-active own-victim casualty with a caused cause rejected

- GIVEN away's turn active
- WHEN the home coach records a casualty on a home player with cause `blitz`, `foul`, or `block`, or carrying any causer
- THEN it returns 409 (\"Self-inflicted casualties are dodge/crowd only\") and no mutation occurs

#### Scenario: Non-active both-down casualty accepted

- GIVEN away's turn active (home coach non-active), a rival blocker victim on the AWAY side, and the home coach's own defender as causer
- WHEN they POST a casualty with `side: \"away\"`, cause `block`, `causerRosterId` a home player, `roll16` and `bothDown: true`
- THEN it returns 200, the band derives server-side, the event persists, and `activeSide` stays away

#### Scenario: Both-down shape missing the marker rejected

- GIVEN the non-active both-down shape above
- WHEN the casualty is POSTed WITHOUT `bothDown: true`
- THEN it returns 409 with no mutation

#### Scenario: Marker on the active coach's defender record rejected

- GIVEN the ACTIVE coach recording the rival defender they knocked down
- WHEN their casualty command carries `bothDown: true`
- THEN it returns 409 with no mutation; the plain `block` casualty persists and keeps ★2

#### Scenario: Marker with an invalid shape rejected

- GIVEN a non-active caller
- WHEN the casualty carries `bothDown: true` but has an own-side victim, a non-`block` cause, or no causer
- THEN it returns 409 (permission or actor invariant) with no mutation

#### Scenario: Invalid rolls rejected

- GIVEN any casualty whose 1D16 is outside 1..16, or whose permanent band lacks the 1D6
- WHEN the command reaches the route
- THEN it returns 409 with no mutation

#### Scenario: Spectator, foreign user, and viewer-side DTO

- GIVEN a spectator member, or a foreign user, or a side-less admin
- WHEN they record an event
- THEN the member gets 403 and the foreign user 404 (no leak); the admin/viewer `null` is denied and sees the viewer-side DTO with no controls

### Requirement: LM-13 · Turn Start Notification and Request Turn Nudge

The system MUST emit an explicit, persisted, labeled `turnStart` event whenever a turn begins, notifying the other coach. A `requestTurn` command from the NON-active coach MUST persist a labeled `requestTurn` event and notify the ACTIVE coach ("te piden el turno"); it MUST NOT flip the turn nor change any turn/clock state. The nudge SHOULD be rate-limited (cooldown) when cheap to implement.

#### Scenario: Turn-start notice

- GIVEN a turn begins
- WHEN the transition commits
- THEN a labeled `turnStart` event persists and the other coach's client shows "Tu turno"

#### Scenario: Nudge persists and notifies

- GIVEN away's turn active
- WHEN the home coach POSTs requestTurn
- THEN a labeled `requestTurn` event persists, the active coach's UI shows "te piden el turno", and `activeSide` stays away

#### Scenario: Nudge never flips the turn

- GIVEN repeated requestTurn commands
- WHEN any are processed
- THEN `activeSide` and the clock state are unchanged

#### Scenario: Cooldown absorbs spam (optional)

- GIVEN a rate limit implemented
- WHEN nudges exceed the cooldown window
- THEN the extras are rejected or ignored until the window elapses

### Requirement: LM-14 · Event Taxonomy: Completion and MVP

`LiveEventKind` MUST add `completion`, `mvp`, `expensive_mistake`, and `fan_factor`. Because `LiveEvent.kind` is TEXT, no DB migration is required. A `completion` event MUST be recorded only via an active-coach live command and MUST carry ★1 SPP. An `mvp` event MUST be written only by the result route; it MUST NOT be a `LiveCommand` and MUST NOT be accepted by `resolveEventPermission`. The kickoff kinds (`expensive_mistake`, `fan_factor`) MUST be written only by the begin transition (LM-21); they MUST NOT be accepted as control commands.
(Previously: the union gained only `completion` and `mvp`.)

#### Scenario: Kinds extend without migration

- GIVEN the TEXT `LiveEvent.kind`
- WHEN the union gains `completion`, `mvp`, `expensive_mistake`, and `fan_factor`
- THEN no migration runs and all four kinds persist as TEXT

#### Scenario: MVP is not a live command

- GIVEN a control POST with `type: "mvp"`
- WHEN it reaches the live route
- THEN it is rejected with no mutation and no event persists

#### Scenario: Kickoff kinds are not live commands

- GIVEN a control POST with `type: "expensive_mistake"` or `type: "fan_factor"`
- WHEN it reaches the live route
- THEN it is rejected with no mutation and no event persists

### Requirement: LM-15 · Completion Command

The live route MUST accept `{ type: "completion"; side; playerRosterId }` from the ACTIVE coach and return 200 with a persisted `completion` event (★1). A NON-active coach MUST receive 409 with no mutation.

#### Scenario: Active coach records a completion

- GIVEN home's turn active and the home coach
- WHEN they POST a completion for a home player
- THEN it returns 200 and the completion event persists with ★1

#### Scenario: Non-active completion rejected

- GIVEN away's turn active
- WHEN the home coach POSTs a completion
- THEN it returns 409 and no event persists

### Requirement: LM-16 · Server-Side Feed Filtering

The history feed DTOs (`toEventDtos` and `serializeLive`) MUST include only `start|td|completion|casualty|foul|endHalf|endMatch|mvp|expensive_mistake|fan_factor|concede`. `turn`, `turnStart`, and `requestTurn` MUST remain persisted in the DB for audit/replay and MUST stay live-only (nudge banner); they MUST NOT appear in any feed DTO.
(Previously: the display surface was the 8 kinds `start|td|completion|casualty|foul|endHalf|endMatch|mvp`.)
(Previously: 10 kinds — the concession event (RAU-38) joined the display surface.)

#### Scenario: Feed carries display kinds only

- GIVEN a persisted history containing all 14 kinds
- WHEN a snapshot or fixture DTO is produced
- THEN exactly the 11 display kinds appear and no turn rows do

#### Scenario: Turn rows stay for audit

- GIVEN the same history
- WHEN the DB rows are inspected
- THEN the `turn`, `turnStart`, and `requestTurn` rows remain unchanged

#### Scenario: Nudge banner stays live-only

- GIVEN an active match
- WHEN a `turnStart` or `requestTurn` arrives
- THEN the live nudge shows it while the history feed does not

### Requirement: LM-17 · Design-A Feed Rows

The history MUST render one row per display-worthy event showing: match minute (`at - startedAt`), global turn tag (`half === 2 ? turnNumber + 8 : turnNumber`, rendered `T{n}`), dorsal (roster index + 1), player name and position resolved from rosters, icon, label, ★ stars, and a side gradient (local navy / visitor red). A reload or reconnect MUST render the identical persisted history (snapshot-first).

#### Scenario: Row derivation

- GIVEN a `td` event at minute 199, half 2 turn 8, roster index 3
- WHEN the row renders
- THEN it shows `199'`, `T16`, dorsal `#4`, the resolved name/position, icon, label, ★★★, and the scorer's side gradient

#### Scenario: Reload renders persisted history

- GIVEN a persisted history
- WHEN a member reloads or reconnects
- THEN identical rows render from the DB with no duplication

### Requirement: LM-18 · Casualty Band and SPP Mapping

Band→label/★ MUST map: `bruise` → "Herida" ★0; `apaleado|grave|permanent|dead` → "Baja" ★2. Event ★ MUST be: TD ★3, Completion ★1, Casualty ★2, MVP ★4.

#### Scenario: Bruise renders Herida

- GIVEN a casualty event with payload band `bruise`
- WHEN label and stars derive
- THEN it renders "Herida" with no star

#### Scenario: Lasting bands render Baja

- GIVEN a casualty with band `apaleado`, `grave`, `permanent`, or `dead`
- WHEN label and stars derive
- THEN it renders "Baja" with ★★

#### Scenario: Stars per kind

- GIVEN `td`, `completion`, and `mvp` events
- WHEN stars derive
- THEN they render ★3, ★1, and ★4 respectively

### Requirement: LM-19 · Derived Team Stats

A pure derivation over the display-worthy events MUST return, per team: TD count, completions, casualties, fouls, and ★ SPP total.

#### Scenario: Stats from events

- GIVEN home display events: 1 td, 1 completion, 1 lasting casualty, 1 foul
- WHEN `deriveTeamStats` runs
- THEN home shows TD 1, completions 1, casualties 1, fouls 1, and ★6

#### Scenario: Empty history zeroed

- GIVEN no display-worthy events
- WHEN stats derive
- THEN every per-team stat is 0

### Requirement: LM-20 · Event Recording Controls

Live recording MUST be a contextual action dock (Design A, LM-46). A fixed bottom bar MUST mount ONLY when the match is `live` and `viewerSide !== null`, showing the actions the viewer may legally record RIGHT NOW per the LM-12 matrix and `activeSide`: the ACTIVE coach → Dar el turno · TD · Pase completo · Baja causada · Falta; the NON-active coach → Baja propia · Baja — ambos derribados. The bar MUST NOT carry a "Registrar acción" label nor a "Turno {team}" status label; the `Dar el turno` chip MUST be a normal-sized button showing only its label, and the turn state MUST be carried by the header's turn chip plus the active coach's "Tu turno" accent (never by the dock). Tapping an action MUST open a CENTERED MODAL over the viewport — not a sheet attached to the dock — hosting the participant pickers. NOTHING MUST be preselected, and picking the LAST required option MUST fire the corresponding LiveCommand immediately (there MUST be no Confirmar / Registrar step). Closing the modal MUST cancel the flow and reset it. TD and Pase MUST complete in at most TWO touches (action → own player) with no selects. Baja/Falta MUST guide cause → own causer/aggressor → rival victim → the 1D16 roll (the 1D6 shown only when the derived band is permanent); the client MUST mirror the derived band only (never send one). The server LM-12 matrix stays authoritative (any bypass → 409). The "+" FAB, the event-type menu, and the long name-select mini-form MUST be removed. A spectator member or a side-less admin MUST see neither the bar nor the modal. Every new control MUST expose a stable testid and accessible name; feed cards MUST keep their existing testids/aria. All new dock/modal copy MUST exist in BOTH the es and en dictionaries, kept in sync. e2e assertions on the removed FAB/menu/selects MUST be updated INTENTIONALLY with the behavior (deliberate change, not test rot).
(Previously: a hidden FAB "+" opened a role-aware menu and a mini-form of long selects; a later player-first strip + action bubble (Design B) was itself superseded by this contextual dock. The one-phase direct casualty model is the shipped base.)

#### Scenario: TD in two touches

- GIVEN a live match and the ACTIVE coach
- WHEN they tap the dock's "TD" chip and then their own player in the modal
- THEN the td command fires with the tapped player and the event appears in the feed; no select was shown

#### Scenario: Pase in two touches

- GIVEN the same dock
- WHEN they tap "Pase completo" and then their own player in the modal
- THEN the completion command fires with the tapped player (★1)

#### Scenario: Active guided Baja fires on the roll

- GIVEN the ACTIVE coach opens the dock's "Baja causada"
- WHEN they pick the cause, their own causer, the rival victim, and then the 1D16 roll (the 1D6 too when the band is permanent)
- THEN the casualty command carries their own player as `causerRosterId`, the rival as victim, `roll16` (no band) and persists — with no Registrar step

#### Scenario: Non-active dock offers only casualty actions

- GIVEN the NON-ACTIVE coach during the rival's turn
- WHEN they open the dock
- THEN it offers only Baja propia (`dodge|crowd` on an own player) and Baja — ambos derribados (own defender as causer, rival fallen blocker as victim, cause `block` fixed, `bothDown: true` sent)

#### Scenario: Injured and suspended players excluded

- GIVEN an own player who is downed-injured or missNextMatch
- WHEN the strip renders
- THEN no chip appears for that player

#### Scenario: Strip hidden without a side or outside live

- GIVEN a spectator member, a side-less admin, or a non-live status
- WHEN the match UI renders
- THEN neither the strip nor any event control appears

#### Scenario: Server matrix stays authoritative

- GIVEN a client bypassing the strip (e.g., a NON-active coach POSTing a TD)
- WHEN the command reaches the live route
- THEN it returns 409 with no mutation

#### Scenario: A11y and i18n continuity

- GIVEN the new strip/bubble and the old feed
- WHEN labels, roles, and testids are audited
- THEN chips/bubble carry stable testids and accessible names, feed cards keep `live-event-row` and their aria, and every new string exists in the es and en dictionaries (e2e/live-match.spec.ts updated deliberately with the behavior)

### Requirement: LM-21 · Kickoff Event Generation

The begin transition MUST generate, BEFORE `start`/`turnStart` and at minute 0' (`at = now`), one `expensive_mistake` per team (side home/away) followed by one centered `fan_factor` (side null), in the seq order: `expensive_mistake(home)`, `expensive_mistake(away)`, `fan_factor`, `start`, `turnStart`. Every kickoff die MUST be rolled server-side (`lib/random.ts`); the begin command MUST NOT accept or trust client-supplied rolls. A retried begin MUST NOT re-roll or re-persist kickoff events: the optimistic `seq` guard MUST return 409, and the treasury MUST NOT be deducted twice. A team that has no earlier played match (no other fixture of that team with a persisted result) MUST NOT roll an `expensive_mistake` at its begin: the online league rolls it at the team's next kickoff after a played match, never before its first match (the fan factor still runs for both teams).

#### Scenario: Kickoff rows precede start

- GIVEN a `ready` match
- WHEN begin commits
- THEN the persisted events order by seq is expensive_mistake(home), expensive_mistake(away), fan_factor, start, turnStart, all sharing the same `at` (lib/liveMatch.test.ts)

#### Scenario: Server owns the dice

- GIVEN a begin POST that carries fabricated roll values
- WHEN it commits
- THEN the payload rolls derive from the server's `rollD6` and the supplied values are ignored

#### Scenario: Begin retry is idempotent

- GIVEN a live match already begun
- WHEN a second begin POST arrives
- THEN it returns 409, no new kickoff events persist, and the treasury is unchanged (e2e live-match.spec.ts)

### Requirement: LM-22 · Fan Factor Roll

The fan-factor event MUST roll one D6 per team and map 1-2→1, 3-4→2, 5-6→3. The payload MUST be `{home:{base,dice,total}, away:{base,dice,total}}`: `base` is the team's fan-factor stat, which in this codebase is the persisted `coaching.dedicatedFans` characteristic (no separate FF column; `preMatchFanFactor` precedent in `lib/rules/fanFactor.ts`), `dice` the mapped D3, and `total = base + dice`. The event MUST carry `side: null`.

#### Scenario: Totals from FF base plus mapped dice

- GIVEN home dedicated fans 2, away dedicated fans 1, and server rolls 3 and 6
- WHEN the event is generated
- THEN the payload reads home {base:2,dice:2,total:4} and away {base:1,dice:3,total:4} (lib/liveMatch.test.ts)

#### Scenario: D6-to-D3 bounds

- GIVEN rolls 1..6
- WHEN each maps
- THEN 1-2→1, 3-4→2, 5-6→3, never 0 or above 3

### Requirement: LM-23 · Expensive Mistake Resolution

For each team the begin transition MUST roll 1D6 and resolve against the treasury-bracket matrix: 100k–195k | 200k–295k | 300k–395k | 400k–495k | 500k–595k | 600k+; a treasury below 100k MUST NOT generate an expensive_mistake event (no roll, no row, no treasury update, RAU-33). The roll→outcome matrix MUST be exactly (rows 1D6 roll, columns treasury bracket): roll 1 → menor | menor | grave | grave | catástrofe | catástrofe; roll 2 → evitada | menor | menor | grave | grave | catástrofe; roll 3 → evitada | evitada | menor | menor | grave | grave; roll 4 → evitada | evitada | evitada | menor | menor | grave; roll 5 → evitada | evitada | evitada | evitada | menor | menor; roll 6 → evitada | evitada | evitada | evitada | evitada | menor. Outcomes: Crisis evitada (−0 gp), Incidente menor (−1D3×10k), Incidente grave (−half the treasury rounded DOWN to the nearest 5k), Catástrofe (treasury reduced to the kept 2D6×10k). The treasury mutation MUST commit in the SAME transaction as the event rows; a failure MUST roll back both. The payload MUST carry `{side, roll, bracket, outcome, amountLost, treasuryBefore, treasuryAfter}` with `bracket` one of `100k-195k|200k-295k|300k-395k|400k-495k|500k-595k|600k+` and `outcome` one of `crisis-evaded|minor-incident|serious-incident|catastrophe`.

#### Scenario: Minor incident deducts 1D3×10k

- GIVEN treasury 234.000 and a minor-incident roll with D3 2
- WHEN the transition runs
- THEN amountLost is 20.000, the payload reads treasuryBefore 234.000 → treasuryAfter 214.000, and the team row commits in the same transaction (lib/liveMatch.test.ts)

#### Scenario: Serious incident rounds down to 5k

- GIVEN treasury 334.000 (300k–395k bracket, roll 1 → serious) 
- WHEN resolved
- THEN amountLost is 165.000 (half rounded DOWN to the nearest 5k) and treasuryAfter is 169.000

#### Scenario: Catastrophe keeps 2D6×10k

- GIVEN treasury 500.000 (500k–595k bracket, roll 1 → catastrophe) and keep rolls 4 + 6
- WHEN resolved
- THEN amountLost is 400.000 and treasuryAfter is 100.000

#### Scenario: Sub-100k treasury skips the expensive-mistake roll

- GIVEN treasury 80.000 and a minor-incident roll
- WHEN the transition runs
- THEN no expensive_mistake event is emitted, no row persists, no treasury update commits, and the team's treasury stays 80.000 (RAU-33)

#### Scenario: Atomicity with event persistence

- GIVEN a begin whose treasury update fails mid-transaction
- WHEN the store commits
- THEN no kickoff event rows persist and the treasury is unchanged

### Requirement: LM-24 · Kickoff Feed Rendering Data

`isDisplayEvent` and `TEAM_EVENT_KINDS` MUST include `expensive_mistake` (team card). Labels MUST map `expensive_mistake` → "Error costoso" and `fan_factor` → "Factor de aficionados"; glyphs MUST be the money-bag for `expensive_mistake` and dice for `fan_factor` (inline glyphs, rulebook-light MV-7). Outcome labels MUST map `crisis-evaded|minor-incident|serious-incident|catastrophe` → "Crisis evitada" | "Incidente menor" | "Incidente grave" | "Catástrofe". The expensive-mistake card MUST render the treasury before → after ("234.000 → 214.000 M.O.", es-ES dot-thousands plus "M.O."). The fan-factor centered row MUST render per team the compact form with a people glyph before the base and a dice glyph before the roll, e.g. `Local: 👥2 + 🎲2 = 4 · Visitante: 👥1 + 🎲3 = 4`. Events missing treasury fields MUST render the fallback row without the line and never throw.

#### Scenario: Labels and glyphs

- GIVEN one `expensive_mistake` and one `fan_factor` event
- WHEN the label and glyph maps run
- THEN they render "Error costoso"/💰 and "Factor de aficionados"/🎲 (liveEventCards.test.tsx)

#### Scenario: Treasury before to after

- GIVEN payload {treasuryBefore:234000, treasuryAfter:214000}
- WHEN the expensive-mistake row renders
- THEN it shows "234.000 → 214.000 M.O."

#### Scenario: Missing payload falls back

- GIVEN an `expensive_mistake` event without treasury fields
- WHEN the row renders
- THEN it shows the label with no treasury line and no error

### Requirement: LM-25 · Concession

A coach MAY propose to concede while the match is LIVE; the proposal persists on the LiveMatch row (`concedeProposedBy` = the proposing side, additive column). The rival MAY accept or decline: an ACCEPT finishes the match immediately — the ACCEPTOR's team is recorded as the fixture winner with walkover-style 2-0 scores (forfeit precedent), the fixture closes as played (a later result load MUST 409), and a `concede` feed event (`side` = the SURRENDERING side, payload `{ winnerSide }`) persists ATOMICALLY with the victory in the SAME transaction. Winnings follow the rulebook (p. 101): the CONCEDING team earns nothing and the winner earns the full attendance (both fan factors) plus 10,000 per touchdown; the walkover score is 2-0, or X-0 when the winner had already scored X > 2. The closing commands of a conceded match MUST keep working when the concession finished the league, until the fixture is reported. The other concession penalties of p. 101 (MVPs, SPP, dedicated fans, players leaving) are not implemented yet. A DECLINE clears the proposal and the match continues untouched. Only fixture coaches MAY propose/respond (the control gate 403s a spectator member per LM-2; the side-less league admin is rejected with 409); the PROPOSER MUST NOT respond to their own proposal; a retried propose from the SAME side is an idempotent no-op. The concede event MUST render as a centered 100% card labeled "Concesión" with the "{surrendering team} se rinde · Victoria de {acceptor team}" sub-line (match-view MVT-1).

#### Scenario: Propose only while live

- GIVEN a live match with no pending proposal
- WHEN a coach proposes to concede
- THEN `concedeProposedBy` persists as that side, no event persists, and the match keeps running

#### Scenario: Double-propose by the other side rejected

- GIVEN a pending concession proposal
- WHEN the OTHER coach proposes to concede
- THEN it returns 409 and the proposal stays unchanged

#### Scenario: Proposal retry is idempotent

- GIVEN a pending concession proposal
- WHEN the SAME side retries the propose
- THEN it is a no-op returning the current view with no duplicate state

#### Scenario: Accept finishes with victory to the acceptor

- GIVEN a pending concession proposal
- WHEN the NON-proposer accepts
- THEN the match becomes finished, the fixture records the ACCEPTOR's team as winner (walkover scores, played), the `concede` event (side = the surrendering side) and the victory commit in the SAME transaction, and a later result load returns 409

#### Scenario: Decline clears and the match continues

- GIVEN a pending concession proposal
- WHEN the NON-proposer declines
- THEN `concedeProposedBy` clears, the match stays live, and no event persists

#### Scenario: Non-live or no-proposal commands rejected

- GIVEN a finished match or one with no pending proposal
- WHEN a concede propose or respond command arrives
- THEN it returns 409 with no mutation

#### Scenario: Spectator and admin denied

- GIVEN a spectator member or the league admin (no side)
- WHEN they propose or respond to a concession
- THEN the spectator member is 403'd by the control gate (LM-2) and the side-less admin gets 409, with no state changes

#### Scenario: Proposer cannot respond to their own proposal

- GIVEN a pending concession proposal
- WHEN the PROPOSER tries to accept or decline it
- THEN it returns 409 and the proposal stays unchanged

### Requirement: LM-26 · Casualty Acknowledgement Semantics

The event author side MUST be payload-aware: for a casualty WITH a causer, the author is the CAUSER's side (opposite the event's victim side); for a causer-less casualty (self-inflicted `dodge|crowd`) there MUST be NO author side. The USER's ✓/✗ cotejo controls are DISABLED: the feed MUST NOT render any manual ack control (no `Correcto` / `Revisar` button) to ANY viewer — neither the recorder nor the rival. Each ackable event MUST still render its status badge (pending → auto-verified after `ACK_TIMEOUT_MS` (60 s)); causer-less entries auto-verify the same way. Acks are informational and MUST NOT mutate the event; the server-side ack contract stays as defense in depth — an ack POST from any side other than the author's rival (or with no author) MUST return 409 with no mutation.

#### Scenario: No manual ack control for any viewer

- GIVEN a casualty event whose causer side is home (recorder = home coach)
- WHEN the card renders for the away coach (the fallen player's coach) AND for the home recorder
- THEN NEITHER sees a ✓/✗ control — the cotejo is disabled and only the status badge renders

#### Scenario: Both-down pair renders no manual ack

- GIVEN the two symmetric both-down records (defender card by the active; blocker card by the non-active)
- WHEN both cards render
- THEN neither card offers a ✓/✗ control; each keeps only its status badge

#### Scenario: Any unacked event auto-verifies

- GIVEN an ackable event left unacked for more than 60 s
- WHEN the card renders
- THEN no ✓/✗ controls ever appear and the card marks "✓ Verificado (auto)"

#### Scenario: Wrong-side ack rejected

- GIVEN a casualty with author side home
- WHEN the home side (or a side-less viewer) POSTs an ack
- THEN it returns 409 and the ack state does not change

### Requirement: MVT-5 · Casualty Cause and Actor Rendering Data

Cause→label MUST map: `blitz` → "Blitz", `foul` → "Falta", `dodge` → "Esquivando — se cayó", `crowd` → "El público", `block` → "Bloqueo" (`penetration` folded into `blitz`, RAU-41). A casualty card MUST render three actors: the victim (main row), the cause label, and the causer line — "por {name} (#{dorsal}) · {cause}" when `causerRosterId` resolves to a roster player, "El público" when the causer is absent with cause `crowd`, and the bare cause label when absent otherwise. A foul card MUST render the victim line "a {name} (#{dorsal})" resolved from `victimRosterId`. Unknown causes MUST pass through unchanged and never throw.

#### Scenario: Cause labels

- GIVEN the five valid causes
- WHEN the label derives
- THEN `blitz|foul|dodge|crowd|block` render "Blitz", "Falta", "Esquivando — se cayó", "El público", "Bloqueo"

#### Scenario: Causer line

- GIVEN a casualty whose `causerRosterId` resolves to dorsal 4 "Arnau" and `cause: "blitz"`
- WHEN the card renders
- THEN it shows "por Arnau (#4) · Blitz"

#### Scenario: Crowd and self-inflicted lines

- GIVEN a casualty with cause `crowd` or `dodge` and no `causerRosterId`
- WHEN the card renders
- THEN it shows "El público" (crowd) or "Esquivando — se cayó" (dodge) with no "por …" line

#### Scenario: Foul victim line

- GIVEN a foul whose `victimRosterId` resolves to dorsal 8 "Trash"
- WHEN the card renders
- THEN it shows "a Trash (#8)" under the aggressor row

### Requirement: LM-27 · 1D16 Severity Band Presentation

The casualty 1D16 roll-stepper MUST present each option chip with the severity color of its band, derived client-side from the SAME band mapping: rolls 1–8 grey (Herida), 9–10 yellow (Apaleado), 11–12 amber (Grave), 13–14 orange (Permanente), 15–16 intense red (Muerte). The chip's VISIBLE text MUST be the raw roll number ONLY — no "{n} → {band}" label and no 1D6 hint; the band MUST still be exposed through the chip's accessible name (`aria-label`) and its `data-band`, and the 1D6 group MUST still render only when the derived band is `permanent`. This is presentation-only: the chip set, count (16), order, aria-pressed/selected semantics and the roll value submitted on click MUST NOT change; no severity field MAY be added to any command (band stays server-derived, LM-12). Text/fill contrast MUST meet WCAG AA on white — yellow/amber/orange fills MUST use dark text. New a11y copy MUST reuse existing band keys and MUST land in BOTH es/en dictionaries in the same change.

#### Scenario: Chips color by band

- GIVEN the live casualty 1D16 stepper rendering its 16 chips
- WHEN the chips draw
- THEN chips 1–8 carry the grey treatment, 9–10 yellow, 11–12 amber, 13–14 orange, 15–16 intense red
- AND every chip shows ONLY its raw number while its accessible name still includes the band

#### Scenario: Accessible severity and contrast

- GIVEN the colored stepper
- WHEN an assistive technology or a contrast audit inspects a chip
- THEN its accessible name includes the band and its text/fill contrast passes WCAG AA, including the yellow/amber chips

#### Scenario: Selection semantics unchanged

- GIVEN the stepper after coloring
- WHEN a coach selects a value and confirms the casualty
- THEN the submitted roll value and select state behave exactly as before, with no severity field added to the command payload

### Requirement: LM-28 · Pass-Turn with Reason

The `endTurn` command (pass-turn, LM-12 active-coach action) MUST accept an optional `reason`: `voluntary | turnover | injury`. An absent reason SHALL behave as `voluntary` — legacy `{type:"endTurn", side}` payloads stay valid. The dock's pass-turn modal MUST render the three reason chips with NOTHING preselected and MUST fire the `endTurn` as soon as a reason is picked (no separate confirm step). When a manual pass commits, the reason MUST persist with the turn transition and MUST be stamped on the emitted `turnStart` payload (including when the pass ends the half) so the next turn's live row can render it. A reason outside the three values MUST return 409 with no mutation; the LM-4 side gate and live-only control gate still apply (NON-active coach or finished match → 409, no mutation). A turn that starts WITHOUT a manual pass — the kickoff first turn or a TD auto-flip — MUST carry no reason and MUST clear any previously stored reason. New copy MUST use `match.turnReason.{voluntary,turnover,injury}` (visible ES labels "Voluntario" | "Tirada fallida" | "Baja") and MUST be added to BOTH es/en dictionaries in the same change.

#### Scenario: Manual pass with each reason

- GIVEN a live match with home's turn active
- WHEN the home coach ends the turn with reason `turnover` (or `voluntary` / `injury`)
- THEN the endTurn commits, activeSide flips to away, and the persisted `turnStart` for away carries that reason

#### Scenario: Default voluntary

- GIVEN an endTurn POST with no reason, or with `voluntary`
- WHEN it commits
- THEN behavior equals today's pass — exactly one flip and one turn event (the API default stays `voluntary`; the dock UI requires picking a reason chip)

#### Scenario: Invalid or gated reason rejected

- GIVEN an endTurn carrying an unknown reason, sent by the NON-active coach, or on a finished match
- WHEN it reaches the route
- THEN it returns 409 and neither the side, the reason, nor any event changes

#### Scenario: Auto start clears the reason

- GIVEN a stored reason from a prior manual pass
- WHEN a TD auto-flip starts the next turn, or the first kickoff turn begins
- THEN the new turn carries no reason and the stored value is cleared (null)

### Requirement: LM-29 · Turn Reason Persistence and Reload Exposure

`LiveMatch` MUST persist an ADDITIVE nullable column `lastTurnReason` (`voluntary|turnover|injury`, NULL otherwise) via an additive migration — no backfill, no rewrite of legacy rows. The live-state DTO returned by the fixture GET and by the SSE snapshot MUST expose `lastTurnReason`; feed event lists MUST stay unchanged — `turn|turnStart|requestTurn` remain out of every feed DTO, and the reason is state, never a feed row (LM-16 intact). The current turn's reason MUST remain visible after a full reload, sourced from the persisted field. The live turn-start row (LM-13, live-only) MUST render a reason tag when the turn began with one; it MUST NOT gain ✓/✗ or auto-verify controls — `turnStart` stays outside ACKABLE_KINDS and LM-26 semantics are unchanged. Matches without a stored reason (legacy or auto-started) MUST render no reason tag and no error.

#### Scenario: Reason survives reload

- GIVEN a manual pass committed with reason `injury`
- WHEN a coach reloads the match page
- THEN the DTO exposes `lastTurnReason: "injury"`, the current-turn reason remains visible in the live UI, and no turnStart/feed row appears

#### Scenario: Null for legacy and auto starts

- GIVEN a pre-column match, the kickoff first turn, or a TD-started turn
- WHEN the live-state DTO is read
- THEN `lastTurnReason` is null, no reason tag renders, and no error occurs

#### Scenario: Turn row stays non-ackable

- GIVEN a live turn-start row carrying a reason tag
- WHEN it renders
- THEN no ✓/✗ controls and no auto-verify badge appear (ACKABLE_KINDS unchanged)

### Requirement: LM-30 · Inducement Purchase Command

The live route MUST accept `{ type: "purchaseInducements"; side: "home" | "away"; items: { id: string; count: number }[] }` from a fixture coach while the match is `ready` (LM-11), and MUST return 409 when the match is any other status. The purchase follows the rulebook order (printed p. 94): the HIGHER-value side buys first and its budget is its own treasury; the LOWER-value side then buys with the value difference + the treasury the higher side CONFIRMED spending + up to 50.000 M.O. of its own treasury, and MUST be rejected with 409 until the higher side confirmed. With equal values nobody MAY spend treasury (409). A spectator member or a side-less admin MUST be rejected per the control gate (LM-2: spectator 403, foreign 404). The command MUST apply replace-cart semantics (IND-3), be seq-guarded (bump-or-409, LM-6), and validate that ids exist, that no count exceeds its `maxPerMatch`, that rule-gated ids are race-eligible, and that Σ effective cost ≤ the side's budget (IND-1/IND-2/IND-3/IND-5). A side whose inducements are confirmed MUST NOT change its cart (409). The cart MUST persist to the additive `LiveMatch.inducements Json?` column (row-scoped like `winnings`/`journeymen`), shaped `{ home: [{id,count}], away: [{id,count}], done?: { home: boolean, away: boolean } }`. The live-state DTO and the SSE snapshot (LM-8) MUST expose the per-side cart and the `done` flags.

The route MUST also accept `{ type: "confirmInducements"; side }` from the coach of that side while `ready`: it sets the side's `done` flag (locking its cart), is seq-guarded, MUST return 409 when the lower-value side confirms before the higher-value one or when the side already confirmed, and MUST NOT require a cart. The fixture GET MUST serve `live.inducementPlan` per viewer — who spends first, whether the lower side must wait, and the viewer's OWN funds only; a team's treasury MUST NOT be exposed.

`begin` MUST return 409 ("Inducements are not finished yet") while the values differ and either side has not confirmed; with equal values it MUST proceed without any confirmation.

Confirming a cart MUST pay it from the treasury in the SAME transaction as the `done` flag (a failure rolls both back). The higher-value side pays its whole cart; the lower-value side pays only the part above Δ value + the rival's confirmed spend, at most 50.000, and nothing when the free cash covers it. The amount paid MUST be persisted in `inducements.paid` per side (written only when positive), the decrement MUST be guarded so it never takes the treasury below zero (409 "not enough treasury for these inducements"), and the fixture GET MUST add `paid` back when computing the served funds. The pot each side could spend at confirmation (the higher side's treasury; the lower side's Δ value + rival spend + treasury top-up) MUST be persisted in `inducements.budget` (written only when positive), and the close-time snapshot `scores.home|away.inducements.budget` MUST read it, falling back to the |ΔTV| entitlement for rows without it.

#### Scenario: Higher-value coach buys first

- GIVEN a `ready` match and the higher-value coach
- WHEN they POST purchaseInducements within their treasury
- THEN it returns 200, the cart persists, and every subscriber's stream receives the new state

#### Scenario: Lower-value coach waits for the higher side

- GIVEN a `ready` match where the higher-value side has not confirmed
- WHEN the lower-value coach POSTs purchaseInducements or confirmInducements
- THEN it returns 409 and nothing changes

#### Scenario: Lower-value budget includes the rival's confirmed spend

- GIVEN the higher-value side confirmed a cart that cost 100.000
- WHEN the lower-value coach purchases
- THEN the budget is the value difference + 100.000 + min(50.000, own treasury)

#### Scenario: Non-ready status rejected

- GIVEN a match whose status is not `ready`
- WHEN purchaseInducements arrives
- THEN it returns 409 and no cart changes

#### Scenario: Replace-cart, lock and seq guard

- GIVEN a coach with an existing unconfirmed cart
- WHEN they POST a new `{id,count}[]` list (or a concurrent command races the seq)
- THEN the persisted cart is REPLACED, and a stale-seq command returns 409 with no mutation
- AND once their side confirmed, any further purchase returns 409

#### Scenario: Begin waits for the inducement step

- GIVEN a `ready` match with different team values where a side has not confirmed
- WHEN begin runs
- THEN it returns 409; with equal values, or once both confirmed, it proceeds

### Requirement: LM-31 · Recovery SSE Frames

A manual reset MUST publish `{ seq, live: null }`; a lazy auto-close MUST publish a finished state frame. Both frames MUST carry a `seq` greater than the subscriber's `snapshotSeq` so the route does not drop them. (`live-match-recovery` LMR-7 cross-references the client affordance.)

#### Scenario: Reset publishes live null

- GIVEN connected subscribers and a committed reset
- WHEN the reset publishes
- THEN subscribers receive `live: null` and render no live view

#### Scenario: Auto-close publishes finished

- GIVEN connected subscribers and a committed auto-close
- WHEN the sweep publishes
- THEN subscribers receive a finished frame with `seq > snapshotSeq`

### Requirement: LM-32 · Guest Watch SSE Read Path

The guest SSE route `GET /api/watch/[token]/live` MUST be token-gated and MUST NOT alter LM-2's member matrix: `resolveLiveAccess`, the member fixture GET, and the member live routes stay byte-for-byte unchanged (401 anonymous, 404 foreign, member gates intact). The guest subscription MUST use `coachId: null`, set no grace handler, and reduce every hub frame (see `match-share-link` MSL-5) so no private live field reaches the wire.

#### Scenario: Member gates unchanged

- GIVEN the guest SSE route is added
- WHEN the existing member SSE/GET routes run
- THEN their LM-2 decisions (401 anonymous / 404 foreign / member allow) are identical

#### Scenario: Reduced guest frames only

- GIVEN a guest token subscription and a hub publish
- WHEN the guest stream enqueues the frame
- THEN only the reduced frame (MSL-5) is delivered, never the full view state

### Requirement: Mid-match Weather Change

The active coach records a weather change with `{ type: "weather", roll }`, the 2D6 sum (integer 2-12; 400 otherwise). The server MUST derive the weather through `weatherFromRoll` and append `{ value, roll }`; a weather named by the client is ignored.

#### Scenario: Weather follows the dice

- GIVEN a live match and the active coach
- WHEN they record `roll: 11`
- THEN the event payload is `{ value: "rain", roll: 11 }`

### Requirement: LM-35 · Pre-match Dice (Weather and Kick Toss)

While the match is `ready`, each coach MUST record THEIR OWN dice through the live route (book manual mode; a later rules option may let the server roll for both): `{ type: "preMatchDie"; side; kind: "weather" | "kick"; die }` (an integer 1-6) and, for the kick-toss winner, `{ type: "chooseKicker"; side; kicking }`. The route MUST enforce that the caller owns `side` (409 "Not your team"; a side-less caller 409) and the shape (400); the store MUST enforce ready-only (409), the 1-6 range ("Invalid pre-match die"), that a recorded die never changes ("Pre-match die already recorded"), and that only the higher kick die chooses ("Only the toss winner chooses", "The kick toss is not decided yet", "The kick toss is already decided"). A tie on the two kick dice MUST clear BOTH kick dice (weather dice stay) so the toss is rolled again, and the response MUST report `tie: true`. The dice and the choice MUST persist in the additive `LiveMatch.preMatch` JSON (`{ weatherDice, kickDice, kicking, kickTies? }`) under the `seq` guard, be published to the hub, and be exposed as `preMatch` on the fixture GET, the command views and the SSE snapshot (null when nothing was recorded). The 2D6 sum of both weather dice sets the weather through `weatherFromRoll`.

**The dice gate the kickoff.** `begin` MUST return 409 "Pre-match dice are not finished yet" until both weather dice are recorded and the kicker is chosen (checked after the inducement gate). A `preMatchDie` of kind `"kick"` MUST return 409 "Inducements are not finished yet" while the inducement step is open, so knowing who receives never informs a purchase; the weather die has no such gate. On `begin` the rolled weather MUST be appended as a `weather` event `{ value, roll }` at minute 0′, and the side that does NOT kick MUST play turn 1 of half 1; the other side opens half 2, and the round and half boundaries follow that order. A live row with no recorded toss keeps home first.

**UI (ready phase).** The match view MUST show the weather rolls above the inducement step and the kick-off toss below it (only once the inducement step is over). Each coach gets a roll control for their own die only; the toss winner gets "Patear" / "Recibir"; a tie is announced; "Empezar partido" stays disabled with a reason until the sequence is complete.

#### Scenario: The receiver plays first

- GIVEN a `ready` match with both weather dice recorded and `kicking: "home"`
- WHEN a coach begins the match
- THEN away is the active side on half 1 turn 1, and home opens half 2

#### Scenario: Begin without the dice

- GIVEN a `ready` match with the kicker not chosen
- WHEN a coach sends `begin`
- THEN it returns 409 "Pre-match dice are not finished yet"

#### Scenario: Each coach rolls their own die

- GIVEN a `ready` match
- WHEN the home coach records weather die 4 and the away coach records weather die 3
- THEN `preMatch.weatherDice` is `{ home: 4, away: 3 }` and the weather is the 7 → perfect conditions

#### Scenario: Tie on the kick toss

- GIVEN both coaches record kick die 4
- WHEN the second die is recorded
- THEN both kick dice are cleared, `kickTies` becomes 1 and the response carries `tie: true`

#### Scenario: Only the winner chooses

- GIVEN kick dice home 2, away 5
- WHEN the home coach sends `chooseKicker`
- THEN it returns 409 "Only the toss winner chooses"; the away coach's choice persists `kicking`

## Acceptance Criteria

| # | Requirement(s) |
|---|----------------|
| AC-1 | LM-2 |
| AC-2 | LM-2, LM-4 |
| AC-3 | LM-4 |
| AC-4 | LM-6 |
| AC-5 | match-view MV-5 |
| AC-6 | LM-9 |
| AC-7 | LM-10 |
| AC-8 | LM-8 |
| AC-9 | LM-5, LM-7 |
| AC-10 | LM-5, leagues delta |

Affected: slice 1 (migration) · slice 2 (SSE subscribe) · slice 3 (control + transitions) · slice 5 (timeline + prefill) · slice 6 (e2e).
