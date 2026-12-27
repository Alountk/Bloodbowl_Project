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
4. Kick-off event, with a server command. This changes MVT-6 in
   `openspec/specs/match-view/spec.md`, which currently forbids kick-off rows in
   the production feed.
5. Concession and post-match journeyman hire in the new screen.
6. Switch the default, then remove the previous flow separately.

## Rollback

`MATCH_FLOW=1` for new matches; `POST .../flow {"version": 1}` for a running
one. See `docs/match-flow-v2.md`.

## Out of scope

The spectator view and matches reported by hand.
