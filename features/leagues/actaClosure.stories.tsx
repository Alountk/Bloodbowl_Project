import { ActaClosingSection, type ActaClosureViewer } from "./actaClosure";
import {
  league,
  liveState,
  matchDetail,
  narrativeEvents,
  resultSnapshot,
  viewer,
} from "./actaFlow.fixtures";

/**
 * The closing phase inside the match: the section decides on its own what each
 * viewer may do (`canCloseActa`). The signing POST is never exercised here.
 */

function Closure({
  detail,
  viewer: v,
}: {
  detail: ReturnType<typeof matchDetail>;
  viewer: ActaClosureViewer;
}) {
  return (
    <div className="flex justify-center bg-background p-2">
      <div className="w-full max-w-2xl">
        <ActaClosingSection
          detail={detail}
          league={league}
          viewer={v}
          onRefresh={() => undefined}
          onSigned={() => undefined}
        />
      </div>
    </div>
  );
}

const finishedLive = () =>
  matchDetail({
    live: {
      ...liveState({
        status: "finished",
        finishedAt: (liveState().startedAt ?? 0) + 92 * 60_000,
        elapsed: 92 * 60_000,
        turnNumber: 8,
      }),
      events: narrativeEvents,
    },
  });

export default {
  title: "Partido/New Styles/Cierre",
  component: ActaClosingSection,
  parameters: {
    docs: {
      description: {
        component:
          "Cierre dentro del partido: cada entrenador sortea su MVP entre 6 nominados y " +
          "puede volver a entrar en modo lectura. El acta se firma sola cuando ambos han " +
          "sorteado y las tiradas finales se muestran aquí. Mock ES, sin red.",
      },
    },
  },
};

export const CierreDisponible = {
  name: "Pendiente — participante",
  render: () => <Closure detail={finishedLive()} viewer={viewer} />,
};

export const UnMvpSorteado = {
  name: "Un MVP sorteado — esperando al contrincante",
  render: () => {
    const base = finishedLive();
    const nominees = base.homeTeam.players.slice(0, 6).map((p) => p.rosterPlayerId);
    return (
      <Closure
        detail={{
          ...base,
          live: {
            ...base.live!,
            mvpDraws: { home: { playerId: nominees[3], roll: 4 }, away: null },
            mvpNominations: { home: nominees, away: null },
          },
        }}
        viewer={viewer}
      />
    );
  },
};

export const ResultadoYaReportado = {
  name: "Acta firmada",
  render: () => (
    <Closure detail={matchDetail({ result: resultSnapshot() })} viewer={viewer} />
  ),
};

export const NoParticipante = {
  name: "Solo lectura — espectador no participante",
  render: () => <Closure detail={finishedLive()} viewer={{ id: "u3", role: "member" }} />,
};
