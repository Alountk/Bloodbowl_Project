import { MatchCard, type MatchCardProps } from "./MatchCard";
import { StandingsGrid } from "./StandingsGrid";
import { StatTile } from "./StatTile";
import { onHud } from "./story";

const BASE = {
  league: "Liga del Puerto",
  round: "Jornada 3",
  home: { team: "Reavers", coach: "vex" },
  away: { team: "Ojos Rojos", coach: "kaelen" },
};

const STATES: Pick<MatchCardProps, "state" | "actionLabel" | "detail" | "secondaryLabel" | "liveLabel">[] = [
  { state: "pickDate", actionLabel: "Escoger día y hora" },
  { state: "confirm", actionLabel: "Confirmar día y hora", detail: "Sábado 14 · 18:00", secondaryLabel: "Proponer otra" },
  { state: "waiting", actionLabel: "Esperando al rival", detail: "Sábado 14 · 18:00" },
  { state: "teams", actionLabel: "Ver equipos", detail: "Domingo 15 · 20:30" },
  { state: "live", actionLabel: "Ver encuentro", liveLabel: "En directo" },
  { state: "report", actionLabel: "Ver acta" },
];

export default { title: "Tactical/Data cards", decorators: [onHud] };

export const MatchStates = {
  render: () => (
    <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
      {STATES.map((state) => (
        <MatchCard key={state.state} {...BASE} {...state} />
      ))}
    </div>
  ),
};

export const Standings = {
  render: () => (
    <StandingsGrid
      highlightTeamId="a"
      labels={{
        caption: "Clasificación",
        pos: "Pos",
        team: "Equipo",
        played: "PJ",
        won: "G",
        drawn: "E",
        lost: "P",
        points: "Pts",
        tdFor: "TD+",
        tdAgainst: "TD-",
        tdDiff: "Dif",
      }}
      rows={[
        { teamId: "a", name: "Reavers", played: 3, wins: 2, draws: 1, losses: 0, points: 7, tdFor: 6, tdAgainst: 2, tdDiff: 4 },
        { teamId: "b", name: "Ojos Rojos", played: 3, wins: 1, draws: 0, losses: 2, points: 3, tdFor: 3, tdAgainst: 5, tdDiff: -2 },
      ]}
    />
  ),
};

export const Stats = {
  render: () => (
    <div className="grid grid-cols-3 gap-3">
      <StatTile label="Valor de equipo" value="1.050k" tone="cyan" />
      <StatTile label="Tesorería" value="120k" tone="gold" />
      <StatTile label="Bajas próximo partido" value={1} tone="alert" />
    </div>
  ),
};
