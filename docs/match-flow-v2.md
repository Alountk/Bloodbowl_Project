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

## Pre-match mappings

`features/leagues/matchFlow/` connects the match to the demo's pre-match wizard.
Nothing renders it yet.

- `preMatchViewOf(detail, viewerSide)` returns the stage, whether the coach is
  waiting for the rival, and the wizard props (none before both consents).
- `preMatchCommandsOf(commit, context)` returns the live commands to send, one
  by one and in order, or why the commit cannot be sent.

| Wizard commit | Live commands |
|---|---|
| `players` | unsupported: nothing records the line-up check |
| `expensiveMistake` | unsupported: rolled by `begin` |
| `fanRoll` | unsupported: rolled by `begin` |
| `weatherRoll` | `preMatchDie` (`weather`) |
| `inducements` | `purchaseInducements`, then `confirmInducements`; only the confirmation with equal values; none once confirmed; unsupported with a star player |
| `prayersRoll` | `recordPrayerRolls` with the recorded list plus the new roll |
| `kickRoll` | `preMatchDie` (`kick`) |
| `kickTie` | none: the server clears a tie itself |
| `kicking` | `chooseKicker` |

The acta timeline already renders the server events and needs no mapping.

## What the server cannot do yet for the wizard

- **Fans:** there is no command. `begin` rolls them, so the wizard cannot mark
  its fans step, and no side counts as complete before kickoff.
- **Expensive mistakes:** there is no command. `begin` rolls them after the
  inducements are paid. The mappings leave the step out.
- **Line-up check:** nothing stores it, and the journeyman position travels only
  with `begin`, which no wizard commit sends.
- **Star players:** the server rejects them.
- **Rival treasury:** it is not served. It is 0 until the higher-value rival
  confirms, then it is the pot they had.
- **Kick ties:** the server erases both dice, so the wizard never sees a tie
  (only `preMatch.kickTies` counts them).
- **Prices and limits:** the wizard uses standard prices and caps; the server
  applies the race's discounts and raised caps.
