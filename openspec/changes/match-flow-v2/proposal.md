# Proposal: match-flow-v2

## Intent

Bring the guided match flow from `/demo/partido` to the real match, following
the Blood Bowl 2025 rulebook, with a per-match way back.

## Scope

1. Flow version per live match, with a default and a way back.
2. Tested mappings: server state to screen, screen actions to commands, events
   to timeline.
3. Guided pre-match: journeymen, expensive mistakes, fans, weather, inducements,
   prayers, kick toss.
4. Concession and post-match journeyman hire in the new screen.
5. Switch the default, then remove the previous flow separately.

## Rollback

`MATCH_FLOW=1` for new matches; `POST .../flow {"version": 1}` for a running
one. See `docs/match-flow-v2.md`.

## Out of scope

The spectator view and matches reported by hand. The initial kick-off event is
resolved outside the app, so MVT-6 stays as it is.
