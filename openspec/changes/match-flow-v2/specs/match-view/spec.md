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
