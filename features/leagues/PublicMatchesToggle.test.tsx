import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const api = vi.hoisted(() => ({ setPublicMatches: vi.fn() }));
vi.mock("./api", () => api);

import { PublicMatchesToggle } from "./PublicMatchesToggle";

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const box = () => screen.getByRole("checkbox", { name: "Partidos públicos" }) as HTMLInputElement;

describe("PublicMatchesToggle", () => {
  it("saves the new value", async () => {
    api.setPublicMatches.mockResolvedValue(undefined);
    render(<PublicMatchesToggle leagueId="l1" initial={false} />);
    expect(box().checked).toBe(false);
    fireEvent.click(box());
    await waitFor(() => expect(api.setPublicMatches).toHaveBeenCalledWith("l1", true));
    expect(box().checked).toBe(true);
  });

  it("puts the old value back when saving fails", async () => {
    api.setPublicMatches.mockRejectedValue(new Error("nope"));
    render(<PublicMatchesToggle leagueId="l1" initial />);
    fireEvent.click(box());
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(box().checked).toBe(true);
  });
});
