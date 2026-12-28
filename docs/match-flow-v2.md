# Match flow versions

The real match is moving to the guided flow built in `/demo/partido`. While that
happens, every live match follows one of two versions.

| Version | What coaches see |
|---|---|
| 1 (default) | The previous flow. The `bb-ui` browser preference still picks the screen. |
| 2 | The new match screen, for both coaches, whatever their preference. |

Do not switch version 2 on for real matches until
`openspec/changes/match-flow-v2/tasks.md` says so.

The initial kick-off event stays outside the app.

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

## Concession and journeyman hire

The new screen reuses the previous screen's controls, commands and routes.

- While the match is live, each coach can propose a concession and the rival
  accepts or rejects it.
- A conceded match is reported through the resolution wizard, not the acta
  closing: the server closes its fixture at once, so the result route refuses
  it. The wizard includes the journeyman hire.
- Any other match shows the hire under the closing section once the report is
  signed, to each coach for their own side.

## Taking the turn

In version 2 the waiting coach takes the turn with one tap (`takeTurn`), without
asking; the active coach can still pass it. It replaces the turn request, which
version 1 keeps.

## Pre-match mappings

`features/leagues/matchFlow/` connects the match to the demo's pre-match wizard.
`PreMatchGuide` renders it on the version 2 screen while the match is `ready`:

- Only the two coaches get it; spectators keep the dice cards.
- Commits are sent one command at a time with a refetch after each. A sequence
  conflict is retried once. Any other failure closes the wizard, shows the error
  and drops the commits still queued.
- The screen also refetches when the live channel is ahead of the fixture GET.
- The toss winner picks who receives below the header, outside the wizard.

- `preMatchViewOf(detail, viewerSide)` returns the stage, whether the coach is
  waiting for the rival, and the wizard props (none before both consents).
- `preMatchCommandsOf(commit, context)` returns the live commands to send, one
  by one and in order, or why the commit cannot be sent.

| Wizard commit | Live commands |
|---|---|
| `players` | `preMatchLineup`; none once checked |
| `expensiveMistake` | unsupported: rolled by `begin` |
| `fanRoll` | `preMatchDie` (`fan`, 1D3) |
| `weatherRoll` | `preMatchDie` (`weather`) |
| `inducements` | `purchaseInducements`, then `confirmInducements`; only the confirmation with equal values; none once confirmed; unsupported with a star player |
| `prayersRoll` | `recordPrayerRolls` with the recorded list plus the new roll |
| `kickRoll` | `preMatchDie` (`kick`) |
| `kickTie` | none: the server clears a tie itself |
| `kicking` | `chooseKicker` |

The acta timeline already renders the server events and needs no mapping.

## Version 2 pre-match commands

Both go to the live route while the match is `ready` and are stored in
`LiveMatch.preMatch`. A version 1 match answers 409.

- `preMatchDie` with `kind: "fan"`: the coach's own 1D3, once. `begin` uses it
  for that side's fan factor. A side without one is rolled by the server, so a
  missing die never blocks `begin`.
- `preMatchLineup`: the coach has checked their line-up, once. The rival side
  gets 403.

## What the server cannot do yet for the wizard

- **Expensive mistakes:** there is no command. `begin` rolls them after the
  inducements are paid. The mappings leave the step out.
- **Journeyman position:** it travels only with `begin`, which no wizard commit
  sends.
- **Star players:** the server rejects them.
- **Rival treasury:** it is not served. It is hidden until the higher-value
  rival confirms, then it is the pot they had.
- **Kick ties:** the server erases both dice, so the wizard never sees a tie,
  and it keeps its own copy of the die, which none of its props resets. The view
  returns `kickTies`; the screen remounts the wizard (React `key`) when it
  changes.

The wizard gets `serverRules`: it hides the star players and holds the kick die
until both carts are confirmed. Prices and limits follow each team's race, in the
demo too.
