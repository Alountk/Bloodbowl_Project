import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { AppShell } from "@/components/AppShell";

vi.mock("next/navigation", () => ({
  usePathname: () => "/",
}));

// The AppNav reads the session to derive the user menu + the developer nav link.
// These shell tests render without a SessionProvider, so useSession resolves to
// no session → no user menu and no dev link.
vi.mock("next-auth/react", () => ({
  useSession: () => ({ data: null, status: "unauthenticated" }),
}));

describe("AppShell unified nav", () => {
  it("renders the landing-style nav with the section links", () => {
    render(
      <AppShell>
        <div>page content</div>
      </AppShell>,
    );

    const nav = screen.getByRole("navigation", { name: "Navegación principal" });
    expect(within(nav).getByRole("link", { name: "Ligas" })).toBeTruthy();
    expect(within(nav).getByRole("link", { name: "Equipos" })).toBeTruthy();
    expect(within(nav).getByRole("link", { name: "Partidos" })).toBeTruthy();
    expect(within(nav).getAllByRole("link")).toHaveLength(3);
  });

  it("renders the unified nav without a topbar search (search lives in the teams section)", () => {
    render(
      <AppShell>
        <div>page content</div>
      </AppShell>,
    );
    expect(screen.queryByRole("search")).toBeNull();
  });

  it("shows neither Sign in nor the user menu in anonymous/local mode", () => {
    render(
      <AppShell>
        <div>page content</div>
      </AppShell>,
    );
    expect(screen.queryByRole("button", { name: "Iniciar sesión" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Menú de usuario" })).toBeNull();
  });

  // The night theme paints only marked surfaces; the nav stays outside.
  it("marks the page content as a themed surface", () => {
    render(
      <AppShell>
        <div>page content</div>
      </AppShell>,
    );
    const main = screen.getByRole("main");
    expect(main.getAttribute("data-surface")).toBe("app");
    expect(main.contains(screen.getByRole("navigation", { name: "Navegación principal" }))).toBe(false);
  });

  it("renders the page content", () => {
    render(
      <AppShell>
        <div>page content</div>
      </AppShell>,
    );
    expect(screen.getByText("page content")).toBeTruthy();
  });
});

describe("AppShell mobile drawer", () => {
  it("does not render the drawer or scrim when closed", () => {
    render(
      <AppShell>
        <div>page content</div>
      </AppShell>,
    );

    expect(screen.queryByRole("complementary", { name: "Navegación móvil" })).toBeNull();
    expect(screen.queryByTestId("drawer-scrim")).toBeNull();
  });

  it("opens the drawer via the hamburger, mounting the drawer and scrim", () => {
    render(
      <AppShell>
        <div>page content</div>
      </AppShell>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Abrir menú de navegación" }));

    expect(screen.getByRole("complementary", { name: "Navegación móvil" })).toBeTruthy();
    expect(screen.getByTestId("drawer-scrim")).toBeTruthy();
  });

  it("closes the drawer when the scrim is clicked", () => {
    render(
      <AppShell>
        <div>page content</div>
      </AppShell>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Abrir menú de navegación" }));
    expect(screen.getByRole("complementary", { name: "Navegación móvil" })).toBeTruthy();

    fireEvent.click(screen.getByTestId("drawer-scrim"));

    expect(screen.queryByRole("complementary", { name: "Navegación móvil" })).toBeNull();
    expect(screen.queryByTestId("drawer-scrim")).toBeNull();
  });

  it("closes the drawer when a navigation link inside it is clicked", () => {
    render(
      <AppShell>
        <div>page content</div>
      </AppShell>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Abrir menú de navegación" }));
    const drawer = screen.getByRole("complementary", { name: "Navegación móvil" });
    expect(within(drawer).getByRole("link", { name: "Ligas" })).toBeTruthy();

    fireEvent.click(within(drawer).getByRole("link", { name: "Ligas" }));

    expect(screen.queryByRole("complementary", { name: "Navegación móvil" })).toBeNull();
    expect(screen.queryByTestId("drawer-scrim")).toBeNull();
  });

  it("lists Profile and Log out in the drawer for an authenticated shell", () => {
    const logout = vi.fn();
    render(
      <AppShell authenticated onLogout={logout}>
        <div>page content</div>
      </AppShell>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Abrir menú de navegación" }));
    const drawer = screen.getByRole("complementary", { name: "Navegación móvil" });
    expect(within(drawer).getByRole("link", { name: "Mi Perfil" })).toBeTruthy();
    fireEvent.click(within(drawer).getByRole("button", { name: "Cerrar sesión" }));
    expect(logout).toHaveBeenCalled();
  });
});
