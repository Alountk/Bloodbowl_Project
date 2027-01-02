import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import Page from "./page";

const authMock = vi.hoisted(() => vi.fn());
vi.mock("@/auth", () => ({ auth: () => authMock() }));

const isAuthEnabledMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/auth-mode", () => ({ isAuthEnabled: () => isAuthEnabledMock() }));

const cookieMock = vi.hoisted(() => vi.fn<() => string | undefined>(() => undefined));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: () => {
      const value = cookieMock();
      return value === undefined ? undefined : { value };
    },
  }),
}));
vi.mock("@/features/home-hud/HomeHud", () => ({ HomeHud: () => <div data-testid="hud" /> }));

vi.mock("@/features/home-hud/PublicHome", () => ({ PublicHome: () => <div data-testid="public-hud" /> }));

vi.mock("@/features/landing/Landing", () => ({
  Landing: () => <div data-testid="landing" />,
}));
vi.mock("@/features/dashboard/HomeDashboard", () => ({
  HomeDashboard: ({
    authenticated,
    userName,
  }: {
    authenticated: boolean;
    userName: string | null;
  }) => (
    <div
      data-testid="dashboard"
      data-authenticated={String(authenticated)}
      data-user-name={userName ?? ""}
    />
  ),
}));

describe("Home page", () => {
  it("renders the dashboard in local/anonymous mode (no auth gate)", async () => {
    isAuthEnabledMock.mockReturnValue(false);

    render(await Page());

    expect(screen.getByTestId("dashboard")).toBeTruthy();
    expect(screen.getByTestId("dashboard").getAttribute("data-authenticated")).toBe("false");
    expect(screen.getByTestId("dashboard").getAttribute("data-user-name")).toBe("");
    expect(screen.queryByTestId("landing")).toBeNull();
  });

  it("renders the public landing for anonymous users in auth mode", async () => {
    isAuthEnabledMock.mockReturnValue(true);
    authMock.mockResolvedValue(null);

    render(await Page());

    expect(screen.getByTestId("landing")).toBeTruthy();
    expect(screen.queryByTestId("dashboard")).toBeNull();
  });

  it("renders the dashboard for authenticated users in auth mode", async () => {
    isAuthEnabledMock.mockReturnValue(true);
    authMock.mockResolvedValue({ user: { id: "u1", name: "Coach", email: "c@x.io" } });

    render(await Page());

    expect(screen.getByTestId("dashboard")).toBeTruthy();
    expect(screen.getByTestId("dashboard").getAttribute("data-authenticated")).toBe("true");
    expect(screen.getByTestId("dashboard").getAttribute("data-user-name")).toBe("Coach");
    expect(screen.queryByTestId("landing")).toBeNull();
  });

  it("falls back to the email when an authenticated user has no display name", async () => {
    isAuthEnabledMock.mockReturnValue(true);
    authMock.mockResolvedValue({ user: { id: "u1", name: null, email: "c@x.io" } });

    render(await Page());

    expect(screen.getByTestId("dashboard").getAttribute("data-user-name")).toBe("c@x.io");
  });

  it("renders the redesigned home for a session that chose the hud view", async () => {
    isAuthEnabledMock.mockReturnValue(true);
    authMock.mockResolvedValue({ user: { name: "vex" } });
    cookieMock.mockReturnValue("hud");

    render(await Page());

    expect(screen.getByTestId("hud")).toBeTruthy();
    expect(screen.queryByTestId("dashboard")).toBeNull();
  });

  it("shows a visitor who chose the hud view the public redesigned home", async () => {
    isAuthEnabledMock.mockReturnValue(true);
    authMock.mockResolvedValue(null);
    cookieMock.mockReturnValue("hud");

    render(await Page());

    expect(screen.getByTestId("public-hud")).toBeTruthy();
    expect(screen.queryByTestId("landing")).toBeNull();
  });
});
