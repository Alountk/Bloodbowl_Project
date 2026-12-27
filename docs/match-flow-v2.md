# Match flow versions

The real match is moving to the guided flow built in `/demo/partido`. While that
happens, every live match follows one of two versions.

| Version | What coaches see |
|---|---|
| 1 (default) | The previous flow. The `bb-ui` browser preference still picks the screen. |
| 2 | The new match screen, for both coaches, whatever their preference. |

Version 2 is not complete yet: it has no concession and no journeyman hire after
the match. Do not switch it on for real matches until
`openspec/changes/match-flow-v2/tasks.md` says so.

## How the version is chosen

- `LiveMatch.flowVersion` is written when the first coach consents, and it does
  not change when the default changes.
- The default for new matches comes from `MATCH_FLOW`: `2` opts in, anything
  else means `1`.
- `GET /api/leagues/{league}/fixtures/{fixture}` returns `flowVersion`.

## Switching it on

Set `MATCH_FLOW=2` in the environment of the `web` service and recreate the
container. Production uses a compose file stored on the host, so the variable
has to be added there.

## Switching back

- **New matches:** set `MATCH_FLOW=1` (or remove it) and recreate the container.
- **One running match:** the league owner or a `live.manage` holder sends
  `POST /api/leagues/{league}/fixtures/{fixture}/flow` with `{"version": 1}`.
  Both coaches reload the page. There is no button for this yet.

A match can only be moved down to version 1. Resetting a match deletes it, so
the next one takes the current default.

The database change only adds a column with a default, so rolling back the
image needs no database step.
