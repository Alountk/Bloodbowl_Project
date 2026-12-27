// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Metadata } from "next";

const request = { cookie: undefined as string | undefined };
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (name === "bb-locale" && request.cookie ? { value: request.cookie } : undefined),
  }),
  headers: async () => ({ get: () => null }),
}));

/** Route segment, Spanish title, English title. */
const routes: [string, string, string][] = [
  ["login", "Iniciar sesión", "Log in"],
  ["signup", "Registrarse", "Sign up"],
  ["teams", "Equipos", "Teams"],
  ["teams/create", "Crear equipo", "Create team"],
  ["teams/[teamId]", "Equipo", "Team"],
  ["leagues", "Ligas", "Leagues"],
  ["leagues/[id]", "Liga", "League"],
  ["leagues/[id]/fixtures/[fixtureId]", "Partido", "Match"],
  ["matches", "Partidos", "Matches"],
  ["profile", "Perfil", "Profile"],
  ["reset-password", "Nueva contraseña", "New password"],
  ["verify", "Verificar correo", "Verify email"],
  ["watch/[token]", "Partido en directo", "Live match"],
  ["demo/partido", "Demo de partido", "Match demo"],
  ["dev/users", "Usuarios", "Users"],
  ["dev/rulesets", "Reglamentos", "Rulesets"],
];

async function title(route: string) {
  const layout = (await import(/* @vite-ignore */ `./${route}/layout`)) as {
    generateMetadata: () => Promise<Metadata>;
  };
  return ((await layout.generateMetadata()).title as { absolute: string }).absolute;
}

describe("page titles", () => {
  beforeEach(() => {
    request.cookie = undefined;
  });

  it.each(routes)("names %s in the reader's language", async (route, es, en) => {
    expect(await title(route)).toBe(`${en} · Bloodbowl Teams`);
    request.cookie = "es";
    expect(await title(route)).toBe(`${es} · Bloodbowl Teams`);
  });
});
