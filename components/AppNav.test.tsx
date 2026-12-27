import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { AppNav } from "./AppNav";

type SessionStub = {
  data: { user: { id: string; name: string; role: string } } | null;
  status: string;
};

const sessionMock = vi.hoisted(() =>
  vi.fn<() => SessionStub>(() => ({ data: null, status: "unauthenticated" })),
);
vi.mock("next-auth/react", () => ({ useSession: () => sessionMock() }));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/",
}));

const logoutMock = vi.fn();

function renderPublic() {
  return render(<AppNav authenticated={false} showSignIn onLogout={logoutMock} />);
}

function renderLogged(name = "Coach") {
  sessionMock.mockReturnValue({
    data: { user: { id: "u1", name, role: "user" } },
    status: "authenticated",
  });
  return render(<AppNav authenticated onLogout={logoutMock} />);
}

describe("AppNav public variant (landing)", () => {
  it("renders the working section links (Teams + Leagues + Matches) and a Sign in button that opens the auth modal", () => {
    renderPublic();

    const nav = screen.getByRole("navigation", { name: "Navegación principal" });
    // Teams and Matches now ship with dedicated pages.
    expect(within(nav).getAllByRole("link")).toHaveLength(3);
    expect(within(nav).getByRole("link", { name: "Ligas" }).getAttribute("href")).toBe("/leagues");
    expect(within(nav).getByRole("link", { name: "Equipos" }).getAttribute("href")).toBe("/teams");
    expect(within(nav).getByRole("link", { name: "Partidos" }).getAttribute("href")).toBe("/matches");

    fireEvent.click(screen.getByRole("button", { name: "Iniciar sesión" }));
    expect(screen.getByRole("dialog", { name: "Iniciar sesión" })).toBeTruthy();
  });

  it("shows no user menu when not authenticated", () => {
    renderPublic();
    expect(screen.queryByRole("button", { name: "Menú de usuario" })).toBeNull();
  });
});

describe("AppNav logged-in variant (app shell)", () => {
  it("shows the avatar pill with the coach name and a Perfil / Cerrar sesión menu", () => {
    renderLogged();

    const pill = screen.getByRole("button", { name: "Menú de usuario" });
    expect(pill).toBeTruthy();
    expect(within(pill).getByText("Coach")).toBeTruthy();

    fireEvent.click(pill);
    expect(screen.getByRole("link", { name: "Mi Perfil" }).getAttribute("href")).toBe("/profile");
    fireEvent.click(screen.getByRole("button", { name: "Cerrar sesión" }));
    expect(logoutMock).toHaveBeenCalled();
  });

  it("shows no Sign in button for a logged-in user", () => {
    renderLogged();
    expect(screen.queryByRole("button", { name: "Iniciar sesión" })).toBeNull();
  });

  it("appends the dev links (rulesets + users) for a developer session", () => {
    sessionMock.mockReturnValue({
      data: { user: { id: "dev-1", name: "Dev", role: "developer" } },
      status: "authenticated",
    });
    render(<AppNav authenticated onLogout={logoutMock} />);

    const nav = screen.getByRole("navigation", { name: "Navegación principal" });
    expect(within(nav).getAllByRole("link")).toHaveLength(5);
    expect(within(nav).getByRole("link", { name: "Ligas" }).getAttribute("href")).toBe("/leagues");
    expect(within(nav).getByRole("link", { name: "Equipos" }).getAttribute("href")).toBe("/teams");
    expect(within(nav).getByRole("link", { name: "Partidos" }).getAttribute("href")).toBe("/matches");
    expect(within(nav).getByRole("link", { name: "Tipos de reglas" }).getAttribute("href")).toBe(
      "/dev/rulesets",
    );
    expect(within(nav).getByRole("link", { name: "Usuarios" }).getAttribute("href")).toBe(
      "/dev/users",
    );
  });
});

describe("AppNav local/anonymous shell mode", () => {
  it("shows neither Sign in nor the user menu when not authenticated and not public", () => {
    render(<AppNav authenticated={false} />);
    expect(screen.queryByRole("button", { name: "Iniciar sesión" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Menú de usuario" })).toBeNull();
  });
});

describe("AppNav brand link", () => {
  it("keeps its name available to assistive technology on small screens", () => {
    renderPublic();
    const name = within(screen.getByRole("link", { name: "Blood Bowl Teams" })).getByText("Blood Bowl Teams");
    // `hidden` would remove the only text of the link below the sm breakpoint.
    expect(name.className.split(" ")).not.toContain("hidden");
    expect(name.className.split(" ")).toContain("sr-only");
  });
});

describe("AppNav mobile drawer", () => {
  it("opens from the hamburger and shares the same links plus the auth action", () => {
    renderPublic();

    fireEvent.click(screen.getByRole("button", { name: "Abrir menú de navegación" }));

    const drawer = screen.getByRole("complementary", { name: "Navegación móvil" });
    expect(within(drawer).getByRole("link", { name: "Ligas" })).toBeTruthy();
    // The drawer shares the unified nav: Teams and Matches both present.
    expect(within(drawer).getByRole("link", { name: "Equipos" }).getAttribute("href")).toBe("/teams");
    expect(within(drawer).getByRole("link", { name: "Partidos" }).getAttribute("href")).toBe("/matches");

    // The public drawer Sign in opens the same auth modal.
    fireEvent.click(within(drawer).getByRole("button", { name: "Iniciar sesión" }));
    expect(screen.getByRole("dialog", { name: "Iniciar sesión" })).toBeTruthy();
    expect(screen.queryByRole("complementary", { name: "Navegación móvil" })).toBeNull();
  });

  it("closes on the scrim", () => {
    renderPublic();
    fireEvent.click(screen.getByRole("button", { name: "Abrir menú de navegación" }));
    expect(screen.getByRole("complementary", { name: "Navegación móvil" })).toBeTruthy();

    fireEvent.click(screen.getByTestId("drawer-scrim"));

    expect(screen.queryByRole("complementary", { name: "Navegación móvil" })).toBeNull();
  });

  it("closes when a drawer nav link is activated", () => {
    renderPublic();
    fireEvent.click(screen.getByRole("button", { name: "Abrir menú de navegación" }));
    const drawer = screen.getByRole("complementary", { name: "Navegación móvil" });

    fireEvent.click(within(drawer).getByRole("link", { name: "Ligas" }));

    expect(screen.queryByRole("complementary", { name: "Navegación móvil" })).toBeNull();
  });

  it("lists Profile and Log out directly for a logged-in user", () => {
    renderLogged();
    fireEvent.click(screen.getByRole("button", { name: "Abrir menú de navegación" }));
    const drawer = screen.getByRole("complementary", { name: "Navegación móvil" });

    expect(within(drawer).getByRole("link", { name: "Mi Perfil" })).toBeTruthy();
    fireEvent.click(within(drawer).getByRole("button", { name: "Cerrar sesión" }));
    expect(logoutMock).toHaveBeenCalled();
  });
});

describe("AppNav theme switcher (AS-8)", () => {
  it("mounts the theme toggle in the desktop right slot beside the locale switcher", () => {
    renderLogged();

    expect(screen.getByRole("group", { name: "Tema" })).toBeTruthy();
    expect(screen.getByRole("group", { name: "Idioma" })).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Reglamento vintage" }).getAttribute("aria-pressed"),
    ).toBe("true");
    expect(
      screen.getByRole("button", { name: "Tablón americano" }).getAttribute("aria-pressed"),
    ).toBe("false");
  });

  it("keeps the desktop <nav> link counts unchanged when the theme toggle is mounted", () => {
    renderPublic();
    const nav = screen.getByRole("navigation", { name: "Navegación principal" });
    expect(within(nav).getAllByRole("link")).toHaveLength(3);

    sessionMock.mockReturnValue({
      data: { user: { id: "dev-1", name: "Dev", role: "developer" } },
      status: "authenticated",
    });
    render(<AppNav authenticated onLogout={logoutMock} />);
    const devNav = screen.getAllByRole("navigation", { name: "Navegación principal" })[1];
    expect(within(devNav).getAllByRole("link")).toHaveLength(5);
  });

  it("mounts the theme toggle in the mobile drawer alongside the locale switcher", () => {
    renderPublic();
    fireEvent.click(screen.getByRole("button", { name: "Abrir menú de navegación" }));
    const drawer = screen.getByRole("complementary", { name: "Navegación móvil" });

    expect(within(drawer).getByRole("group", { name: "Tema" })).toBeTruthy();
    expect(within(drawer).getByRole("group", { name: "Idioma" })).toBeTruthy();
  });
});

describe("AppNav drawer keyboard", () => {
  it("closes the drawer on Escape", () => {
    renderPublic();
    fireEvent.click(screen.getByRole("button", { name: "Abrir menú de navegación" }));

    fireEvent.keyDown(document, { key: "Escape" });

    expect(screen.queryByRole("complementary", { name: "Navegación móvil" })).toBeNull();
  });
});
