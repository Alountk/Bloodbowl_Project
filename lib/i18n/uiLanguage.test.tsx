import { readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { I18nProvider } from "@/lib/i18n";
import { PendingAttention } from "@/features/dashboard/PendingAttention";
import { AppNav } from "@/components/AppNav";

vi.mock("next-auth/react", () => ({ useSession: () => ({ data: null }) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));

/** Screens whose text must come from the dictionaries. */
const TRANSLATED = [
  "app/providers/SessionAppProvider.tsx",
  "app/teams/[teamId]/not-found.tsx",
  "app/teams/[teamId]/page.tsx",
  "components/AppNav.tsx",
  "components/UserAvatar.tsx",
  "features/auth/AuthModal.tsx",
  "features/dashboard/Dashboard.tsx",
  "features/dashboard/DashboardV2.tsx",
  "features/dashboard/PendingAttention.tsx",
  "features/landing/Landing.tsx",
  "features/teams/TeamCard.tsx",
  "features/teams/TeamDeleteModal.tsx",
  "features/teams/detail/TeamDetailViewV2.tsx",
  "features/teams/detail/v2/RosterV2.tsx",
  "features/teams/list/TeamsListViewV2.tsx",
  "features/leagues/TeamEmblem.tsx",
  "features/leagues/headerEmblem.tsx",
];

/** Brand names and rulebook abbreviations read the same in both languages. */
const SAME_IN_BOTH = /^(?:(?:Blood Bowl Teams|BLOODBOWL|TV|MVP|PE|DEV|W-D-L|vs)\W*)+$/;

const TEXT_PROPS = new Set(["aria-label", "title", "placeholder", "alt", "label", "meta", "detail"]);

/** Words written straight into the markup of a file. */
function hardcoded(file: string): string[] {
  const source = readFileSync(path.join(process.cwd(), file), "utf8");
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const found: string[] = [];
  const add = (node: ts.Node, raw: string) => {
    const text = raw.replace(/\s+/g, " ").trim();
    if (!/\p{L}{2,}/u.test(text) || SAME_IN_BOTH.test(text)) return;
    found.push(`${file}:${tree.getLineAndCharacterOfPosition(node.getStart()).line + 1} ${text}`);
  };
  const literals = (node: ts.Node): string[] => {
    if (ts.isStringLiteralLike(node)) return [node.text];
    if (ts.isTemplateExpression(node)) return [node.head.text, ...node.templateSpans.map((s) => s.literal.text)];
    if (ts.isConditionalExpression(node)) return [...literals(node.whenTrue), ...literals(node.whenFalse)];
    return [];
  };
  const visit = (node: ts.Node) => {
    if (ts.isJsxText(node)) add(node, node.text);
    else if (ts.isJsxAttribute(node) && TEXT_PROPS.has(node.name.getText()) && node.initializer) {
      const value = ts.isJsxExpression(node.initializer) ? node.initializer.expression : node.initializer;
      if (value) literals(value).forEach((text) => add(node, text));
    } else if (ts.isPropertyAssignment(node) && TEXT_PROPS.has(node.name.getText())) {
      literals(node.initializer).forEach((text) => add(node, text));
    } else if (ts.isJsxExpression(node) && node.expression && ts.isJsxElement(node.parent)) {
      literals(node.expression).forEach((text) => add(node, text));
    } else if (ts.isCallExpression(node) && node.expression.getText() === "labelChip") {
      node.arguments.flatMap(literals).forEach((text) => add(node, text));
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return found;
}

describe("interface language", () => {
  it.each(TRANSLATED)("%s writes no text of its own", (file) => {
    expect(hardcoded(file)).toEqual([]);
  });

  it.each([
    ["es", ["Equipos", "Ligas", "Partidos"], "Iniciar sesión"],
    ["en", ["Teams", "Leagues", "Matches"], "Sign in"],
  ] as const)("shows the header in %s", (locale, links, signIn) => {
    render(
      <I18nProvider initialLocale={locale}>
        <AppNav showSignIn />
      </I18nProvider>,
    );
    for (const name of links) expect(screen.getAllByRole("link", { name }).length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: signIn })).toBeTruthy();
  });

  it.each([
    ["es", "Requiere tu atención", "Nada requiere tu atención ahora mismo."],
    ["en", "Needs your attention", "Nothing needs your attention right now."],
  ] as const)("shows the pending list in %s", (locale, heading, empty) => {
    render(
      <I18nProvider initialLocale={locale}>
        <PendingAttention proposals={[]} live={[]} resultsPending={[]} openLeagues={[]} />
      </I18nProvider>,
    );
    expect(screen.getByRole("heading", { name: heading })).toBeTruthy();
    expect(screen.getByText(empty)).toBeTruthy();
  });
});

/** Live match screens, where text also lives in constants and helpers. */
const LIVE_ACTA = [
  "components/DieD6.tsx",
  "components/DieD16.tsx",
  "features/leagues/MatchCard.tsx",
  "features/leagues/actaClosure.tsx",
  "features/leagues/actaSheetHeader.tsx",
  "features/leagues/actaTurnTimeline.tsx",
  "features/leagues/acta/ClosingMvp.tsx",
  "features/leagues/actaKickoffGate.tsx",
  "features/leagues/actaPreMatchWizard.tsx",
  "features/leagues/eventCardActa.tsx",
  "features/leagues/liveActionDock.tsx",
];

const SPANISH =
  /[áéíóúñ¿¡]|\b(Acta|Armadura|Baja|Causa|Clima|Cierre|Efecto|Estándar|Evento|Falta|Final|Fin|Ganancias|Hora|Incentivos|Kickoff|Local|Magullado|Apaleado|Grave|Permanente|Muerto|Marcador|Minuto|Mitad|Motivo|Oficial|Pase|Rendición|Resultado|Sobornos|Tesorería|Tirada|Turno|Victoria|Visitante|Sustituto|Sortear|Registrado|Registro|Novatos|Touchdown anotado|Tirar|Sin herida|Herida a|el jugador|Cambiar|Completar|Aceptar|Avanzar|Paso|Sorteo|Plegaria|Hinchas|Plantilla|Disponible|Gastado|Restante|Recibe|Patea|Dado|Duelo|Pendiente|Ninguno|Quitar|Fichar|Afici|Modificador|Repetir|Jugadores|Empate|Cerrar|Tirando|Pulsa|Ajustar|Ver mi|Reintentar|Factor)\b/;

/** The inducement catalog's own name, matched against stored match data. */
const CATALOG_NAME = "Sobornos";

/** Every string in the file, whether it is rendered directly or through a variable. */
function spanishLiterals(file: string): string[] {
  const source = readFileSync(path.join(process.cwd(), file), "utf8");
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const found: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node) || ts.isTypeNode(node)) return;
    const text = ts.isJsxText(node) || ts.isStringLiteralLike(node) ? node.text : ts.isTemplateExpression(node) ? node.getText().replace(/^\s*\/\/.*$/gm, "") : null;
    if (text !== null && SPANISH.test(text) && text !== CATALOG_NAME) {
      found.push(`${file}:${tree.getLineAndCharacterOfPosition(node.getStart()).line + 1} ${text.trim()}`);
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return found;
}

describe("live match language", () => {
  it.each(LIVE_ACTA)("%s holds no Spanish text", (file) => {
    expect(spanishLiterals(file)).toEqual([]);
  });

  it.each(LIVE_ACTA)("%s passes the translator to the label helpers", (file) => {
    const source = readFileSync(path.join(process.cwd(), file), "utf8");
    const untranslated = /\b(liveEventLabel|causeLabel|weatherLabel|bothDownMarkerLabel|casualtyBandLabel|formatMatchDate)\(([^(),]|\([^()]*\))*\)(?!\s*[:{])/g;
    expect(source.match(untranslated) ?? []).toEqual([]);
  });
});
