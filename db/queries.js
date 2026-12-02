// Every statistic on the site is one SQL query in this file.
// Named parameters: @character, @ascension, @patch and @area (NULL = no filter; @source only filters Relic WR), @min (minimum sample size),
// @mode ('solo' = solo runs only, the default; 'multi' = multiplayer runs only; 'all' = both).
// Abandoned runs count as losses by default (runs.win is always 0 for them; see lib/importer.js), so
// quitting a run to re-roll a seed or dodge a loss costs the same as losing it. Quitting during a fight
// counts as being killed by that fight (the game records it); quitting elsewhere has no killer.
// @abandoned = 'exclude' leaves them out instead (the toggle on the Abandoned card).
// A multiplayer run is a row per uploader, holding their own character, deck, relics and room stats;
// run_players lists who they played with.
const { rowsToObjects } = require("../lib/db");

const MODE = (r) => `(@mode = 'all' OR (@mode = 'multi') = (${r}.player_count > 1))`;
// @abandoned = 'exclude' (the toggle on the Abandoned card) leaves abandoned runs out entirely.
const ABANDONS = (r) => `(@abandoned IS NULL OR ${r}.abandoned = 0)`;
// The usual filters for runs under alias r. mode: false leaves out the solo/multiplayer filter;
// abandons: false ignores the abandoned toggle (to count the abandons themselves).
const filterFor = (r, { mode = true, abandons = true } = {}) => `(@character IS NULL OR ${r}.character = @character)
  AND (@ascension IS NULL OR ${r}.ascension = @ascension)
  AND (@patch IS NULL OR ${r}.build_id = @patch)
  AND (@area IS NULL OR EXISTS (
    -- The unary + keeps SQLite on the (run_id, act) key: left alone it walks the whole area index once
    -- per row, which made every area-filtered tab slow.
    SELECT 1 FROM run_acts ra WHERE ra.run_id = ${r}.run_id AND +ra.area = @area
  ))${mode ? `\n  AND ${MODE(r)}` : ""}${abandons ? `\n  AND ${ABANDONS(r)}` : ""}`;
const FILTER = filterFor("r");
// Fights and events are further limited to the rooms that happened inside the chosen area.
const inArea = (alias) => `(@area IS NULL OR EXISTS (
  SELECT 1 FROM run_acts ra
  WHERE ra.run_id = ${alias}.run_id AND ra.act = ${alias}.act AND +ra.area = @area
))`;
const PROFILE_FILTER = `(@profileId IS NULL OR EXISTS (
  SELECT 1 FROM profile_runs pr WHERE pr.run_id = r.run_id AND pr.profile_id = @profileId
))`;
const BASE = `${FILTER} AND ${PROFILE_FILTER}`;

// 1 when fight f (of run r) was lost: HP reached 0, or the run was abandoned during it (the game records
// that fight as the run's killed_by, and it is the run's last fight). Abandons count as losses, so
// quitting can't dodge a defeat. With @abandoned = 'exclude' those runs are filtered out anyway.
const LOST = (f, r) => `(CASE WHEN ${f}.died = 1 OR (${r}.abandoned = 1 AND ${r}.killed_by = ${f}.encounter_id
  AND ${f}.floor = (SELECT MAX(last.floor) FROM fights last WHERE last.run_id = ${f}.run_id)) THEN 1 ELSE 0 END)`;

// Every character begins with one of these, so they say nothing about a run. Left out of relic stats.
const { STARTING_RELIC_LIST } = require("../lib/relics");
const { GAME_DATA } = require("../public/game-data");
const { cardSynergies } = require("../lib/synergies");
const { upgradeGains } = require("../lib/upgrades");
const { tierList } = require("../lib/tiers");
// Card rarity and colour from the wiki (Card Synergies leaves curses and status cards out).
const CARD_INFO = require("../public/card-info.json");

// Game ids are [A-Z_] only (checked here), so they are safe to write into the SQL below.
const sqlId = (id) => {
  if (!/^[A-Z0-9_]+$/.test(id)) throw new Error(`Bad game data id: ${id}`);
  return id;
};
// Curse cards ('CARD.CLUMSY', ...), left out of the Tier List: a curse is forced on you, not picked.
const CURSE_LIST = Object.keys(CARD_INFO)
  .filter((id) => CARD_INFO[id][0] === "Curse")
  .map((id) => `'CARD.${sqlId(id.replace(/^CARD\./, ""))}'`)
  .join(", ");
// Characters in game-data.js order; ones the site doesn't know yet come last.
const CHARACTER_ORDER = `CASE
${GAME_DATA.characters.map((c, i) => `  WHEN r.character LIKE '%${sqlId(c.id)}' THEN ${i + 1}`).join("\n")}
  ELSE ${GAME_DATA.characters.length + 1}
END`;
// OVERGROWTH -> Overgrowth (unknown areas keep their id).
const AREA_NAME = (column) => `CASE ${column}
${GAME_DATA.areas.map((a) => `  WHEN '${sqlId(a.id)}' THEN '${a.name.replace(/'/g, "''")}'`).join("\n")}
  ELSE ${column}
END`;

// The Ancients' "events" (Neow, then one per act 2 and 3: EVENT.TEZCATARA...). Their choices are relics,
// already covered by Relic WR, so the Events tab leaves them out.
const ANCIENT_EVENT_LIST = ["NEOW", ...GAME_DATA.ancients.map((name) => name.toUpperCase())]
  .map((name) => `'EVENT.${sqlId(name)}'`)
  .join(", ");

// "profile_id|username" of the site profile that owns a Steam id, or "|" when no one does.
const SITE_PROFILE = (steamRef) => `COALESCE((
  SELECT p.profile_id || '|' || p.username FROM profiles p
  WHERE p.steam_id = ${steamRef} ORDER BY p.profile_id LIMIT 1), '|')`;

const TABS = {
  overview: {
    title: "Overview",
    hidden: true,
    sql: `
      SELECT COUNT(*) AS runs,
             COALESCE(SUM(r.win), 0) AS wins,
             COALESCE(ROUND(100.0 * SUM(r.win) / NULLIF(COUNT(*), 0), 1), 0) AS win_pct,
             COALESCE(ROUND(AVG(r.run_time) / 60.0, 1), 0) AS avg_minutes,
             -- How many abandons the other filters match, whether or not they are counted, so the
             -- Abandoned card shows the number either way.
             (SELECT COUNT(*) FROM runs r
              WHERE r.abandoned = 1 AND ${filterFor("r", { abandons: false })} AND ${PROFILE_FILTER}) AS abandoned
      FROM runs r
      WHERE ${BASE}`,
  },

  // One tab, two tables: characters, then ascensions below it (heading: the title over each table).
  characters: {
    title: "Characters/Asc",
    heading: "Characters",
    below: ["ascensions"],
    sql: `
      SELECT r.character,
             COUNT(*) AS runs,
             SUM(r.win) AS wins,
             ROUND(100.0 * SUM(r.win) / COUNT(*), 1) AS win_pct,
             -- Highest ascension actually won; losses and abandoned runs at a high level don't count.
             MAX(CASE WHEN r.win = 1 THEN r.ascension END) AS max_ascension
      FROM runs r
      WHERE ${BASE}
      GROUP BY r.character
      HAVING runs >= @min
      ORDER BY ${CHARACTER_ORDER}, runs DESC`,
  },

  // Shown under Characters on the Characters/Asc tab, not as a tab of its own.
  ascensions: {
    title: "Ascensions",
    hidden: true,
    sql: `
      SELECT r.ascension,
             COUNT(*) AS runs,
             SUM(r.win) AS wins,
             ROUND(100.0 * SUM(r.win) / COUNT(*), 1) AS win_pct
      FROM runs r
      WHERE ${BASE}
      GROUP BY r.ascension
      HAVING runs >= @min
      ORDER BY r.ascension`,
  },

  // One tab, two tables: card win rate, then card pick rate below it.
  card_win_rate: {
    title: "Card WR & PR",
    heading: "Card WR",
    below: ["card_pick_rate"],
    // A run counts once per card, no matter how many copies were in the final deck.
    // floor_added > 1 leaves out the starting deck.
    sql: `
      SELECT card,
             COUNT(*) AS runs,
             SUM(win) AS wins,
             ROUND(100.0 * SUM(win) / COUNT(*), 1) AS win_pct
      FROM (
        SELECT DISTINCT c.run_id, c.card_id AS card, r.win
        FROM run_cards c
        JOIN runs r ON r.run_id = c.run_id
        WHERE c.floor_added > 1 AND ${BASE}
      )
      GROUP BY card
      HAVING runs >= @min
      ORDER BY win_pct DESC, runs DESC`,
  },

  // Groups of 2, 3 or 4 picked cards that shared a final deck, best and worst by run win rate. The SQL
  // only lists each run's picked cards (starting deck left out, like Card WR); lib/synergies.js finds the
  // groups. @size: cards per group (2, the default, 3 or 4). Min sample raises the runs a group needs.
  card_synergies: {
    title: "Card Synergies",
    kind: "synergies",
    options: ["size", "min"],
    sql: `
      SELECT DISTINCT c.run_id, c.card_id AS card, r.win
      FROM run_cards c
      JOIN runs r ON r.run_id = c.run_id
      WHERE c.floor_added > 1 AND ${BASE}`,
    post: (rows, options) => cardSynergies(rows, options, CARD_INFO),
  },

  // Upgrades: for each card in final decks, how often it ended upgraded, the run win rate with and without
  // an upgraded copy, and the difference (upgrade_gain). Starting cards count here (should Bash be
  // upgraded?). A card needs @min runs (at least 5) both upgraded and not. lib/upgrades.js works out the
  // gain and the order: surest big gains first, so a few lucky runs don't top the list.
  upgrades: {
    title: "Upgrades",
    kind: "upgrades",
    sql: `
      WITH per_run AS (
        SELECT c.run_id, c.card_id AS card, MAX(c.upgrade > 0) AS upgraded, r.win
        FROM run_cards c
        JOIN runs r ON r.run_id = c.run_id
        WHERE ${BASE}
        GROUP BY c.run_id, c.card_id
      )
      SELECT card,
             COUNT(*) AS runs,
             SUM(upgraded) AS upgraded_runs,
             SUM(CASE WHEN upgraded = 1 THEN win ELSE 0 END) AS upgraded_wins,
             SUM(CASE WHEN upgraded = 0 THEN win ELSE 0 END) AS base_wins
      FROM per_run
      GROUP BY card
      HAVING SUM(upgraded) >= MAX(@min, 5) AND COUNT(*) - SUM(upgraded) >= MAX(@min, 5)`,
    post: (rows) => upgradeGains(rows),
  },

  // Shown under Card WR on the "Card WR & PR" tab, not as a tab of its own.
  card_pick_rate: {
    title: "Card pick rate",
    hidden: true,
    // Only combat rewards (monster / elite / boss), not shop stock. With an area chosen, only the
    // rewards offered inside that area (card_choices.act, like fights).
    sql: `
      SELECT cc.card_id AS card,
             COUNT(*) AS offered,
             SUM(cc.picked) AS picked,
             ROUND(100.0 * SUM(cc.picked) / COUNT(*), 1) AS pick_pct
      FROM card_choices cc
      JOIN runs r ON r.run_id = cc.run_id
      WHERE cc.source IN ('monster', 'elite', 'boss') AND ${BASE} AND ${inArea("cc")}
      GROUP BY cc.card_id
      HAVING offered >= @min
      ORDER BY pick_pct DESC, offered DESC`,
  },

  relic_win_rate: {
    title: "Relic WR",
    sql: `
      SELECT relic,
             COUNT(*) AS runs,
             SUM(win) AS wins,
             ROUND(100.0 * SUM(win) / COUNT(*), 1) AS win_pct
      FROM (
        SELECT DISTINCT x.run_id, x.relic_id AS relic, r.win
        FROM run_relics x
        JOIN runs r ON r.run_id = x.run_id
        WHERE x.relic_id NOT IN (${STARTING_RELIC_LIST}) AND ${BASE}
          AND (@source IS NULL OR x.origin = @source
               OR (@source = 'ANCIENT' AND substr(x.origin, 1, 8) = 'ANCIENT_')
               -- every relic that didn't come from Neow or an Ancient (shops, chests, fights, events...)
               OR (@source = 'NOT_ANCIENT' AND COALESCE(x.origin, '') <> 'NEOW'
                   AND substr(COALESCE(x.origin, ''), 1, 8) <> 'ANCIENT_'))
      )
      GROUP BY relic
      HAVING runs >= @min
      ORDER BY win_pct DESC, runs DESC`,
  },

  // One tab, two tables: areas, then combat types (Normal / Elite / Boss) below it.
  areas: {
    title: "Area & Combat Type",
    heading: "Areas",
    below: ["fight_types"],
    // How often each area is beaten. A run enters an area when it has rooms there. It clears it by
    // entering the next act, or by winning (the last act has no next one). So Overgrowth and
    // Underdocks (both act 1) each lead on to Hive, and the route a run took doesn't matter.
    sql: `
      SELECT ${AREA_NAME("t.area")} AS area,
             COUNT(*) AS entered,
             SUM(cleared) AS cleared,
             COUNT(*) - SUM(cleared) AS failed,
             ROUND(100.0 * SUM(cleared) / COUNT(*), 1) AS clear_pct
      FROM (
        SELECT a.area, a.act,
               CASE WHEN r.win = 1 OR EXISTS (
                 SELECT 1 FROM run_acts n WHERE n.run_id = a.run_id AND n.act = a.act + 1
               ) THEN 1 ELSE 0 END AS cleared
        FROM run_acts a
        JOIN runs r ON r.run_id = a.run_id
        WHERE ${BASE}
      ) t
      GROUP BY t.act, t.area
      HAVING entered >= @min
      ORDER BY t.act, t.area`,
  },

  // Shown under Areas on the "Area & Combat Type" tab, not as a tab of its own.
  fight_types: {
    title: "Normal / Elite / Boss",
    hidden: true,
    // Win % last, so its bar lines up with the Clear % bar in the Areas table above.
    sql: `
      SELECT f.type,
             COUNT(*) AS fights,
             SUM(1 - ${LOST("f", "r")}) AS won,
             ROUND(AVG(f.damage), 1) AS avg_damage_taken,
             ROUND(AVG(f.turns), 1) AS avg_turns,
             ROUND(100.0 * SUM(1 - ${LOST("f", "r")}) / COUNT(*), 1) AS win_pct
      FROM fights f
      JOIN runs r ON r.run_id = f.run_id
      WHERE ${BASE} AND ${inArea("f")}
      GROUP BY f.type
      HAVING fights >= @min
      ORDER BY CASE f.type WHEN 'monster' THEN 1 WHEN 'elite' THEN 2 ELSE 3 END`,
  },

  encounters: {
    title: "Enemies",
    sql: `
      SELECT f.encounter_id AS encounter,
             f.type,
             COUNT(*) AS fights,
             SUM(${LOST("f", "r")}) AS deaths,
             ROUND(100.0 * SUM(1 - ${LOST("f", "r")}) / COUNT(*), 1) AS win_pct,
             ROUND(AVG(f.damage), 1) AS avg_damage_taken,
             ROUND(AVG(f.turns), 1) AS avg_turns
      FROM fights f
      JOIN runs r ON r.run_id = f.run_id
      WHERE ${BASE} AND ${inArea("f")}
      GROUP BY f.encounter_id, f.type
      HAVING fights >= @min
      ORDER BY fights DESC, avg_damage_taken DESC`,
  },

  // One row per event and choice, each carrying its event's totals too; the page groups them into an
  // event list that opens to show the choices (renderEvents in app.js).
  // Event: run win rate of runs that met it at least once. Choice: run win rate per visit where that
  // choice (or chain of choices, "A > B") was made. Min sample applies to the event; every choice of a
  // shown event is listed, so the breakdown adds up.
  // Not called "events": ad and tracker blockers block addresses that look like analytics (the old
  // /api/stats/events was), and the tab then fails with "Can't reach the server". Stats are served from
  // /api/table/ now, but keep tracker-like words ("event", "track", "pageview"...) out of these ids anyway.
  choices: {
    title: "Events",
    kind: "events",
    sql: `
      WITH visits AS (
        SELECT e.run_id, e.event_id AS event, e.choice, r.win
        FROM events e
        JOIN runs r ON r.run_id = e.run_id
        WHERE e.event_id IS NOT NULL AND e.event_id NOT IN (${ANCIENT_EVENT_LIST}) AND ${BASE} AND ${inArea("e")}
      ),
      totals AS (
        SELECT event, COUNT(*) AS seen, SUM(win) AS run_wins
        FROM (SELECT DISTINCT run_id, event, win FROM visits)
        GROUP BY event
        HAVING seen >= @min
      )
      SELECT t.event,
             t.seen,
             t.run_wins,
             ROUND(100.0 * t.run_wins / t.seen, 1) AS run_win_pct,
             v.choice,
             COUNT(*) AS times,
             SUM(v.win) AS wins,
             ROUND(100.0 * SUM(v.win) / COUNT(*), 1) AS win_pct
      FROM visits v
      JOIN totals t ON t.event = v.event
      GROUP BY t.event, v.choice
      ORDER BY t.seen DESC, t.event, times DESC`,
  },

  // For events that enchant a card: which card got which enchantment, after each choice, and the run
  // win rate when it did. Loaded by the Events tab (not a tab of its own).
  choice_cards: {
    title: "Event enchantments",
    hidden: true,
    sql: `
      SELECT e.event_id AS event,
             e.choice,
             x.enchantment,
             x.card_id AS card,
             COUNT(*) AS times,
             SUM(r.win) AS wins,
             ROUND(100.0 * SUM(r.win) / COUNT(*), 1) AS win_pct
      FROM run_enchants x
      JOIN events e ON e.run_id = x.run_id AND e.floor = x.floor
      JOIN runs r ON r.run_id = x.run_id
      WHERE e.event_id NOT IN (${ANCIENT_EVENT_LIST}) AND ${BASE} AND ${inArea("x")}
      GROUP BY e.event_id, e.choice, x.enchantment, x.card_id
      ORDER BY times DESC, wins DESC`,
  },

  recent_runs: {
    title: "Recent Runs",
    sql: `
      SELECT date(r.start_time, 'unixepoch', 'localtime') AS started, -- the day only, no time
             -- "id:name,id:name" for every profile that imported this run
             (SELECT group_concat(p.profile_id || ':' || p.username, ',')
              FROM profile_runs pr JOIN profiles p ON p.profile_id = pr.profile_id
              WHERE pr.run_id = r.run_id) AS player,
             r.character,
             -- Multiplayer: "steam_id|profile_id|username|character|wins|runs;..." per teammate, where
             -- wins/runs is this player's record with that teammate (any character or area; the
             -- ascension and patch filters apply).
             (SELECT group_concat(
                       t.player_id || '|' || ${SITE_PROFILE("t.player_id")} || '|' || COALESCE(t.character, '')
                       || '|' || (SELECT COALESCE(SUM(r2.win), 0) || '|' || COUNT(*)
                                  FROM runs r2
                                  JOIN run_players t2 ON t2.run_id = r2.run_id AND t2.player_id = t.player_id
                                  WHERE r2.player_id = r.player_id AND ${ABANDONS("r2")}
                                    AND (@ascension IS NULL OR r2.ascension = @ascension)
                                    AND (@patch IS NULL OR r2.build_id = @patch)),
                       ';')
              FROM run_players t
              WHERE t.run_id = r.run_id AND t.player_id <> r.player_id) AS teammates,
             r.ascension,
             -- An abandoned run counts as a loss everywhere, but is labelled as what it was.
             CASE WHEN r.abandoned = 1 THEN 'ABANDONED' WHEN r.win = 1 THEN 'WIN' ELSE 'LOSS' END AS result,
             -- Abandoned mid-fight: that fight; abandoned anywhere else: no killer.
             CASE WHEN r.abandoned = 1 AND r.killed_by NOT LIKE 'ENCOUNTER.%' THEN NULL ELSE r.killed_by END AS killed_by,
             ROUND(r.run_time / 60.0, 1) AS minutes,
             (SELECT COUNT(*) FROM fights f WHERE f.run_id = r.run_id) AS fights,
             -- Not shown as a column: the page uses it for the Details button (run page).
             r.run_id
      FROM runs r
      WHERE ${FILTER} AND ${PROFILE_FILTER}
      ORDER BY r.start_time DESC
      LIMIT 100`,
  },

  teammates: {
    title: "Teammates",
    // Everyone played with in multiplayer runs, and the win rate of those runs. Always multiplayer,
    // whatever the Mode filter says (solo runs have no teammates). @character is your character.
    sql: `
      SELECT t.player_id || '|' || ${SITE_PROFILE("t.player_id")} AS teammate,
             group_concat(DISTINCT t.character) AS played_as,
             COUNT(*) AS runs,
             SUM(r.win) AS wins,
             ROUND(100.0 * SUM(r.win) / COUNT(*), 1) AS win_pct,
             datetime(MAX(r.start_time), 'unixepoch', 'localtime') AS last_played
      FROM run_players t
      JOIN runs r ON r.run_id = t.run_id
      WHERE t.player_id <> r.player_id
        AND ${filterFor("r", { mode: false })} AND ${PROFILE_FILTER}
      GROUP BY t.player_id
      HAVING runs >= @min
      ORDER BY runs DESC, win_pct DESC`,
  },

  // Cards and relics in tiers S to F (lib/tiers.js). Counted like Card WR and Relic WR (a run once per
  // card or relic, starting deck, starting relics and curses left out). Every filter applies; Min sample hides
  // rarer ones.
  tier_list: {
    title: "Tier List",
    kind: "tiers",
    sql: `
      WITH kept AS (
        SELECT r.run_id, r.win FROM runs r WHERE ${BASE}
      )
      SELECT 'card' AS kind, card AS id, COUNT(*) AS runs, SUM(win) AS wins
      FROM (
        SELECT DISTINCT c.run_id, c.card_id AS card, k.win
        FROM run_cards c JOIN kept k ON k.run_id = c.run_id
        WHERE c.floor_added > 1 AND c.card_id NOT IN (${CURSE_LIST})
      )
      GROUP BY card
      HAVING COUNT(*) >= @min
      UNION ALL
      SELECT 'relic', relic, COUNT(*), SUM(win)
      FROM (
        SELECT DISTINCT x.run_id, x.relic_id AS relic, k.win
        FROM run_relics x JOIN kept k ON k.run_id = x.run_id
        WHERE x.relic_id NOT IN (${STARTING_RELIC_LIST})
      )
      GROUP BY relic
      HAVING COUNT(*) >= @min`,
    post: (rows) => tierList(rows),
  },

  trends: {
    title: "Trends",
    kind: "trends", // drawn as a line chart by public/trends.js instead of a table
    // One row per run, oldest first. The page works out the win rate over time.
    sql: `
      SELECT r.start_time, r.character, r.win
      FROM runs r
      WHERE ${BASE}
      ORDER BY COALESCE(r.start_time, 0), r.run_id
      LIMIT 20000`,
  },
};

// Runs one named query. Only the parameters that query actually uses are bound.
// A statistic may also have `post(rows, options)`: JavaScript that turns the SQL's rows into the table
// (for work SQL can't do cheaply, like Card Synergies), and `options`: parameters only post uses.
async function runQuery(db, id, raw = {}) {
  const t = TABS[id];
  if (!t) return null;
  const names = [...new Set([...t.sql.matchAll(/@(\w+)/g)].map((m) => m[1]))];
  const params = {};
  const defaults = { min: 1, mode: "solo", size: 2 };
  for (const n of names) params[n] = raw[n] ?? defaults[n] ?? null;
  const rows = rowsToObjects(await db.execute({ sql: t.sql, args: params }));
  if (!t.post) return rows;
  const options = Object.fromEntries((t.options || []).map((n) => [n, raw[n] ?? defaults[n] ?? null]));
  return t.post(rows, options);
}

module.exports = { TABS, runQuery };
