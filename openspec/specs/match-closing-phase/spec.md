# match-closing-phase Specification

## Purpose

The closing phase of a FINISHED live match on the V2 match view ("Después del partido"): each coach draws their own MVP from six nominees, and the report is signed automatically once both teams have drawn. The classic report wizard has no draw step and is unaffected until a draw exists.

## Requirements

### Requirement: MCP-1 · Closing Phase Inside the Match

The closing phase MUST live in the match view, like the pre-match phase. Until the report is signed, a coach MUST be able to open and leave their part; unsent picks MUST survive leaving and reopening while the view stays loaded. After drawing, reopening MUST show the six nominees and the MVP read-only.

#### Scenario: Re-entry after drawing

- GIVEN a coach already drew their MVP and the report is unsigned
- WHEN they open their closing part
- THEN they see their six numbered nominees and the MVP, with no control that changes them

### Requirement: MCP-2 · Own Side Only

A coach of the match MUST only be offered their own side, even when they also own the league. A league owner who does not coach in the match MAY adjust both sides. Anyone else MUST get no entry control.

#### Scenario: Coach who owns the league

- GIVEN the home coach is also the league owner
- WHEN they open the closing phase
- THEN only the home side is offered

### Requirement: MCP-3 · Server MVP Draw

The live route command `drawMvp {side, players}` MUST accept exactly six distinct nominees of that side who are alive and not suspended, journeymen included, from that side's coach or the league owner. Nomination order MUST be the die number. The server MUST roll 1D6, persist the draw, and treat it as final (409 on a second draw). Invalid nominees MUST return 400; a match that is not finished or already reported MUST return 409. Each position MUST be shown beside the nominee's name.

#### Scenario: Draw is final

- GIVEN a side already drew
- WHEN another draw is requested for it
- THEN the route returns 409 and the stored draw is unchanged

### Requirement: MCP-7 · One Closing Flow per Match

The draws and the classic resolution wizard MUST be mutually exclusive, whichever starts first. With the classic wizard begun, a draw MUST return 409. With any draw, every classic resolution path, including the one-shot resolve, MUST return 409 and write nothing. A result save MUST re-read the draws inside its transaction, after locking the live row, and return 409 if they changed. A correction MUST accept a journeyman MVP only when that journeyman is already the saved MVP of that side.

#### Scenario: Draw after the classic wizard started

- GIVEN a side has taken a classic resolution step
- WHEN either side draws
- THEN it returns 409 and nothing changes

### Requirement: MCP-4 · Each MVP Shows at Once

A drawn MVP MUST show in the match's closing section as soon as it exists, while the other side is still pending.

#### Scenario: First draw

- GIVEN only the home side drew
- WHEN the match view reads the match
- THEN the home MVP and its die show and the away MVP reads as pending

### Requirement: MCP-5 · Automatic Signing

When both draws exist, an open match view of a viewer allowed to load the result MUST sign the report without further input, with or without the dialog open. A failure MUST offer a retry. A report that fails validation (action-line touchdowns differ from the score) MUST explain why and MUST NOT be sent. Signing is client-initiated: if no such view is open, it happens when one next loads.

#### Scenario: Second draw signs

- GIVEN one side drew
- WHEN the other side draws
- THEN the report is submitted once with both drawn players as MVPs

### Requirement: MCP-6 · Automatic End-of-Match Results

Once any side has drawn, the result route MUST reject the report with 409 until both have drawn. With both draws it MUST use the drawn players as MVPs (ignoring client MVP input), take the attendance fan factor from the recorded pre-match roll when one exists, and roll the post-match fan 1D6 and any missing casualty dice itself. A casualty rolled by the server MUST NOT consume another victim's reported permanent 1D6. With NO draw, the route MUST behave as for any other report.

The signed section MUST show, per team: MVP, winnings, injuries, and the fan factor change as `sube`, `baja` or `se mantiene` with the values before and after. A drawn match MUST NOT show a fan die. A report without the stored previous value MUST show only the final value.

#### Scenario: Partial draw blocks every report path

- GIVEN only one side drew
- WHEN a result is posted
- THEN the route returns 409 "Both teams must draw their MVP first"

#### Scenario: Classic report without draws

- GIVEN a finished live match with no draw
- WHEN the classic wizard posts a result with its own MVPs and fan inputs
- THEN those inputs are applied
