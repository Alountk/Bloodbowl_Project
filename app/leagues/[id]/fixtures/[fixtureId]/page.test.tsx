import { act, fireEvent, render, screen } from "@testing-library/react";
import { Suspense } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const uiFlag = vi.hoisted(() => vi.fn());
const getMatchDetail = vi.hoisted(() => vi.fn());

vi.mock("@/lib/ui-flag", () => ({ useUiFlag: uiFlag }));
vi.mock("@/features/leagues/api", () => ({ getMatchDetail }));
vi.mock("@/features/leagues/MatchView", () => ({ MatchView: () => <p>current screen</p> }));
vi.mock("@/features/leagues/MatchViewV2", () => ({ MatchViewV2: () => <p>new screen</p> }));

import MatchPage from "./page";

async function open() {
  await act(async () => {
    render(
      <Suspense>
        <MatchPage params={Promise.resolve({ id: "l1", fixtureId: "f1" })} />
      </Suspense>,
    );
  });
}

describe("fixture page: which match screen", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    uiFlag.mockReturnValue(false);
  });

  it("shows the new screen to every coach of a version 2 match", async () => {
    getMatchDetail.mockResolvedValue({ flowVersion: 2 });
    await open();
    expect(screen.queryByText("new screen")).not.toBeNull();
    expect(screen.queryByText("current screen")).toBeNull();
  });

  it("keeps the current screen for a version 1 match", async () => {
    getMatchDetail.mockResolvedValue({ flowVersion: 1 });
    await open();
    expect(screen.queryByText("current screen")).not.toBeNull();
  });

  it.each([401, 404])("leaves a %i to the current screen to report", async (status) => {
    getMatchDetail.mockRejectedValue(Object.assign(new Error("no"), { status }));
    await open();
    expect(screen.queryByText("current screen")).not.toBeNull();
  });

  it.each([502, undefined])("never guesses the version after a %s failure, and retries", async (status) => {
    getMatchDetail
      .mockRejectedValueOnce(Object.assign(new Error("blip"), { status }))
      .mockResolvedValue({ flowVersion: 2 });
    await open();
    expect(screen.queryByText("current screen")).toBeNull();
    expect(screen.getByRole("alert").textContent).toMatch(/partido/i);

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Reintentar" }));
    });
    expect(screen.queryByText("new screen")).not.toBeNull();
  });

  it("keeps the browser preference without reading the match", async () => {
    uiFlag.mockReturnValue(true);
    await open();
    expect(screen.queryByText("new screen")).not.toBeNull();
    expect(getMatchDetail).not.toHaveBeenCalled();
  });
});
