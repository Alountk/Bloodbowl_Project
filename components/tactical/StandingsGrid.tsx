import type { StandingsRow } from "@/lib/standings";

export type StandingsLabels = Record<
  "caption" | "pos" | "team" | "played" | "won" | "drawn" | "lost" | "points" | "tdFor" | "tdAgainst" | "tdDiff",
  string
>;

const NUMBERS = ["played", "wins", "draws", "losses", "points", "tdFor", "tdAgainst"] as const;
const HEADERS = ["pos", "team", "played", "won", "drawn", "lost", "points", "tdFor", "tdAgainst", "tdDiff"] as const;

/** Scrolls sideways on narrow screens so no column is ever dropped. */
export function StandingsGrid({
  rows,
  labels,
  highlightTeamId,
}: {
  rows: (StandingsRow & { name: string })[];
  labels: StandingsLabels;
  highlightTeamId?: string;
}) {
  return (
    <div className="overflow-x-auto border border-tac-line bg-tac-panel font-tac-body text-tac-text">
      <table className="w-full text-sm">
        <caption className="sr-only">{labels.caption}</caption>
        <thead>
          <tr className="border-b border-tac-line text-tac-label uppercase tracking-wider text-tac-muted">
            {HEADERS.map((key) => (
              <th key={key} scope="col" className={`px-3 py-2 ${key === "team" ? "text-left" : "text-center"}`}>
                {labels[key]}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, index) => {
            const mine = row.teamId === highlightTeamId;
            return (
              <tr
                key={row.teamId}
                aria-current={mine ? "true" : undefined}
                className={`border-b border-tac-line/50 last:border-0 ${mine ? "bg-tac-cyan/10" : ""}`}
              >
                <td className="px-3 py-3 text-center font-tac-display font-bold">{index + 1}</td>
                <td className={`px-3 py-3 font-semibold whitespace-nowrap ${mine ? "text-tac-cyan" : ""}`}>{row.name}</td>
                {NUMBERS.map((key) => (
                  <td key={key} className={`px-3 py-3 text-center tabular-nums ${key === "points" ? "font-bold" : ""}`}>
                    {row[key]}
                  </td>
                ))}
                <td className="px-3 py-3 text-center tabular-nums">
                  {row.tdDiff > 0 ? `+${row.tdDiff}` : row.tdDiff}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
