/**
 * Rulebook texts for both dictionaries. Spanish is derived from the rule data,
 * which stays the source of truth (some Spanish names are stored); English is a
 * translation of it.
 */
import {
  INDUCEMENT_CATEGORIES,
  PRAYERS_OF_NUFFLE,
  getInducement,
  inducementByDisplayName,
  listInducements,
} from "@/lib/rules/inducements";
import {
  KICKOFF_EVENTS,
  KICKOFF_FREE_RECEPTION_QUOTE,
  KICKOFF_INTRO_QUOTE,
  KICKOFF_LANDING_QUOTE,
} from "@/lib/rules/kickoffEvents";
import { STAR_PLAYERS } from "@/lib/rules/starPlayers";

/** Built on first use: the rule modules import the dictionaries back. */
const spanish = (): Record<string, string> => Object.fromEntries([
  ...KICKOFF_EVENTS.flatMap((event) => [
    [`rules.kickoff.${event.id}.name`, event.name],
    [`rules.kickoff.${event.id}.effect`, event.effect],
  ]),
  ["rules.kickoff.intro", KICKOFF_INTRO_QUOTE],
  ["rules.kickoff.landing", KICKOFF_LANDING_QUOTE],
  ["rules.kickoff.freeReception", KICKOFF_FREE_RECEPTION_QUOTE],
  ...listInducements().map((entry) => [`rules.inducement.${entry.id}`, entry.displayName]),
  ...INDUCEMENT_CATEGORIES.flatMap((category) => [
    [`rules.category.${category.id}`, category.title],
    ...(category.optionsLabel ? [[`rules.category.${category.id}.options`, category.optionsLabel]] : []),
  ]),
  ...PRAYERS_OF_NUFFLE.flatMap((prayer) => [
    [`rules.prayer.${prayer.roll}.name`, prayer.label],
    [`rules.prayer.${prayer.roll}.effect`, prayer.effect],
  ]),
  ...STAR_PLAYERS.flatMap((star) => [
    [`rules.star.${star.id}.position`, star.position],
    [`rules.star.${star.id}.special`, star.special.text],
  ]),
]);

const kickoff: Record<string, [name: string, effect: string]> = {
  "arbitro-intimidado": [
    "GET THE REF",
    "Each team receives a free Bribe inducement. It must be used before the end of the match or it is lost.",
  ],
  "tiempo-muerto": [
    "TIME-OUT",
    "If the kicking team's turn marker is on turn 6, 7 or 8 of the half, both teams move their turn marker one space back. Otherwise, both teams move their turn marker one space forward.",
  ],
  "defensa-solida": [
    "SOLID DEFENCE",
    "The kicking team's coach chooses up to D3+3 Open players of their team. Those players are removed from the pitch and set up again following all the normal set-up restrictions.",
  ],
  "patada-alta": [
    "HIGH KICK",
    "One Open player of the receiving team may immediately be placed in the square where the ball is going to land.",
  ],
  "hinchas-animan": [
    "CHEERING FANS",
    "Each coach rolls a D6 and adds the number of Cheerleaders on their team roster. The first Block action performed in the next turn of the coach with the higher total receives an additional offensive assist. If the roll is a tie, both coaches receive this benefit during their next turn.",
  ],
  "entrenador-brillante": [
    "BRILLIANT COACHING",
    "Each coach rolls a D6 and adds the number of Assistant Coaches on their team roster. The coach with the higher total, or both coaches in case of a tie, gains a free Team Re-roll for the drive about to be played. If this re-roll is not used before the end of that drive, it is lost.",
  ],
  "clima-cambiante": [
    "CHANGING WEATHER",
    "Immediately make a new roll on the Weather table. If the new result is \"Perfect conditions\", the ball scatters (3) before landing.",
  ],
  anticipacion: [
    "QUICK SNAP",
    "The receiving team's coach chooses up to D3+3 Open players of their team. Those players may immediately move one square in any direction, even into the opposing half.",
  ],
  "a-la-carga": [
    "CHARGE!",
    "The kicking team's coach chooses up to D3+3 Open players of their team. Those players may be activated one after another, as if it were their team's turn, and perform a free Move action. One of them may instead perform a free Blitz action, another may instead perform a free Throw Team-mate action, and another may instead perform a free Kick Team-mate action. If one of the chosen players Falls Over or is Knocked Down during their activation, no more players can be activated and the Charge ends.",
  ],
  indigestion: [
    "DODGY SNACK",
    "Both coaches roll a D6. The coach with the lower total, or both in case of a tie, randomly selects one of their players on the pitch and rolls a D6. On a 2+, the snack the player had before the drive did not agree with them, so for the duration of that drive their MA and AV are reduced by 1. On a 1, the snack caused an emergency: place the player in their team's Reserves box, spending the rest of the drive locked in the privy!",
  ],
  "invasion-de-campo": [
    "PITCH INVASION",
    "Each coach rolls a D6 and adds their Fan Factor. The coach with the lower total, or both coaches in case of a tie, randomly selects D3 players of their team on the pitch. Those players are Placed Prone and become Stunned.",
  ],
};

const inducements: Record<string, string> = {
  "prayers-to-nuffle": "Prayers to Nuffle",
  "temporary-cheerleaders": "Temporary Agency Cheerleaders",
  "assistant-coaches": "Part-time Assistant Coaches",
  "team-mascot": "Team Mascot",
  "weather-mage": "Weather Mage",
  "bloodweiser-kegs": "Bloodweiser Kegs",
  bribes: "Bribes",
  "extra-training": "Extra Team Training",
  "wandering-apothecary": "Wandering Apothecary",
  "mortuary-assistant": "Mortuary Assistant",
  "plague-doctor": "Plague Doctor",
  "fierce-innocents": "Riotous Rookies",
  "halfling-master-chef": "Halfling Master Chef",
  wizard: "Wizard",
  "biased-referee": "Biased Referee",
};

const categories: Record<string, string> = {
  aficion: "Fans and dugout",
  arbitro: "Referee and luck",
  salud: "Squad health",
  magia: "Magic and preparation",
  plantilla: "Squad — Mercenaries",
  "plantilla.options": "0-3 allowed",
};

/** Keyed by the D16 result. */
const prayers: Record<number, [name: string, effect: string]> = {
  1: [
    "Treacherous Trapdoor",
    "Every time a player of either team enters, for any reason, a square containing a trapdoor, roll a D6. On a 1, the trapdoor opens and the player falls through. Make an Injury roll against that player as if they had been pushed into the crowd. If the player was carrying the ball, it bounces from the trapdoor square.",
  ],
  2: ["Friends with the Ref", "When you Argue the Call, treat any result of 5 or 6 as a \"Well, when you put it like that...\" result."],
  3: ["Stiletto", "Randomly choose one player of your team playing in this match. Until the end of the match, that player gains the Stab trait."],
  4: ["Iron Man", "Choose one player of your team playing in this match. Until the end of the match, that player's AV is increased by 1, to a maximum of 11+."],
  5: ["Knuckle Dusters", "Choose one player of your team playing in this match. Until the end of the match, that player gains the Mighty Blow skill."],
  6: ["Bad Habits", "Randomly choose D3 opposing players playing in this match. Until the end of the match, those players gain the Loner (2+) trait."],
  7: ["Greasy Cleats", "Randomly choose one opposing player playing in this match. Until the end of the match, that player's MA is reduced by 1 (to a minimum of 1)."],
  8: ["Blessing of Nuffle", "Randomly choose one player of your team playing in this match. Until the end of the match, that player gains the Pro skill."],
  9: ["Moles under the Pitch", "Opposing players apply a -1 modifier to their attempts to Rush."],
  10: ["Perfect Passing", "Any player of your team who makes a successful Pass completion earns 2 SPP instead of 1."],
  11: ["Dazzling Catching", "Any player of your team who successfully catches the ball as a result of a Pass action earns 1 SPP."],
  12: ["Fan Interaction", "If an opposing player suffers a Casualty by being pushed into the crowd, the player who pushed them earns 2 SPP."],
  13: ["Fouling Frenzy", "Any player of your team who causes a Casualty as a result of a Foul action earns 2 SPP."],
  14: [
    "Throw a Rock",
    "Once per match, at the start of any of your turns (before activating any player), you may randomly choose an opposing player on the pitch and roll a D6. On a 4+, an angry fan throws a rock at them and that opposing player is immediately Knocked Down.",
  ],
  15: ["Under Scrutiny", "Any opposing player who performs a Foul action is automatically Sent-off if they break armour, even without rolling a natural double."],
  16: ["Intensive Training", "Randomly choose one player of your team playing in this match. Until the end of the match, that player gains one Primary skill of your choice."],
};

const stars: Record<string, [position: string, special: string]> = {
  "star-player-griff-oberwald": [
    "Human · Blitzer",
    "Once per match may add +1 to an Agility Test, even after rolling.",
  ],
  "star-player-hthark-the-unstoppable": [
    "Chaos Dwarf",
    "When blocking as part of a Blitz, may re-roll one of the block dice.",
  ],
};

const english: Record<string, string> = Object.fromEntries([
  ...Object.entries(kickoff).flatMap(([id, [name, effect]]) => [
    [`rules.kickoff.${id}.name`, name],
    [`rules.kickoff.${id}.effect`, effect],
  ]),
  [
    "rules.kickoff.intro",
    "Immediately after the kick deviates, the kicking team's coach rolls 2D6 and consults the Kick-off event table below to see what kind of commotion takes place.",
  ],
  [
    "rules.kickoff.landing",
    "WHAT GOES UP MUST COME DOWN: once the Kick-off event has been resolved, the ball lands in the square it is in. If there is no player in that square, the ball bounces from it immediately. If there is a player in that square, they may attempt to catch the ball by making an Agility Test. If they pass, they become the ball carrier. If they fail, the ball immediately bounces from that square.",
  ],
  [
    "rules.kickoff.freeReception",
    "TOUCHBACK: for the kick to be legal, the ball must land in the receiving team's half. If the ball ends up off the pitch or crosses the line of scrimmage into the kicking team's half because of a deviation, a bounce or any other reason, a \"touchback\" is awarded. In a touchback, after resolving the Kick-off event the receiving team's coach chooses one of their Standing players on the pitch and gives them possession of the ball. If there is no Standing player to give it to, the coach may place it in any unoccupied square of their half.",
  ],
  ...Object.entries(inducements).map(([id, name]) => [`rules.inducement.${id}`, name]),
  ...Object.entries(categories).map(([id, title]) => [`rules.category.${id}`, title]),
  ...Object.entries(prayers).flatMap(([roll, [name, effect]]) => [
    [`rules.prayer.${roll}.name`, name],
    [`rules.prayer.${roll}.effect`, effect],
  ]),
  ...Object.entries(stars).flatMap(([id, [position, special]]) => [
    [`rules.star.${id}.position`, position],
    [`rules.star.${id}.special`, special],
  ]),
]);

/** Display name for a stored inducement id or Spanish snapshot name; anything else passes through. */
export function inducementLabel(idOrName: string, t: (key: string) => string): string {
  const entry = getInducement(idOrName) ?? inducementByDisplayName(idOrName);
  return entry ? t(`rules.inducement.${entry.id}`) : idOrName;
}

let spanishCache: Record<string, string> | undefined;

export function rulebookText(locale: "es" | "en", key: string): string | undefined {
  if (locale === "en") return english[key];
  return (spanishCache ??= spanish())[key];
}
