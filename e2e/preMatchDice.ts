import { expect, type Page } from "@playwright/test";

/**
 * Records the pre-match dice through the API so `begin` is allowed. Each step is
 * tried from both pages for both sides: the server only accepts a coach's own
 * side and answers 409 otherwise. Fixed faces keep the suites deterministic:
 * weather 3 + 4 = perfect, and HOME wins the toss and receives, so home plays
 * turn 1. Call it after the inducement step is finished.
 */
export async function recordPreMatchDice(first: Page, second: Page, leagueId: string, fixtureId: string) {
  const url = `/api/leagues/${leagueId}/fixtures/${fixtureId}/live`;
  const post = async (data: Record<string, unknown>) => {
    let accepted = false;
    for (const page of [first, second]) {
      const res = await page.request.post(url, { data });
      accepted ||= res.status() === 200;
    }
    expect(accepted, `pre-match command ${JSON.stringify(data)}`).toBe(true);
  };
  await post({ type: "preMatchDie", side: "home", kind: "weather", die: 3 });
  await post({ type: "preMatchDie", side: "away", kind: "weather", die: 4 });
  await post({ type: "preMatchDie", side: "home", kind: "kick", die: 5 });
  await post({ type: "preMatchDie", side: "away", kind: "kick", die: 2 });
  await post({ type: "chooseKicker", side: "home", kicking: "away" });
}
