"use client";

import { Panel } from "@/components/tactical/Panel";
import { useI18n } from "@/lib/i18n";
import { RELEASE_NOTES } from "./releaseNotes";

export function ReleaseNews() {
  const { t, locale } = useI18n();

  return (
    <section aria-labelledby="hud-news" className="grid gap-3">
      <h2 id="hud-news" className="font-tac-display text-tac-headline font-bold uppercase">
        {t("hud.news.title")}
      </h2>
      <Panel>
        <ul className="grid gap-3">
          {RELEASE_NOTES.map((note) => (
            <li key={note.date} className="text-sm">
              <time dateTime={note.date} className="mr-3 text-tac-label font-semibold text-tac-cyan">
                {note.date}
              </time>
              {note.text[locale]}
            </li>
          ))}
        </ul>
      </Panel>
    </section>
  );
}
