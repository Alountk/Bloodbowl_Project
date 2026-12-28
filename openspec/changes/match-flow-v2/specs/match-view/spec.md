# Delta: match-view

## ADDED Requirements

### Requirement: MFV-1 · Flow version per match

Each live match MUST store its flow version when it is created, taken from
`MATCH_FLOW` (`2`, otherwise `1`). Rules added by this change MUST apply only to
version 2 matches.

#### Scenario: the default changes during a match
- GIVEN a version 1 match
- WHEN `MATCH_FLOW` becomes `2`
- THEN that match stays on version 1

### Requirement: MFV-2 · Same screen for both coaches

A version 2 match MUST show the new screen regardless of the browser
preference. A version 1 match MUST behave as before. A screen MUST NOT guess the
version after a network or server failure; it offers a retry. A fixture reported
by hand, with no live match, is version 1.

### Requirement: MFV-3 · Way back

The league owner or a `live.manage` holder MUST be able to move a match to
version 1. Any other member gets 403, a non-member 404, no session 401, a
fixture without a live match 409, and any other version 400. No request can move
a match to version 2.

### Requirement: MFV-4 · Coaches roll their own fan die

On a version 2 match each coach MUST be able to record one 1D3 fan die for their
own side while the match is `ready`. `begin` MUST use it for that side's fan
factor and MUST roll for a side without one. A version 1 match MUST reject the
command with 409 and roll at `begin` as before.

#### Scenario: one coach rolled
- GIVEN a version 2 match where only the home coach recorded a 3
- WHEN the match begins
- THEN the home fan factor uses 3 and the server rolls the away one

### Requirement: MFV-5 · Line-up check

On a version 2 match each coach MUST be able to record, once, that they checked
their line-up. The rival side gets 403, a finished league or a version 1 match
409. It MUST NOT block `begin`.

### Requirement: MFV-6 · Concession on the new screen

The new screen MUST offer the same concession controls and commands as the
previous one. A conceded match without a report MUST be closed through the
previous screen's resolution wizard, because its fixture already has a result.

#### Scenario: the rival accepts
- GIVEN a live match with a pending concession
- WHEN the other coach accepts it
- THEN the resolution wizard opens

### Requirement: MFV-7 · Journeyman hire on the new screen

Once the match is reported, the new screen MUST let each coach hire or release
their own remaining journeymen with the existing command. A viewer without a
side MUST NOT see the step.

### Requirement: MFV-8 · Taking the turn

In a version 2 live match the waiting coach MUST be able to take the turn with
the `takeTurn` command, without a request or the rival's approval. It MUST have
the same effect as the active coach passing the turn. The active coach, a
caller without a side, a version 1 match and a match that is not live MUST get
409 with no mutation. So MUST a take that would not leave the caller playing: at
the end of half 1 and on the last turn of the match. Version 1 keeps the turn request.

#### Scenario: The waiting coach takes the turn

- GIVEN a version 2 live match on the home turn
- WHEN the away coach takes the turn
- THEN the away side is active and the timeline records the home pass
