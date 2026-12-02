"use strict";

const $ = (id) => document.getElementById(id);

// ---------- state ----------
const state = {
  tabs: [],
  tab: "characters",
  me: null, // signed-in profile {id, username} or null
  view: { scope: "global", profile: null }, // whose runs are shown
  page: "stats", // "stats" or "achievements" (the signed-in player's badges)
  characters: [], // character ids available in the current view
  accountMode: "login",
  importing: false,
  loadId: 0, // guards against out-of-order responses
  dataVersion: 0, // set after an import; sent as ?v= so cached statistics are skipped
  lastRefresh: 0,
};

const COLUMN_LABELS = {
  win_pct: "Win %",
  clear_pct: "Clear %",
  pick_pct: "Pick %",
  run_win_pct: "Run win %",
  avg_damage_taken: "Avg damage",
  avg_turns: "Avg turns",
  max_ascension: "Highest win",
  killed_by: "Killed by",
  fights: "Fights",
  run_wins: "Run wins",
  teammates: "Played with (your WR together)",
  played_as: "Played as",
  last_played: "Last played",
  vs_alone: "vs cards alone",
  upgraded_rate: "Upgraded",
  base_win_pct: "Win % not upgraded",
  upgraded_win_pct: "Win % upgraded",
  upgrade_gain: "Upgrade gain",
};

// Hover text for column headers whose meaning isn't obvious from the name.
const COLUMN_HINTS = {
  vs_alone:
    "How much better (+) or worse (−) these cards do together than apart. It's this group's win rate minus " +
    "the average win rate of each card on its own, in percentage points. Example: the cards win 59% of runs " +
    "on their own and 100% together, so +41.",
};

// Game content (characters, areas, Ancients, co-op cards...) lives in game-data.js, loaded before this file.

// Cards that only exist in multiplayer (they help or target a teammate). Shown with a "Co-op" tag.
const COOP_CARDS = new Set(GAME_DATA.coopCards.map((id) => `CARD.${id}`));

// Tabs whose default order is alphabetical, and the column they sort by.
const ALPHABETICAL_TABS = {
  card_win_rate: "card",
  card_pick_rate: "card",
  relic_win_rate: "relic",
  encounters: "encounter",
};

// Columns that get a dropdown filter above the table.
// (Character is left out: the logo row at the top already filters every tab.)
// Only columns with a handful of values get a dropdown. Name columns (card, relic, enemy, event...)
// are left to the search box, where a dropdown with hundreds of entries would just repeat it.
const FILTERABLE = new Set(["ascension", "type", "result", "source", "rarity", "color"]);

// Logo banners in public/img/characters, as [width, height] in CSS pixels (see game-data.js).
const CHARACTER_LOGOS = Object.fromEntries(
  GAME_DATA.characters.map((c) => [characterSlug(c.id), c.logo]),
);

// Flame icons for ascension levels 0 to the max (public/img/ascension/<level>.png, 31x46 source),
// drawn at [width, height] CSS pixels. Other levels fall back to plain text.
const ASCENSION_MAX = GAME_DATA.maxAscension;
const ASCENSION_SIZE = [23, 34];

// Fight-type icons (public/img/fights/<kind>.png) shown beside the text in "type" columns.
// Fights are stored as monster / elite / boss ("regular combat" is kept for older labels).
const FIGHT_ICONS = {
  monster: ["normal", 28, 28],
  "regular combat": ["normal", 28, 28],
  elite: ["elite", 40, 34],
  boss: ["boss", 38, 43],
};

// Each character's colour (game-data.js), used to tint the overview cards while filtering by them.
const CHARACTER_COLORS = Object.fromEntries(
  GAME_DATA.characters.map((c) => [characterSlug(c.id), c.color]),
);

// The filter-row logos are drawn smaller so all characters fit on one line.
const PICKER_SCALE = 0.7;

// Characters always appear in game-data.js order wherever they are listed.
// characterSlug() comes from game-data.js.
const CHARACTER_ORDER = GAME_DATA.characters.map((c) => characterSlug(c.id));

function characterRank(value) {
  const rank = CHARACTER_ORDER.indexOf(characterSlug(value));
  return rank === -1 ? CHARACTER_ORDER.length : rank;
}

// Fixed order first; characters we don't know about follow alphabetically.
function sortCharacters(values) {
  return [...values].sort(
    (a, b) =>
      characterRank(a) - characterRank(b) || String(a).localeCompare(String(b)),
  );
}

// ---------- helpers ----------
async function api(path, opts = {}) {
  const headers = { ...(opts.headers || {}) };
  if (opts.body !== undefined) headers["Content-Type"] ||= "application/json";
  let response;
  try {
    response = await fetch(path, { ...opts, headers });
  } catch {
    // Also what an ad or tracker blocker that stopped the request looks like.
    throw new Error("Can't reach the server. Check your connection, or whether an ad blocker is blocking this site.");
  }
  let body = null;
  try {
    body = await response.json();
  } catch {
    /* non-JSON error page */
  }
  if (!response.ok) {
    throw new Error(
      body?.error || `Request failed (${response.status} ${response.statusText})`,
    );
  }
  return body;
}

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key === "class") node.className = value;
    else if (key === "text") node.textContent = value;
    else if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value);
  }
  node.append(...children.filter((child) => child != null));
  return node;
}

function titleCase(text) {
  return text
    .toLowerCase()
    .split("_")
    .filter(Boolean)
    .map((word) => word[0].toUpperCase() + word.slice(1))
    .join(" ");
}

// "CHARACTER.THE_REGENT" -> "The Regent", "GOLDEN_PEARL.title > X.title" -> "Golden Pearl > X"
function pretty(value) {
  if (typeof value !== "string") return value;
  return value
    .split(" > ")
    .map((part) => {
      const match =
        part.match(/^[A-Z]+\.([A-Z0-9_]+)$/) ||
        part.match(/^([A-Z0-9_]+)\.title$/);
      return match ? titleCase(match[1]) : part;
    })
    .join(" > ");
}

// An <img> for a known character id (e.g. "CHARACTER.THE_SILENT"), else null.
function characterLogo(value, scale = 1) {
  if (typeof value !== "string") return null;
  const slug = characterSlug(value);
  const size = Object.hasOwn(CHARACTER_LOGOS, slug) ? CHARACTER_LOGOS[slug] : null;
  if (!size) return null;
  return el("img", {
    class: "char-logo",
    width: Math.round(size[0] * scale),
    height: Math.round(size[1] * scale),
    src: `img/characters/${slug}.png`,
    alt: pretty(value),
    title: pretty(value),
    loading: "lazy",
  });
}

// Icon plus the usual text, so the type is still readable and searchable. Null for other values.
// Relic icon + name. Icons come from the Slay the Spire wiki, saved as img/relics/<id>.png
// (RELIC.BURNING_BLOOD -> burning_blood.png). A relic without an icon just shows its name.
function relicCell(value) {
  const match = typeof value === "string" && value.match(/^RELIC\.([A-Z0-9_]+)$/);
  if (!match) return null;
  const cell = iconCell(`img/relics/${match[1].toLowerCase()}.png`, value, "relic");
  cell.dataset.relic = value; // the popup (setupCardPreview) looks the description up by this id
  // An Ancient's relic also shows that Ancient's icon (img/ancients/neow.png..., from
  // `npm run update:ancient-icons`) after its name.
  loadRelicInfo().then((info) => {
    const ancient = info[value]?.[2];
    if (!ancient || !/^[A-Za-z]+$/.test(ancient)) return;
    const img = el("img", {
      class: "ancient-icon",
      src: `img/ancients/${ancient.toLowerCase()}.png`,
      alt: ancient,
      "data-ancient": ancient, // hovering it shows the Ancient's name (setupCardPreview)
      width: 26,
      height: 26,
      loading: "lazy",
    });
    img.addEventListener("error", () => img.remove(), { once: true });
    cell.append(img);
  });
  return cell;
}

// Relic rarity, description text and the Ancient that offers it, from the wiki (public/relic-info.json,
// rebuilt with `npm run update:relics`): { "RELIC.BURNING_BLOOD": ["Starter", "At the end of combat, heal 6 HP."],
// "RELIC.NEOWS_BONES": ["Ancient", "Upon pickup, ...", "Neow"] }.
let relicInfo = null;
function loadRelicInfo() {
  relicInfo ||= fetch("relic-info.json?v=2")
    .then((res) => (res.ok ? res.json() : {}))
    .catch(() => ({}));
  return relicInfo;
}

// Enemy animations: the file in img/monsters/anim/ for each enemy picture in img/monsters/, from the
// wiki (public/enemy-anims.json, rebuilt with `npm run update:enemy-animations`): { "nibbits": "nibbit.webp" }
let enemyAnims = null;
function loadEnemyAnims() {
  enemyAnims ||= fetch("enemy-anims.json?v=1")
    .then((res) => (res.ok ? res.json() : {}))
    .catch(() => ({}));
  return enemyAnims;
}

// Event name, acts, description, flavour text and picture, from the wiki (public/event-info.json,
// rebuilt with `npm run update:events`):
//   { "EVENT.BRAIN_LEECH": ["Brain Leech", "Overgrowth, Underdocks, Hive", "You contract...", "*thunk*...", "brain_leech.png"] }
// Pictures are img/events/small/<file> in tables and img/events/<file> in the popup.
let eventInfo = null;
function loadEventInfo() {
  eventInfo ||= fetch("event-info.json?v=2")
    .then((res) => (res.ok ? res.json() : {}))
    .catch(() => ({}));
  return eventInfo;
}

// An event's small picture + name, with the wiki popup on hover (setupCardPreview). info is the loaded
// event-info.json; an event it doesn't know shows just its name.
function eventCell(id, info, name = pretty(id)) {
  const picture = info?.[id]?.[4];
  const img = picture
    ? el("img", { class: "event-thumb", src: `img/events/small/${picture}`, alt: "", width: 40, loading: "lazy" })
    : null;
  img?.addEventListener("error", () => img.remove(), { once: true });
  const cell = el("span", { class: "icon-cell" }, img, el("span", { text: name }));
  if (info?.[id]) cell.dataset.event = id;
  return cell;
}

// Area thumbnail + name (public/img/areas/<id>.png, shrunk from the wiki's area pictures). The Areas
// tab sends the display name ("Hive"), so it is matched back to the id in game-data.js; an area without a
// picture just shows its name.
function areaCell(value) {
  const area = GAME_DATA.areas.find((a) => a.name === value);
  if (!area) return null;
  const img = el("img", { class: "area-thumb", src: `img/areas/${area.id.toLowerCase()}.png`, alt: "", width: 64, height: 36, loading: "lazy" });
  img.addEventListener("error", () => img.remove(), { once: true });
  return el("span", { class: "icon-cell" }, img, el("span", { text: value }));
}

// Enemy picture + name. Pictures come from the area pages of the Slay the Spire wiki, saved per
// encounter without its strength suffix: ENCOUNTER.NIBBITS_WEAK -> img/monsters/nibbits.png.
function encounterCell(value, col) {
  const match = typeof value === "string" && value.match(/^ENCOUNTER\.([A-Z0-9_]+?)(?:_(?:NORMAL|WEAK|ELITE|BOSS))?$/);
  if (!match) return null;
  const cell = iconCell(`img/monsters/${match[1].toLowerCase()}.png`, value, col);
  cell.dataset.enemy = match[1].toLowerCase(); // hovering shows the enemy moving (setupCardPreview)
  if (/_WEAK$/.test(value)) cell.title = "Weak: easier pool of regular fights, early in an act";
  else if (/_NORMAL$/.test(value)) cell.title = "Normal: harder pool of regular fights, later in an act";
  return cell;
}

// Card picture + name, from the wiki card list: CARD.BASH -> img/cards/bash.png.
function cardCell(value) {
  const match = typeof value === "string" && value.match(/^CARD\.([A-Z0-9_]+)$/);
  if (!match) return null;
  const cell = iconCell(`img/cards/${match[1].toLowerCase()}.png`, value, "card", "cell-icon card-thumb");
  if (COOP_CARDS.has(value))
    cell.append(el("span", { class: "coop-tag", text: "Co-op", title: "Multiplayer-only card" }));
  return cell;
}

// ---------- teammates ----------
// "steam_id|profile_id|username|character|wins|runs" (the last three only in Recent runs).
// profile_id and username are empty when the teammate has no profile on this site.
function parseTeammate(raw) {
  const [steam = "", profileId, username, character, wins, runs] = String(raw).split("|");
  return {
    steam,
    profile: Number(profileId) > 0 && username ? { id: Number(profileId), username } : null,
    character: character || null,
    wins: wins ? Number(wins) : 0,
    runs: runs ? Number(runs) : 0,
  };
}

// Steam display names fetched from the server (see lib/steam.js), by Steam id.
const steamNames = new Map();
const teammateName = (mate) =>
  mate.profile?.username || steamNames.get(mate.steam) || `Steam …${mate.steam.slice(-4)}`;

// Looks up the Steam names of teammates without a site profile, before a table that shows them is
// drawn. Best effort: on any failure the shortened Steam id is shown instead.
async function loadSteamNames(rows) {
  const ids = new Set();
  for (const row of rows) {
    for (const col of TEAMMATE_COLUMNS) {
      if (typeof row[col] !== "string") continue;
      for (const part of row[col].split(";")) {
        const mate = parseTeammate(part);
        if (!mate.profile && mate.steam && !steamNames.has(mate.steam)) ids.add(mate.steam);
      }
    }
  }
  // The server answers at most 25 ids per request, so larger tables are asked about in batches.
  const all = [...ids];
  const batches = [];
  for (let i = 0; i < all.length; i += STEAM_NAME_BATCH) batches.push(all.slice(i, i + STEAM_NAME_BATCH));
  await Promise.all(
    batches.map(async (batch) => {
      try {
        const found = await api(`/api/steam-names?ids=${batch.join(",")}`);
        for (const [id, name] of Object.entries(found)) steamNames.set(id, name);
      } catch {
        /* names are optional */
      }
    }),
  );
}
const STEAM_NAME_BATCH = 25; // matches MAX_IDS in lib/steam.js
const teammateWinPct = (mate) => (mate.runs ? Math.round((1000 * mate.wins) / mate.runs) / 10 : null);
// Plain text for searching and sorting: "alice (Silent, 50% of 2)".
function teammateText(mate) {
  const extra = [mate.character && pretty(mate.character), mate.runs && `${teammateWinPct(mate)}% of ${mate.runs}`];
  const details = extra.filter(Boolean).join(", ");
  return details ? `${teammateName(mate)} (${details})` : teammateName(mate);
}

// A teammate with a profile here links to their stats; anyone else to their Steam profile.
function teammateLink(mate) {
  if (mate.profile) {
    return el("button", {
      type: "button",
      class: "user-link",
      title: `View ${mate.profile.username}'s stats`,
      text: mate.profile.username,
      onclick: () => viewPlayer(mate.profile),
    });
  }
  return el("a", {
    class: "user-link",
    href: `https://steamcommunity.com/profiles/${encodeURIComponent(mate.steam)}`,
    target: "_blank",
    rel: "noopener noreferrer",
    title: `Steam id ${mate.steam} (no profile on this site)`,
    text: teammateName(mate),
  });
}

function appendTeammates(row, td) {
  for (const mate of row.mates || []) {
    const pct = teammateWinPct(mate);
    td.append(
      el(
        "span",
        { class: "mate" },
        mate.character ? characterLogo(mate.character, 0.55) : null,
        teammateLink(mate),
        pct === null
          ? null
          : el("span", {
              class: `mate-wr ${pct >= 50 ? "good" : "bad"}`,
              title: `Your record with ${teammateName(mate)}: ${mate.wins} wins in ${mate.runs} runs`,
              text: `${pct}% · ${mate.wins}/${mate.runs}`,
            }),
      ),
    );
  }
}

// "CHARACTER.SILENT,CHARACTER.DEFECT" -> a row of small logos.
function characterListCell(value) {
  if (typeof value !== "string" || !value) return null;
  const chars = sortCharacters(value.split(","));
  return el(
    "span",
    { class: "char-list" },
    ...chars.map((c) => characterLogo(c, 0.6) || el("span", { text: pretty(c) })),
  );
}

// Hovering a card (picture or name) in a table shows it full size beside the pointer so its text can
// be read. Large pictures are img/cards-large/<id>.webp, the small ones' bigger siblings.
function setupCardPreview() {
  const preview = el("div", { class: "card-preview", hidden: "" }, el("img", { alt: "", width: 240 }));
  // Relics have no big picture like cards do, so the popup is a small text card: icon, name, rarity,
  // and what the relic does.
  const relicImg = el("img", { alt: "", width: 48, height: 48 });
  const relicName = el("strong");
  const relicRarity = el("span", { class: "relic-rarity" });
  const relicText = el("p");
  const relicPreview = el(
    "div",
    { class: "relic-preview", hidden: "" },
    el("div", { class: "relic-preview-head" }, relicImg, el("div", {}, relicName, relicRarity)),
    relicText,
  );
  // Events: the wiki picture, name, acts, what happens, and the game's own text in italics.
  const eventImg = el("img", { alt: "", width: 160 });
  const eventName = el("strong");
  const eventActs = el("span", { class: "relic-rarity" });
  const eventText = el("p");
  const eventFlavor = el("p", { class: "event-flavor" });
  const eventPreview = el(
    "div",
    { class: "relic-preview event-preview", hidden: "" },
    eventImg,
    el("div", {}, eventName, eventActs),
    eventText,
    eventFlavor,
  );
  // Enemies: the wiki's idle animation, bigger than the table icon, with the enemy's name under it.
  const enemyImg = el("img", { alt: "" });
  const enemyName = el("strong");
  const enemyPreview = el("div", { class: "relic-preview enemy-preview", hidden: "" }, enemyImg, enemyName);
  document.body.append(preview, relicPreview, eventPreview, enemyPreview);
  const big = preview.firstChild;
  let current = null;

  // Next to the hovered cell (right if it fits, else left), never off the window edges.
  const placeBeside = (popup, cell, fallbackW, fallbackH) => {
    const rect = cell.getBoundingClientRect();
    const w = popup.offsetWidth || fallbackW;
    const h = popup.offsetHeight || fallbackH;
    let left = rect.right + 16;
    if (left + w > window.innerWidth - 8) left = Math.max(8, rect.left - w - 8);
    const top = Math.min(Math.max(8, rect.top + rect.height / 2 - h / 2), window.innerHeight - h - 8);
    popup.style.setProperty("left", `${left}px`);
    popup.style.setProperty("top", `${top}px`);
  };
  const place = (cell) => placeBeside(preview, cell, 240, 300);
  const hide = () => {
    current = null;
    preview.hidden = true;
    relicPreview.hidden = true;
    eventPreview.hidden = true;
    enemyPreview.hidden = true;
  };
  const cardCellOf = (node) => {
    const cell = node instanceof Element ? node.closest(".icon-cell") : null;
    return cell?.querySelector(".card-thumb") ? cell : null;
  };
  const relicCellOf = (node) => (node instanceof Element ? node.closest(".icon-cell[data-relic]") : null);
  const eventCellOf = (node) => (node instanceof Element ? node.closest("[data-event]") : null);

  // Hovering something the wiki has nothing on: the "?" cursor marks it (style.css, .no-info).
  const markMissing = (cell) => {
    cell.classList.add("no-info");
    cell.title ||= "No description on the wiki";
  };

  const showEvent = async (cell) => {
    const [name, acts, description, flavor, picture] = (await loadEventInfo())[cell.dataset.event] || [];
    if (!name) markMissing(cell);
    if (current !== cell || !name) return; // the pointer moved on, or the wiki has nothing on it
    eventImg.hidden = !picture;
    if (picture) eventImg.src = `img/events/${picture}`;
    // Plain text only: wiki text is never put in as HTML.
    eventName.textContent = name;
    eventActs.textContent = acts ? `Act: ${acts}` : "";
    eventText.textContent = description || "";
    eventFlavor.textContent = flavor || "";
    eventFlavor.hidden = !flavor;
    eventPreview.hidden = false;
    placeBeside(eventPreview, cell, 300, 380);
    // The picture may load after the popup is placed and make it taller.
    eventImg.onload = () => current === cell && placeBeside(eventPreview, cell, 300, 380);
  };

  const showRelic = async (cell) => {
    const id = cell.dataset.relic;
    const [rarity, description] = (await loadRelicInfo())[id] || [];
    if (!description) markMissing(cell); // no wiki text for this relic (e.g. the Fake Merchant's): no popup
    if (current !== cell || !description) return; // or the pointer moved on while the data loaded
    const icon = cell.querySelector("img.cell-icon");
    relicImg.hidden = !icon;
    if (icon) relicImg.src = icon.getAttribute("src");
    relicName.textContent = pretty(id);
    relicRarity.textContent = rarity;
    relicText.textContent = description; // plain text only: wiki text is never put in as HTML
    relicText.hidden = false;
    relicPreview.classList.remove("name-only");
    relicPreview.hidden = false;
    placeBeside(relicPreview, cell, 280, 120);
  };

  // The Ancient icon after an Ancient's relic: the same small popup, with the Ancient's name.
  const showAncient = (icon) => {
    relicImg.hidden = false;
    relicImg.src = icon.getAttribute("src");
    relicName.textContent = icon.dataset.ancient;
    relicRarity.textContent = "Ancient";
    relicText.hidden = true;
    relicPreview.classList.add("name-only");
    relicPreview.hidden = false;
    placeBeside(relicPreview, icon, 200, 70);
  };

  // Shown once the picture has loaded. An enemy without an animation shows its table picture enlarged.
  const showEnemy = async (cell) => {
    const file = (await loadEnemyAnims())[cell.dataset.enemy];
    if (current !== cell) return;
    const still = `img/monsters/${cell.dataset.enemy}.png`;
    enemyName.textContent = cell.dataset.enemyName || cell.textContent.trim();
    enemyImg.classList.toggle("enlarged", !file);
    enemyImg.onload = () => {
      if (current !== cell) return;
      enemyPreview.hidden = false;
      placeBeside(enemyPreview, cell, 210, 230);
    };
    // A missing animation file falls back to the enlarged picture; a missing picture means no popup.
    enemyImg.onerror = () => {
      if (current !== cell) return;
      if (enemyImg.getAttribute("src") === still) return hide();
      enemyImg.classList.add("enlarged");
      enemyImg.src = still;
    };
    enemyImg.src = file ? `img/monsters/anim/${file}` : still;
    if (enemyImg.complete && enemyImg.naturalWidth) enemyImg.onload();
  };

  document.addEventListener("mouseover", (event) => {
    const enemy = event.target instanceof Element ? event.target.closest("[data-enemy]") : null;
    if (enemy) {
      if (enemy === current) return;
      hide();
      current = enemy;
      return showEnemy(enemy);
    }
    const ancient = event.target instanceof Element ? event.target.closest("img[data-ancient]") : null;
    if (ancient) {
      if (ancient === current) return;
      hide();
      current = ancient;
      return showAncient(ancient);
    }
    const eventCell = eventCellOf(event.target);
    if (eventCell) {
      if (eventCell === current) return;
      hide();
      current = eventCell;
      return showEvent(eventCell);
    }
    const relic = relicCellOf(event.target);
    if (relic) {
      if (relic === current) return;
      hide();
      current = relic;
      return showRelic(relic);
    }
    const cell = cardCellOf(event.target);
    if (!cell) return hide();
    if (cell === current) return;
    relicPreview.hidden = true;
    current = cell;
    const small = cell.querySelector(".card-thumb").getAttribute("src");
    big.onload = () => current === cell && ((preview.hidden = false), place(cell));
    big.onerror = hide;
    big.src = small.replace("img/cards/", "img/cards-large/").replace(/\.png$/, ".webp");
    if (big.complete && big.naturalWidth) big.onload();
  });
  document.addEventListener("mouseleave", hide);
  // Any scroll, of the page or of a box inside it (a table, the run page), moves the cell away.
  document.addEventListener("scroll", hide, { passive: true, capture: true });
  window.addEventListener("blur", hide);
}

// Small picture before the cell text; a missing picture just leaves the text.
function iconCell(src, value, col, cls = "cell-icon") {
  const img = el("img", { class: cls, src, alt: "", width: 32, height: 32, loading: "lazy" });
  img.addEventListener("error", () => img.remove(), { once: true });
  return el("span", { class: "icon-cell" }, img, el("span", { text: formatCell(value, col) }));
}

function fightTypeCell(value) {
  const info = typeof value === "string" ? FIGHT_ICONS[value.toLowerCase()] : null;
  if (!info) return null;
  const wrap = el("span", { class: "fight-type" });
  wrap.append(
    // Fixed-width slot so the text starts at the same spot whatever the icon width.
    el(
      "span",
      { class: "fight-icon-slot" },
      el("img", {
        class: "fight-icon",
        src: `img/fights/${info[0]}.png`,
        alt: "",
        width: info[1],
        height: info[2],
        loading: "lazy",
      }),
    ),
    el("span", { text: formatCell(value, "type") }),
  );
  return wrap;
}

function ascensionIcon(value) {
  if (!Number.isInteger(value) || value < 0 || value > ASCENSION_MAX)
    return null;
  return el("img", {
    class: "asc-icon",
    src: `img/ascension/${value}.png`,
    alt: `Ascension ${value}`,
    title: `Ascension ${value}`,
    width: ASCENSION_SIZE[0],
    height: ASCENSION_SIZE[1],
    loading: "lazy",
  });
}

// Row of clickable logo buttons (plus "All") that stands in for a dropdown.
// onChange receives the character id, or "" for All.
function createCharacterPicker(values, current, onChange) {
  const group = el("div", {
    class: "char-picker",
    role: "group",
    "aria-label": "Character",
  });
  const buttons = [];
  const select = (value) =>
    buttons.forEach((button) =>
      button.setAttribute("aria-pressed", String(button.dataset.value === value)),
    );
  const add = (value, content) => {
    const button = el(
      "button",
      {
        type: "button",
        "data-value": value,
        "aria-pressed": "false",
        title: value ? pretty(value) : "All characters",
      },
      content,
    );
    button.addEventListener("click", () => {
      select(value);
      onChange(value);
    });
    buttons.push(button);
    group.append(button);
  };
  add("", "All");
  for (const value of sortCharacters(values))
    add(value, characterLogo(value, PICKER_SCALE) || pretty(value));
  select(current);
  return group;
}

function renderCharacterPicker() {
  if (!state.characters.includes($("fChar").value)) $("fChar").value = "";
  $("charPicker").replaceChildren(
    createCharacterPicker(state.characters, $("fChar").value, (value) => {
      $("fChar").value = value;
      refreshStats();
    }),
  );
}

function columnLabel(name) {
  return COLUMN_LABELS[name] || titleCase(name);
}

const nf = new Intl.NumberFormat();
function formatCell(value, column) {
  if (value === null || value === undefined) return "";
  if (typeof value === "number") {
    if (/pct$/.test(column)) return `${value}%`;
    return Number.isInteger(value) ? nf.format(value) : String(value);
  }
  return pretty(String(value));
}

function setStatus(text, kind = "") {
  $("status").textContent = text;
  $("status").className = kind;
}

function debounce(fn, ms) {
  let timer;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), ms);
  };
}

// ---------- filters ----------
// Every filter: its name in the URL and the API, and the input that holds it. The URL hash, the
// stats requests, the empty-table message and Reset all read this one list.
const FILTER_INPUTS = {
  mode: "fMode", // "" = solo, "multi" or "all"
  character: "fChar",
  ascension: "fAsc",
  patch: "fPatch",
  area: "fArea",
  source: "fSource", // relic source, only used on Relic WR
  size: "fSize", // cards per group on Card Synergies ("" = 2)
  min: "fMin",
  abandoned: "fAbandoned", // "" = abandoned runs count as losses, "exclude" = left out (Abandoned card toggle)
};

// Multiplayer is per player: each teammate who imports a co-op run stores their own side of it, so
// the combined Everyone view would count it once per teammate, and "teammates" only means something for
// one player. The Mode filter and Teammates tab therefore only exist while viewing a profile.
const MULTIPLAYER_TABS = new Set(["teammates"]);
const multiplayerAllowed = () => state.view.scope === "profile";
// The Teammates tab also needs the Mode filter on Multiplayer or Solo + multiplayer.
const tabAllowed = (tab) => !MULTIPLAYER_TABS.has(tab.id) || (multiplayerAllowed() && Boolean($("fMode").value));
// If the open tab was hidden (scope or Mode changed), go to the first tab that is still shown.
function fixTab() {
  if (state.tab && state.tabs.some((tab) => tab.id === state.tab && !tabAllowed(tab))) {
    state.tab = state.tabs.find(tabAllowed)?.id;
    tableMemory.clear();
  }
}

// The filters that apply right now, empty ones left out.
// allCharacters: leave the character out (the Trends play-rate chart always compares them).
// tab: the tab the filters are for (the open one unless asked; a tab button prefetches its own).
function activeFilters({ allCharacters = false, tab = state.tab } = {}) {
  const active = {};
  for (const [name, id] of Object.entries(FILTER_INPUTS)) {
    const value = $(id).value;
    if (!value) continue;
    if (name === "character" && allCharacters) continue;
    if (name === "source" && tab !== "relic_win_rate") continue;
    if (name === "size" && tab !== "card_synergies") continue;
    // Everyone is always solo runs; the dropdown keeps its value for when a profile is viewed again.
    if (name === "mode" && !multiplayerAllowed()) continue;
    if (name === "min" && !(Number(value) > 1)) continue;
    active[name] = value;
  }
  return active;
}

// ---------- URL hash (shareable, survives reload) ----------
function viewToken() {
  const { scope, profile } = state.view;
  if (scope === "global") return "global";
  if (profile && (!state.me || profile.id !== state.me.id))
    return `${profile.id}:${profile.username}`;
  return "me";
}

function writeHash() {
  // Runs whenever filters change, so the side art follows the Area filter here too (style.css).
  document.body.dataset.area = $("fArea").value;
  // The overview cards take the picked character's colour (style.css, .cards.tinted).
  const charColor = CHARACTER_COLORS[characterSlug($("fChar").value)];
  $("overview").classList.toggle("tinted", Boolean(charColor));
  $("overview").style.setProperty("--char", charColor || "");
  if (state.page === "achievements") {
    const other = otherProfile(); // someone else's badges carry their id, like the stats view does
    return history.replaceState(null, "", `#view=achievements${other ? `:${other.id}:${other.username}` : ""}`);
  }
  const params = new URLSearchParams({ tab: state.tab, view: viewToken(), ...activeFilters() });
  if (trendsState.mode === "split") params.set("trend", "split");
  if (runPage.id) params.set("run", runPage.id); // an open run page (run.js)
  history.replaceState(null, "", `#${params}`);
}

function readHash() {
  const params = new URLSearchParams(location.hash.slice(1));
  const initial = { filters: {} };
  if (params.get("tab")) initial.tab = params.get("tab");
  if (initial.tab === "events") initial.tab = "choices"; // the Events tab's old id, in saved links
  if (initial.tab === "ascensions") initial.tab = "characters"; // now shown under Characters (Characters/Asc)
  if (initial.tab === "fight_types") initial.tab = "areas"; // now shown under Areas (Area & Combat Type)
  if (initial.tab === "card_pick_rate") initial.tab = "card_win_rate"; // now shown under Card WR (Card WR & PR)
  if (initial.tab === "killed_by") initial.tab = "encounters"; // Killed By was folded into Enemies (its Deaths column)
  if (params.get("trend") === "split") trendsState.mode = "split";
  if (params.get("run")) initial.run = params.get("run");
  const view = params.get("view") || "global";
  const other = view.match(/^(\d+):([\w-]{1,24})$/);
  if (other) {
    initial.view = {
      scope: "profile",
      profile: { id: Number(other[1]), username: other[2] },
    };
  } else if (view === "me") {
    initial.view = { scope: "me" };
  } else if (/^achievements(?::\d+:[\w-]{1,24})?$/.test(view)) {
    initial.page = "achievements";
    const who = view.match(/^achievements:(\d+):([\w-]{1,24})$/);
    if (who) initial.view = { scope: "profile", profile: { id: Number(who[1]), username: who[2] } };
  }
  for (const key of Object.keys(FILTER_INPUTS)) {
    if (params.get(key)) initial.filters[key] = params.get(key);
  }
  return initial;
}

// ---------- query building ----------
function scopeParams(params = new URLSearchParams()) {
  if (state.view.scope === "profile" && state.view.profile) {
    params.set("scope", "profile");
    params.set("profileId", state.view.profile.id);
  }
  if (state.dataVersion) params.set("v", state.dataVersion);
  return params;
}

function statsQuery(options) {
  return scopeParams(new URLSearchParams(activeFilters(options))).toString();
}

// Statistics answers, kept in memory for a short while so going back to a tab (or the overview cards,
// which every tab shares) doesn't ask the server again. The URL holds every filter and the data version
// (?v=, changed after an import or a delete), so a remembered answer is never for other data. Failures
// aren't kept. STATS_TTL matches the catch-up refresh when the browser tab comes back (wireEvents).
const STATS_TTL = 2 * 60 * 1000;
const statsMemory = new Map(); // url -> { promise, time }
function statsApi(url) {
  const now = Date.now();
  const hit = statsMemory.get(url);
  if (hit && now - hit.time < STATS_TTL) return hit.promise;
  if (statsMemory.size >= 60) {
    // Drop the oldest (Map keeps insertion order).
    for (const key of [...statsMemory.keys()].slice(0, 20)) statsMemory.delete(key);
  }
  const promise = api(url);
  statsMemory.set(url, { promise, time: now });
  promise.catch(() => statsMemory.get(url)?.promise === promise && statsMemory.delete(url));
  return promise;
}

// Every statistics request a tab makes (see renderView), so hovering its button can start them early.
function tabRequests(tab) {
  const query = statsQuery({ tab: tab.id });
  const urls = [`/api/table/${tab.id}?${query}`, ...(tab.below || []).map((other) => `/api/table/${other.id}?${query}`)];
  if (tab.kind === "events") urls.push(`/api/table/choice_cards?${query}`);
  if (tab.kind === "trends") {
    urls.push(`/api/table/card_win_rate?${query}`, `/api/table/relic_win_rate?${query}`);
    if ($("fChar").value) urls.push(`/api/table/${tab.id}?${statsQuery({ tab: tab.id, allCharacters: true })}`);
  }
  return urls;
}

function viewLabel() {
  const { scope, profile } = state.view;
  if (scope === "global") return "the combined database";
  return state.me && profile.id === state.me.id
    ? "your profile"
    : `${profile.username}'s profile`;
}

// ---------- table ----------
const collator = new Intl.Collator(undefined, {
  numeric: true,
  sensitivity: "base",
});

// What a cell sorts by, worked out once per cell: names by what is shown on screen ("Black Hole",
// not "CARD.BLACK_HOLE"), rarity in game order (Basic, Common, Uncommon, Rare, ...), numbers as numbers.
function sortKey(value, col) {
  if (value === null || value === undefined) return null;
  if (col === "rarity") return rarityRank(value);
  return typeof value === "number" ? value : pretty(String(value));
}

// Empty cells go last (in the default direction).
function compareKeys(a, b) {
  if (a === b) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  if (typeof a === "number" && typeof b === "number") return a - b;
  return collator.compare(String(a), String(b));
}

// "3:alice,7:bob" -> [{id: 3, username: "alice"}, ...], sorted by name.
function parsePlayers(raw) {
  return String(raw || "")
    .split(",")
    .map((part) => {
      const [id, ...name] = part.split(":");
      return { id: Number(id), username: name.join(":") };
    })
    .filter((player) => Number.isSafeInteger(player.id) && player.id > 0 && player.username)
    .sort((a, b) => collator.compare(a.username, b.username));
}

// Jump to a player's stats, keeping the current tab and filters.
function viewPlayer(player) {
  window.scrollTo({ top: 0 });
  if (state.me && player.id === state.me.id) return setView("me");
  return setView("other", { id: player.id, username: player.username });
}

// Fills a table cell with one clickable username per player.
function appendPlayers(row, td) {
  (row.players || []).forEach((player, index) => {
    if (index) td.append(", ");
    td.append(
      el("button", {
        type: "button",
        class: "user-link",
        title: `View ${player.username}'s stats`,
        text: player.username,
        onclick: () => viewPlayer(player),
      }),
    );
  });
}

function emptyMessage() {
  if (Object.keys(activeFilters()).length)
    return "Nothing matches these filters. Try lowering the minimum sample or resetting the filters.";
  if (state.view.scope === "global")
    return "No runs have been imported yet. Create a profile and import your .run folder to get started.";
  return state.me && state.view.profile.id === state.me.id
    ? "You haven't imported any runs yet. Use Import Run Folder, or drop your .run files on this page."
    : `${state.view.profile.username} hasn't imported any runs yet.`;
}

// The ONLY way a view's content should be replaced (tables, charts, errors).
// Emptying the container first makes the page briefly shorter, and the browser then
// clamps the scroll position, which looks like a jump to the top. So: build the new
// content off-screen, hold the old height for a frame, swap in one step, and keep the
// scroll position. Anything new that redraws the view should call this.
function swapView(host, ...nodes) {
  const scrollY = window.scrollY;
  host.style.setProperty("min-height", `${host.offsetHeight}px`);
  host.replaceChildren(...nodes);
  window.scrollTo({ top: scrollY });
  // A timer, not requestAnimationFrame: frames don't run in background tabs.
  setTimeout(() => host.style.removeProperty("min-height"), 60);
}

// What the user typed or picked in the table toolbar (search, dropdown filters, sort order).
// Kept while they stay on the same tab, so changing the character or another filter reloads the
// rows without wiping their search. Stored by column name, per table (a tab can show more than one,
// like Characters/Asc); switching tabs clears it.
const tableMemory = new Map();

// ---------- compare ----------
// Tick cards (or relics) in their table to see them side by side. Card WR and Card pick rate share one
// list, and the panel shows both numbers for each card. The lists stay while switching tabs or filters.
const COMPARE_TABS = { card_win_rate: "card", card_pick_rate: "card", relic_win_rate: "relic" };
const COMPARE_MAX = 6;
const compare = { open: false, card: [], relic: [] };
const COMPARE_ROWS = {
  card: [
    ["Win %", "win_pct"],
    ["Runs with it", "runs"],
    ["Wins", "wins"],
    ["Pick %", "pick_pct"],
    ["Offered", "offered"],
    ["Picked", "picked"],
  ],
  relic: [
    ["Win %", "win_pct"],
    ["Runs with it", "runs"],
    ["Wins", "wins"],
  ],
};
let compareDraw = 0;

// The other card table's rows (remembered by statsApi, so ticking a box doesn't refetch them; on
// Card WR & PR they are the table already shown below).
function compareRowsFor(tab) {
  return statsApi(`/api/table/${tab}?${statsQuery()}`).catch(() => []);
}

function compareHeader(kind, id, onRemove) {
  const name = pretty(id);
  const slug = String(id).replace(/^[A-Z]+\./, "").toLowerCase();
  const img =
    kind === "card"
      ? el("img", { class: "compare-card", src: `img/cards-large/${slug}.webp`, alt: "", width: 150, loading: "lazy" })
      : el("img", { class: "compare-relic", src: `img/relics/${slug}.png`, alt: "", width: 64, height: 64, loading: "lazy" });
  img.addEventListener("error", () => img.remove(), { once: true });
  return el(
    "th",
    { scope: "col" },
    el("button", { type: "button", class: "compare-remove", "aria-label": `Remove ${name} from the comparison`, title: "Remove", text: "✕", onclick: onRemove }),
    img,
    el("span", { class: "compare-name", text: name }),
  );
}

async function renderCompare(kind, panel, rows, limitNote, onChange) {
  const draw = ++compareDraw;
  const list = compare[kind];
  const clear = el("button", { type: "button", class: "link", text: "Clear", onclick: () => { list.length = 0; onChange(); } });
  const head = el("div", { class: "compare-head" }, el("strong", { text: `Compare ${kind}s` }), limitNote, list.length ? clear : null);
  if (!list.length) {
    panel.replaceChildren(head, el("p", { class: "hint", text: `Tick up to ${COMPARE_MAX} ${kind}s in the table below to compare them here.` }));
    return;
  }

  // Everything known about each chosen id: this table's row, plus the other card table's for cards.
  const sources = [rows];
  if (kind === "card") {
    const other = state.tab === "card_win_rate" ? "card_pick_rate" : "card_win_rate";
    sources.push(await compareRowsFor(other));
  }
  const info = kind === "card" ? await loadCardInfo() : await loadRelicInfo();
  if (draw !== compareDraw) return; // a newer tick redrew it already
  const byId = new Map();
  for (const source of sources)
    for (const row of source) if (list.includes(row[kind])) byId.set(row[kind], { ...byId.get(row[kind]), ...row });

  const metrics = [...COMPARE_ROWS[kind]];
  const extra = kind === "card" ? [["Color", (id) => info[id]?.[1]], ["Rarity", (id) => info[id]?.[0]]] : [["Rarity", (id) => info[id]?.[0]]];
  const table = el("table", { class: "compare-table" });
  table.append(
    el(
      "thead",
      {},
      el(
        "tr",
        {},
        el("td"),
        ...list.map((id) => compareHeader(kind, id, () => { list.splice(list.indexOf(id), 1); onChange(); })),
      ),
    ),
  );
  const body = el("tbody");
  for (const [label, read] of extra)
    body.append(el("tr", {}, el("th", { scope: "row", text: label }), ...list.map((id) => el("td", { text: read(id) || "—" }))));
  let missing = false;
  for (const [label, col] of metrics) {
    const values = list.map((id) => byId.get(id)?.[col]);
    const known = values.filter((v) => typeof v === "number");
    // The best percentage is marked when there is something to beat.
    const best = /pct$/.test(col) && known.length > 1 ? Math.max(...known) : null;
    body.append(
      el(
        "tr",
        {},
        el("th", { scope: "row", text: label }),
        ...values.map((value) => {
          if (typeof value !== "number") {
            missing = true;
            return el("td", { class: "num dim", text: "—" });
          }
          const td = buildCell(null, col, value);
          td.classList.add("num");
          if (value === best) td.classList.add("best");
          return td;
        }),
      ),
    );
  }
  table.append(body);
  panel.replaceChildren(
    head,
    el("div", { class: "compare-wrap" }, table),
    ...(missing ? [el("p", { class: "hint", text: "— means no data under the current filters (or fewer than the Min sample)." })] : []),
  );
}

// Pictures in place of (or beside) plain text, by column. Each returns null when it has no picture
// for the value, and the cell then shows text.
const CELL_RENDERERS = {
  character: (value) => characterLogo(value),
  ascension: ascensionIcon,
  max_ascension: ascensionIcon,
  type: fightTypeCell,
  relic: relicCell,
  card: cardCell,
  encounter: encounterCell,
  killed_by: encounterCell,
  played_as: characterListCell,
  area: areaCell,
  cards: cardGroupCell,
  vs_alone: signedPctCell,
  upgrade_gain: signedPctCell,
  // How often the card ended upgraded: a share, not good or bad, so plain text without the coloured bar.
  upgraded_rate: (value) => (typeof value === "number" ? el("span", { text: `${value}% of runs` }) : null),
};

// What the search box matches for a cell, where that differs from the text shown.
const SEARCH_TEXT = {
  card: (value) => `${pretty(value)}${COOP_CARDS.has(value) ? " co-op" : ""}`,
  cards: (value) => String(value).split(",").map(pretty).join(" + "),
  played_as: (value) => String(value).split(",").map(pretty).join(", "),
};

// A group of cards ("CARD.A,CARD.B" on Card Synergies): each card's picture and name, joined by "+".
function cardGroupCell(value) {
  const cards = String(value || "").split(",").filter(Boolean);
  if (!cards.length) return null;
  return el(
    "span",
    { class: "card-group" },
    ...cards.flatMap((card, i) => [i ? el("span", { class: "card-group-plus", text: "+" }) : null, cardCell(card) || el("span", { text: pretty(card) })]),
  );
}

// A card's colour, after its name in card tables: the character's head icon (img/heads/). Colorless
// cards, which belong to no character, get a plain grey dot.
function cardColorCell(value) {
  if (typeof value !== "string" || !/^[A-Za-z]+$/.test(value)) return null;
  const wrap = el("span", { class: "card-color", "aria-label": value, role: "img" });
  if (value === "Colorless") {
    wrap.append(el("span", { class: "colorless-dot" }));
    return wrap;
  }
  const img = el("img", { src: `img/heads/${value.toLowerCase()}.png`, alt: "", loading: "lazy" });
  // No icon for a new character yet: its name instead.
  img.addEventListener("error", () => img.replaceWith(document.createTextNode(value)), { once: true });
  wrap.append(img);
  return wrap;
}

// A character as just its head icon (img/heads/), the name in the tooltip. Null without an icon, so the
// usual name banner is used instead.
function characterHead(value) {
  if (typeof value !== "string") return null;
  const slug = characterSlug(value);
  if (!CHARACTER_ORDER.includes(slug)) return null;
  const name = pretty(value);
  const img = el("img", { class: "char-head", src: `img/heads/${slug}.png`, alt: name, title: name, width: 30, height: 30, loading: "lazy" });
  img.addEventListener("error", () => img.replaceWith(characterLogo(value) || document.createTextNode(name)), { once: true });
  return img;
}

// A difference in percentage points: "+12.5" in green, "-8" in red.
function signedPctCell(value) {
  if (typeof value !== "number") return null;
  return el("span", { class: value > 0 ? "pct good" : value < 0 ? "pct bad" : "pct", text: `${value > 0 ? "+" : ""}${value}` });
}

// Columns holding teammates ("teammates": several, with your record; "teammate": one).
const TEAMMATE_COLUMNS = ["teammates", "teammate"];

const ENEMY_NOTE =
  "Weak = the easier pool of regular fights, met early in an act. Normal = the harder pool, met later.";

// Tables whose Character column shows just the head icon (name on hover), to leave room for the rest.
const HEAD_ONLY_TABS = new Set(["recent_runs"]);

function buildCell(row, col, value, tab) {
  const td = el("td");
  if (col === "character" && HEAD_ONLY_TABS.has(tab)) {
    const head = characterHead(value);
    if (head) {
      td.className = "char-cell";
      td.append(head);
      return td;
    }
  }
  if (col === "player") {
    appendPlayers(row, td);
    return td;
  }
  if (TEAMMATE_COLUMNS.includes(col)) {
    td.className = "mates-cell";
    appendTeammates(row, td);
    return td;
  }
  if (typeof value === "number") td.className = "num";
  if (col === "character") td.className = "char-cell";
  // An abandoned run is a loss, so it is coloured like one.
  if (col === "result" && ["WIN", "LOSS", "ABANDONED"].includes(value))
    td.className = value === "WIN" ? "result-win" : "result-loss";

  if (/pct$/.test(col) && typeof value === "number") {
    const good = value >= 50;
    const bar = el("span", { class: `bar ${good ? "good" : "bad"}` });
    bar.style.setProperty("--w", `${Math.min(100, value)}%`);
    td.append(el("span", { class: `pct ${good ? "good" : "bad"}`, text: formatCell(value, col) }), bar);
    return td;
  }
  const picture = CELL_RENDERERS[col]?.(value, col);
  if (picture) td.append(picture);
  else td.textContent = formatCell(value, col);
  return td;
}

// Rows a table draws straight away, then how many more at a time after that (see draw in renderTable).
const FIRST_ROWS = 120;
const MORE_ROWS = 250;

// options.compare: false leaves out the Compare tool (a stacked table whose kind the one above already compares).
function renderTable(rows, host, tab = state.tab, options = {}) {
  if (!rows.length) {
    // Keep the source dropdown reachable so an empty result can be undone.
    const tools = tab === "relic_win_rate" && $("fSource").value
      ? [el("div", { class: "table-tools" }, relicSourceSelect())]
      : [];
    swapView(host, ...tools, el("div", { class: "empty", text: emptyMessage() }));
    return;
  }

  // run_id isn't shown: a row that has one gets a Details button that opens the run page (run.js).
  const cols = Object.keys(rows[0]).filter((col) => col !== "run_id");
  const hasRunPage = "run_id" in rows[0];
  // options.filterOnly: columns not shown in the table that keep their dropdown filter (and search).
  // A card's colour is never a column of its own: its character's icon goes after the card's name.
  const colorIcon = cols.includes("card") && cols.includes("color");
  const filterOnly = [...(options.filterOnly || []), ...(colorIcon ? ["color"] : [])];
  const hiddenCols = new Set(filterOnly.map((col) => cols.indexOf(col)).filter((i) => i >= 0));
  const cardIndex = cols.indexOf("card");
  const colorIndex = cols.indexOf("color");
  // Card and relic tables can pick rows to compare side by side (see renderCompare).
  const compareKind =
    options.compare !== false && COMPARE_TABS[tab] && cols.includes(COMPARE_TABS[tab]) ? COMPARE_TABS[tab] : null;
  const comparing = Boolean(compareKind && compare.open);
  // Everything a redraw needs is worked out once per row: the values, what each sorts by, the
  // lowercase text the search box matches, and (on first display) the <tr> itself. Searching and
  // sorting then only filter and reorder rows that already exist.
  const data = rows.map((source) => {
    const row = {
      cells: cols.map((col) => source[col]),
      tr: null,
      runId: source.run_id || null,
      id: compareKind ? source[compareKind] : null,
      box: null,
    };
    if ("player" in source) {
      // Keep the clickable list on the row; the cell value becomes plain names
      // so sorting and searching work on what people see.
      const i = cols.indexOf("player");
      row.players = parsePlayers(row.cells[i]);
      row.cells[i] = row.players.map((p) => p.username).join(", ");
    }
    const mateCol = cols.findIndex((col) => TEAMMATE_COLUMNS.includes(col));
    if (mateCol >= 0) {
      // Same idea: the teammates stay on the row for drawing, the cell becomes readable text.
      const raw = row.cells[mateCol];
      row.mates = raw ? String(raw).split(";").map(parseTeammate) : [];
      row.cells[mateCol] = row.mates.map(teammateText).join(", ") || null;
    }
    row.keys = row.cells.map((value, i) => sortKey(value, cols[i]));
    row.text = row.cells
      .map((value, i) =>
        (value != null && SEARCH_TEXT[cols[i]] ? SEARCH_TEXT[cols[i]](value) : formatCell(value, "")).toLowerCase(),
      )
      .join("\n");
    return row;
  });
  const rowElement = (row) => {
    if (row.tr) return row.tr;
    row.tr = el("tr", {}, ...row.cells.flatMap((value, i) => {
      if (hiddenCols.has(i)) return [];
      const td = buildCell(row, cols[i], value, tab);
      if (colorIcon && i === cardIndex) {
        const icon = cardColorCell(row.cells[colorIndex]);
        if (icon) (td.querySelector(".icon-cell") || td).append(icon);
      }
      return [td];
    }));
    if (row.runId) {
      row.tr.classList.add("run-row");
      row.tr.append(
        el("td", {}, el("button", { type: "button", class: "details-btn", text: "Details", "aria-label": "Open the full run", onclick: () => openRun(row.runId) })),
      );
      // Clicking anywhere else on the row opens it too (but not a player link inside it).
      row.tr.addEventListener("click", (event) => {
        if (!event.target.closest("a, button")) openRun(row.runId);
      });
    }
    if (comparing) {
      row.box = el("input", { type: "checkbox", "aria-label": `Compare ${pretty(row.id)}` });
      row.box.checked = compare[compareKind].includes(row.id);
      row.box.addEventListener("change", () => toggleCompare(row));
      row.tr.prepend(el("td", { class: "compare-cell" }, row.box));
    }
    return row.tr;
  };

  // ---- compare ----
  const compareButton = compareKind
    ? el("button", {
        type: "button",
        class: "compare-btn",
        title: `Pick ${compareKind}s in the table and see their stats side by side`,
        onclick: () => {
          compare.open = !compare.open;
          renderTable(rows, host, tab, options);
        },
      })
    : null;
  const comparePanel = comparing ? el("section", { class: "compare-panel", "aria-label": `Compare ${compareKind}s` }) : null;
  const compareLimit = el("span", { class: "hint compare-limit", role: "status" });
  function updateCompare() {
    if (!compareKind) return;
    const list = compare[compareKind];
    if (list.length < COMPARE_MAX) compareLimit.textContent = "";
    compareButton.textContent = compare.open ? `Done comparing${list.length ? ` (${list.length})` : ""}` : `Compare${list.length ? ` (${list.length})` : ""}`;
    compareButton.setAttribute("aria-pressed", String(compare.open));
    compareButton.classList.toggle("primary", compare.open);
    if (!comparing) return;
    for (const row of data) if (row.box) row.box.checked = list.includes(row.id);
    renderCompare(compareKind, comparePanel, rows, compareLimit, updateCompare);
  }
  function toggleCompare(row) {
    const list = compare[compareKind];
    compareLimit.textContent = "";
    if (!row.box.checked) list.splice(list.indexOf(row.id), 1);
    else if (list.length >= COMPARE_MAX) {
      row.box.checked = false;
      compareLimit.textContent = `Up to ${COMPARE_MAX} at once. Remove one to add another.`;
    } else list.push(row.id);
    updateCompare();
  }

  let memory = tableMemory.get(tab);
  if (!memory) {
    memory = { search: "", selected: new Map(), sortCol: null, ascending: false };
    tableMemory.set(tab, memory);
  }
  const selected = new Map(); // column index -> chosen value
  for (const [name, value] of memory.selected) {
    const i = cols.indexOf(name);
    if (i >= 0) selected.set(i, value);
  }
  let sortCol = cols.indexOf(memory.sortCol); // -1 = default order
  let ascending = sortCol >= 0 && memory.ascending;
  let search = memory.search;
  const remember = () => {
    memory.search = search;
    memory.selected = new Map([...selected].map(([i, value]) => [cols[i], value]));
    memory.sortCol = sortCol >= 0 ? cols[sortCol] : null;
    memory.ascending = ascending;
  };
  // Default order: alphabetical on some tabs, otherwise the order the server sent.
  const defaultCol = cols.indexOf(ALPHABETICAL_TABS[tab]);

  const tbody = el("tbody");
  let drawToken = 0;
  const count = el("span", { class: "row-count" });
  const headerCells = [];

  function draw() {
    remember();
    const needle = search.trim().toLowerCase();
    const visible = data.filter(
      (row) =>
        [...selected].every(([i, value]) => String(row.cells[i]) === value) &&
        (!needle || row.text.includes(needle)),
    );
    if (sortCol >= 0) {
      const direction = ascending ? 1 : -1;
      visible.sort((a, b) => compareKeys(a.keys[sortCol], b.keys[sortCol]) * direction);
    } else if (defaultCol >= 0) {
      visible.sort((a, b) => compareKeys(a.keys[defaultCol], b.keys[defaultCol]));
    }
    headerCells.forEach((th, i) => {
      th?.setAttribute("aria-sort", i === sortCol ? (ascending ? "ascending" : "descending") : "none");
    });
    // Big tables (Card WR has hundreds of rows, each with pictures) show their first rows at once and
    // add the rest just after, so the table appears without waiting for every row to be built.
    // A newer draw (search, sort) stops an older one's adding.
    const token = ++drawToken;
    tbody.replaceChildren(...visible.slice(0, FIRST_ROWS).map(rowElement));
    let next = FIRST_ROWS;
    const addMore = () => {
      if (token !== drawToken || next >= visible.length) return;
      tbody.append(...visible.slice(next, (next += MORE_ROWS)).map(rowElement));
      setTimeout(addMore);
    };
    if (visible.length > FIRST_ROWS) setTimeout(addMore);
    count.textContent =
      visible.length === data.length
        ? `${nf.format(data.length)} rows`
        : `${nf.format(visible.length)} of ${nf.format(data.length)} rows`;
  }

  // Toolbar: search + per-column dropdowns.
  const toolbar = el("div", { class: "table-tools" });
  const searchInput = el("input", {
    type: "search",
    placeholder: "Search this table...",
    "aria-label": "Search this table",
    value: search,
  });
  searchInput.addEventListener("input", () => {
    search = searchInput.value;
    draw();
  });
  toolbar.append(searchInput);
  if (tab === "relic_win_rate") toolbar.append(relicSourceSelect());
  if (compareButton) toolbar.append(compareButton);

  const headRow = el("tr");
  const filteredCols = new Set(); // columns that got a dropdown
  cols.forEach((col, i) => {
    if (hiddenCols.has(i)) {
      headerCells.push(null); // no header (keeps the indexes lined up); the dropdown below still comes
    } else addHeader(col, i);
    addFilter(col, i);
  });
  function addHeader(col, i) {
    const th = el("th", { scope: "col", tabindex: "0", text: columnLabel(col) });
    // A column that needs explaining gets it on hover.
    if (COLUMN_HINTS[col]) th.title = COLUMN_HINTS[col];
    // Clicking cycles: first direction -> opposite direction -> back to default order.
    // Text starts A-Z; numbers start highest first.
    const firstAscending = typeof data.find((row) => row.cells[i] != null)?.cells[i] === "string";
    const sort = () => {
      if (sortCol !== i) {
        sortCol = i;
        ascending = firstAscending;
      } else if (ascending === firstAscending) {
        ascending = !firstAscending;
      } else {
        sortCol = -1; // third click: default order
      }
      draw();
    };
    th.addEventListener("click", sort);
    th.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        sort();
      }
    });
    headerCells.push(th);
    headRow.append(th);
  }
  function addFilter(col, i) {
    if (!FILTERABLE.has(col)) return;
    let values;
    {
      // Distinct values, in the same order the column sorts.
      const byValue = new Map();
      for (const row of data) if (row.cells[i] != null) byValue.set(row.cells[i], row.keys[i]);
      values = [...byValue].sort((a, b) => compareKeys(a[1], b[1])).map(([value]) => value);
      if (values.length < 2) return;
    }
    const select = el(
      "select",
      { "aria-label": `Filter by ${columnLabel(col)}` },
      el("option", { value: "", text: `All ${columnLabel(col).toLowerCase()}` }),
      ...values.map((value) => el("option", { value: String(value), text: pretty(String(value)) })),
    );
    // Re-apply the remembered choice, unless this data no longer offers that value.
    if (selected.has(i) && values.map(String).includes(selected.get(i))) select.value = selected.get(i);
    else selected.delete(i);
    select.addEventListener("change", () => {
      if (select.value) selected.set(i, select.value);
      else selected.delete(i);
      draw();
    });
    filteredCols.add(i);
    toolbar.append(select);
  }
  if (hasRunPage) headRow.append(el("th", { scope: "col", class: "no-sort" }, el("span", { class: "visually-hidden", text: "Run page" })));
  if (comparing) headRow.prepend(el("th", { scope: "col", class: "no-sort compare-cell" }, el("span", { class: "visually-hidden", text: "Compare" })));
  toolbar.append(count);
  // A remembered filter on a column that now has no dropdown (too few values) can't be cleared, so drop it.
  for (const i of [...selected.keys()]) if (!filteredCols.has(i)) selected.delete(i);

  draw();
  updateCompare();
  swapView(
    host,
    toolbar,
    ...(comparePanel ? [comparePanel] : []),
    el("div", { class: "table-wrap" }, el("table", {}, el("thead", {}, headRow), tbody)),
    ...(cols.includes("encounter") || cols.includes("killed_by") ? [el("p", { class: "hint", text: ENEMY_NOTE })] : []),
  );
}

// ---------- card synergies ----------
// Groups of 2, 3 or 4 cards that shared a final deck (lib/synergies.js): the best groups, then the worst,
// as two tables with their own search and sort. The size dropdown above them keeps its value in the hidden
// #fSize, so it is in the URL and the request like any other filter.
const SYNERGY_SIZES = [
  ["", "2 cards"],
  ["3", "3 cards"],
  ["4", "4 cards"],
];

function renderSynergies(rows, host) {
  const size = el(
    "select",
    { "aria-label": "Cards per group", title: "How many cards make up each group" },
    ...SYNERGY_SIZES.map(([value, text]) => el("option", { value, text })),
  );
  size.value = $("fSize").value;
  size.addEventListener("change", () => {
    $("fSize").value = size.value;
    refreshStats();
  });
  const lists = [
    ["best", "card_synergies", "Best together", "Groups that win the most when in the same deck, surest first."],
    ["worst", "card_synergies_worst", "Worst together", "Groups that lose the most when in the same deck, surest first."],
  ].map(([list, id, title, hint]) => {
    const listRows = rows.filter((row) => row.list === list).map(({ list: _, ...row }) => row);
    const body = el("div");
    renderTable(listRows, body, id);
    return el(
      "section",
      { class: "stacked-table", "aria-label": title },
      el("h3", { class: "stacked-title", text: title }),
      el("p", { class: "hint stacked-hint", text: hint }),
      body,
    );
  });
  swapView(
    host,
    el("div", { class: "table-tools synergy-tools" }, el("label", {}, "Cards per group ", size)),
    // Spelled out above the tables too: a header's hover text can't be read on a phone.
    el(
      "p",
      { class: "synergy-explain" },
      el("strong", { text: "vs cards alone: " }),
      "how much better (+) or worse (−) these cards do together than apart. It compares the group's win rate with the average win rate of each card on its own. ",
      el("span", { class: "dim", text: "Example: +41 means the group wins 41 percentage points more often than its cards do separately." }),
    ),
    ...lists,
  );
}

// ---------- upgrades ----------
// Per card: win rate with and without an upgraded copy in the final deck (lib/upgrades.js), surest big
// gains first. Nearly every card gains, because longer runs get more upgrades, so the box above the
// table gives the typical gain to compare against.
function renderUpgrades(rows, host) {
  const gains = rows.map((row) => row.upgrade_gain).sort((a, b) => a - b);
  const mid = gains.length >> 1;
  const typical = gains.length ? (gains.length % 2 ? gains[mid] : Math.round(((gains[mid - 1] + gains[mid]) / 2) * 10) / 10) : null;
  const body = el("div");
  // Rarity stays as a dropdown filter only; the table has enough columns.
  renderTable(rows, body, "upgrades", { filterOnly: ["rarity"] });
  swapView(
    host,
    el(
      "p",
      { class: "synergy-explain" },
      el("strong", { text: "Upgrade gain: " }),
      "how much more often runs are won when this card is upgraded than when it isn't. ",
      ...(typical === null
        ? []
        : [
            "A typical card gains ",
            el("strong", { text: `${typical > 0 ? "+" : ""}${typical}` }),
            ", partly because longer runs get more upgrades, so cards well above that are the ones worth upgrading first. ",
          ]),
      el("span", { class: "dim", text: "Cards most surely worth upgrading are listed first." }),
    ),
    body,
  );
}

// ---------- tier list ----------
// Cards and relics in tiers S to F (lib/tiers.js rates them). Each is a picture with its run win rate
// under it; hovering shows the card or the relic popup like anywhere else, and the tooltip gives the numbers.
const TIER_ORDER = ["S", "A", "B", "C", "D", "F"];

function tierItem(row) {
  const name = pretty(row.id);
  const sign = row.score > 0 ? "+" : "";
  const title = `${name}: won ${row.win_pct}% of ${row.runs} runs (${sign}${row.score} vs the average ${row.kind})`;
  const match = String(row.id).match(/^(CARD|RELIC)\.([A-Z0-9_]+)$/);
  const folder = row.kind === "card" ? "cards" : "relics";
  const cls = row.kind === "card" ? "cell-icon card-thumb" : "cell-icon";
  const img = match ? el("img", { class: cls, src: `img/${folder}/${match[2].toLowerCase()}.png`, alt: name, loading: "lazy" }) : null;
  const item = el(
    "span",
    { class: `icon-cell tier-item tier-${row.kind}`, title },
    img,
    el("span", { class: "tier-wr", text: `${row.win_pct}%` }),
  );
  // No picture: the name instead, so nothing goes missing from the list.
  const noPicture = () => item.prepend(el("span", { class: "tier-name", text: name }));
  if (img) img.addEventListener("error", () => (img.remove(), noPicture()), { once: true });
  else noPicture();
  if (row.kind === "relic") item.dataset.relic = row.id; // the relic popup (setupCardPreview)
  return item;
}

function tierBoard(rows, kind, heading) {
  const own = rows.filter((row) => row.kind === kind);
  const section = el("section", { class: "tier-board", "aria-label": heading });
  section.append(
    el(
      "h3",
      { class: "stacked-title" },
      heading,
      own.length ? el("span", { class: "tier-base", text: ` · the average ${kind} was in a winning run ${own[0].base_win_pct}% of the time` }) : null,
    ),
  );
  if (!own.length) {
    section.append(el("p", { class: "hint", text: `No ${kind}s match these filters.` }));
    return section;
  }
  for (const tier of TIER_ORDER) {
    const inTier = own.filter((row) => row.tier === tier);
    section.append(
      el(
        "div",
        { class: "tier-row" },
        el("div", { class: `tier-label tier-${tier}`, text: tier }),
        el("div", { class: "tier-items" }, ...(inTier.length ? inTier.map(tierItem) : [el("span", { class: "tier-empty", text: "-" })])),
      ),
    );
  }
  return section;
}

function renderTiers(rows, host) {
  if (!rows.length) return swapView(host, el("div", { class: "empty", text: emptyMessage() }));
  swapView(
    host,
    el(
      "p",
      { class: "synergy-explain" },
      el("strong", { text: "Tier list: " }),
      "cards and relics ranked by how often the runs that ended with them were won, compared with the average card or relic. ",
      "Every filter applies, so pick a character to see their own tier list. ",
      el("span", {
        class: "dim",
        text: "A few runs only move an entry a little toward S or F; raise Min sample to hide rare ones. The percentage under each is its run win rate.",
      }),
    ),
    tierBoard(rows, "card", "Cards"),
    tierBoard(rows, "relic", "Relics"),
  );
}

// ---------- events ----------
// Each event with the run win rate of runs that met it, opening to show every choice made there and
// the run win rate after it. The server sends one row per event + choice (db/queries.js "choices").
// Ancients (Neow and the act 2/3 ones) are left out there: their choices are relics, see Relic WR.

// A choice that is a relic key ("GOLDEN_PEARL.title", "SEA_GLASS.DEFECT.title") is shown with the
// relic's icon (only Ancients use these today, so it is a fallback); event options ("X.pages.Y.options.Z.title") go through choiceName (run.js),
// and a chain of clicks ("A > B") reads "A › B".
function eventChoiceCell(choice) {
  if (!choice) return el("span", { class: "dim", text: "No choice recorded" });
  const relic = String(choice).match(/^([A-Z0-9_]+)(?:\.([A-Z0-9_]+))?\.title$/);
  if (relic) {
    const cell = relicCell(`RELIC.${relic[1]}`);
    if (relic[2]) cell.lastChild.textContent += ` (${titleCase(relic[2])})`;
    return cell;
  }
  return el("span", { text: String(choice).split(" > ").map(choiceName).join(" › ") });
}
const eventChoiceText = (choice) =>
  !choice ? "No choice recorded" : String(choice).split(" > ").map(choiceName).join(" › ");

// A relic's icon alone (no name), with the relic popup on hover.
function relicIcon(id) {
  const cell = relicCell(id);
  if (!cell) return null;
  cell.lastChild.remove(); // the name; the popup has it
  cell.classList.add("relic-icon-only");
  return cell;
}

// What a recorded choice does, from the event's options on the wiki (event-info.json, matched by
// eventOption in event-options.js): a line per step, gains in green and costs in red, led by the icons
// of relics it gives. A step that is a relic itself (Doll Room's doll) shows that relic. Steps repeated
// (Hold On, Hold On...) are described once; with several steps each line names its option. null when
// nothing is known about the choice.
function choiceDescription(eventId, choice, info) {
  const options = info?.[eventId]?.[5] || [];
  const parts = [];
  for (const step of String(choice || "").split(" > ")) {
    const relic = step.match(/^([A-Z0-9_]+)\.title$/);
    if (relic) {
      parts.push({ relic: `RELIC.${relic[1]}` });
      continue;
    }
    const option = eventOption(options, step);
    if (option && !parts.some((p) => p.option === option)) parts.push({ option });
  }
  if (!parts.length) return null;
  const several = parts.filter((p) => p.option).length > 1;
  return el(
    "div",
    { class: "choice-desc" },
    ...parts.map(({ relic, option }) => {
      if (relic) return el("div", { class: "choice-step" }, relicCell(relic));
      const [title, pieces, relics] = option;
      return el(
        "div",
        { class: "choice-step" },
        several ? el("span", { class: "choice-step-title", text: `${title}: ` }) : null,
        ...relics.map(relicIcon),
        // A space between pieces ("Gain 35 Gold." "Lose 5 HP."); extra spaces collapse when shown.
        ...pieces
          .flatMap(([text, tone], i) => [i && !/^[.,;:!?)]/.test(text) ? " " : null, el("span", { class: tone ? `tone-${tone}` : "", text })])
          .filter(Boolean),
      );
    }),
  );
}

// The best choice is only marked among choices made at least this often, so one lucky run doesn't win.
const EVENT_BEST_MIN = 3;
let eventsMemory = null; // search, open events and sort order, kept while filters change

// Marks the best win rate among rows made at least EVENT_BEST_MIN times (when two or more qualify).
function markBest(list, counts = (row) => true) {
  const solid = list.filter((row) => counts(row) && row.times >= EVENT_BEST_MIN);
  const best = solid.length > 1 ? Math.max(...solid.map((row) => row.win_pct)) : null;
  for (const row of list) row.best = best !== null && solid.includes(row) && row.win_pct === best;
}

function bestPctCell(row) {
  const td = buildCell(null, "win_pct", row.win_pct);
  if (row.best) {
    td.classList.add("best");
    td.title = `Best win rate among those made at least ${EVENT_BEST_MIN} times`;
  }
  return td;
}

// enchantRows: which card each enchantment went on, per event + choice (db/queries.js choice_cards).
// info: event-info.json (pictures and wiki text), see loadEventInfo.
function renderEvents(rows, host, enchantRows = [], info = {}) {
  if (!rows.length) {
    swapView(host, el("div", { class: "empty", text: emptyMessage() }));
    return;
  }
  eventsMemory ||= { search: "", open: new Set(), enchantsOpen: new Set(), sort: "seen", ascending: false };
  const memory = eventsMemory;
  const choiceKey = (event, choice) => `${event}\n${choice ?? ""}`;
  const enchantsOf = new Map();
  for (const row of enchantRows) {
    const key = choiceKey(row.event, row.choice);
    if (!enchantsOf.has(key)) enchantsOf.set(key, []);
    enchantsOf.get(key).push(row);
  }
  for (const list of enchantsOf.values()) markBest(list);

  const events = [];
  const byId = new Map();
  for (const row of rows) {
    let event = byId.get(row.event);
    if (!event) {
      event = { id: row.event, name: pretty(row.event), seen: row.seen, run_wins: row.run_wins, run_win_pct: row.run_win_pct, choices: [] };
      byId.set(row.event, event);
      events.push(event);
    }
    event.choices.push(row);
  }
  for (const event of events) {
    const visits = event.choices.reduce((sum, c) => sum + c.times, 0);
    markBest(event.choices, (c) => c.choice);
    event.choices.forEach((c) => {
      c.share = Math.round((1000 * c.times) / visits) / 10;
      c.key = choiceKey(event.id, c.choice);
      c.enchants = enchantsOf.get(c.key) || [];
    });
    // Searchable: the event, its choices, and the enchanted cards and enchantments.
    event.text = [
      event.name,
      ...event.choices.map((c) => eventChoiceText(c.choice)),
      ...event.choices.flatMap((c) => c.enchants.map((x) => `${pretty(x.card)} ${pretty(x.enchantment)}`)),
    ].join("\n").toLowerCase();
  }

  const COLUMNS = [
    ["name", "Event / choice", "Each event, and what was chosen there"],
    ["seen", "Runs / times", "Runs that met the event; for a choice, how often it was picked (and its share of visits)"],
    ["run_wins", "Wins", "Runs won"],
    ["run_win_pct", "Win %", "Run win rate: of runs that met the event, or of visits where that choice was made"],
  ];
  const tbody = el("tbody");
  const count = el("span", { class: "row-count" });
  const headerCells = [];

  const eventRows = new Map(); // id -> [event tr, ...choice trs]
  function rowsFor(event) {
    if (eventRows.has(event.id)) return eventRows.get(event.id);
    const toggle = el("button", {
      type: "button",
      class: "event-toggle",
      "aria-label": `Show choices for ${event.name}`,
      "aria-expanded": "false",
    });
    const head = el(
      "tr",
      { class: "event-row" },
      el("td", {}, el("span", { class: "event-name" }, toggle, eventCell(event.id, info, event.name), el("span", { class: "hint", text: `${event.choices.length} choice${event.choices.length === 1 ? "" : "s"}` }))),
      buildCell(null, "seen", event.seen),
      buildCell(null, "run_wins", event.run_wins),
      buildCell(null, "run_win_pct", event.run_win_pct),
    );
    // Each choice row, followed by the cards its enchantments went on (opened from the choice row).
    const groups = event.choices.map((c) => {
      const name = el("span", { class: "event-choice-name" }, eventChoiceCell(c.choice));
      const tr = el(
        "tr",
        { class: "event-choice" },
        el("td", {}, el("div", { class: "event-choice-main" }, name, choiceDescription(event.id, c.choice, info))),
        el("td", { class: "num" }, `${nf.format(c.times)} `, el("span", { class: "hint", text: `(${c.share}%)` })),
        buildCell(null, "wins", c.wins),
        bestPctCell(c),
      );
      const enchantTrs = c.enchants.map((x) =>
        el(
          "tr",
          { class: "event-enchant" },
          el(
            "td",
            {},
            el("span", { class: "event-enchant-name" }, cardCell(x.card) || el("span", { text: pretty(x.card) }), el("span", { class: "enchant-tag", text: pretty(x.enchantment) })),
          ),
          buildCell(null, "times", x.times),
          buildCell(null, "wins", x.wins),
          bestPctCell(x),
        ),
      );
      const group = { choice: c, tr, enchantTrs, button: null };
      if (enchantTrs.length) {
        const cards = new Set(c.enchants.map((x) => x.card)).size;
        group.button = el("button", {
          type: "button",
          class: "enchant-toggle",
          "aria-expanded": "false",
          text: `Enchanted cards (${cards})`,
          title: "Which cards this choice enchanted, and the run win rate when it did",
          onclick: (event) => {
            event.stopPropagation();
            if (memory.enchantsOpen.has(c.key)) memory.enchantsOpen.delete(c.key);
            else memory.enchantsOpen.add(c.key);
            showGroup(group, true);
          },
        });
        name.append(group.button);
        tr.classList.add("has-enchants");
        tr.addEventListener("click", (event) => {
          if (!event.target.closest("a, button")) group.button.click();
        });
      }
      return group;
    });
    const choiceRows = groups.flatMap((g) => [g.tr, ...g.enchantTrs]);
    function showGroup(group, eventOpen) {
      // A search that matched one of the enchanted cards opens the list too.
      const q = needle();
      const hit = q && group.choice.enchants.some((x) => `${pretty(x.card)} ${pretty(x.enchantment)}`.toLowerCase().includes(q));
      const open = eventOpen && (memory.enchantsOpen.has(group.choice.key) || Boolean(hit));
      group.tr.hidden = !eventOpen;
      group.button?.setAttribute("aria-expanded", String(open));
      group.tr.classList.toggle("open", open);
      for (const tr of group.enchantTrs) tr.hidden = !open;
    }
    const setOpen = (open) => {
      toggle.setAttribute("aria-expanded", String(open));
      head.classList.toggle("open", open);
      for (const group of groups) showGroup(group, open);
    };
    head.addEventListener("click", (event) => {
      if (event.target.closest("a")) return;
      const open = !memory.open.has(head.dataset.id);
      if (open) memory.open.add(head.dataset.id);
      else memory.open.delete(head.dataset.id);
      setOpen(open);
      updateExpandAll();
    });
    head.dataset.id = event.id;
    head.setOpen = setOpen;
    const list = [head, ...choiceRows];
    eventRows.set(event.id, list);
    return list;
  }

  let visible = [];
  const needle = () => memory.search.trim().toLowerCase();
  function draw() {
    const q = needle();
    visible = events.filter((event) => !q || event.text.includes(q));
    const key = memory.sort;
    const direction = memory.ascending ? 1 : -1;
    if (key === "name") visible.sort((a, b) => collator.compare(a.name, b.name) * direction);
    else visible.sort((a, b) => (a[key] - b[key]) * direction || b.seen - a.seen);
    headerCells.forEach((th, i) => {
      th.setAttribute("aria-sort", COLUMNS[i][0] === key ? (memory.ascending ? "ascending" : "descending") : "none");
    });
    tbody.replaceChildren(
      ...visible.flatMap((event) => {
        const list = rowsFor(event);
        // A search that matched a choice opens its event, so the match is in view.
        const choiceHit = q && !event.name.toLowerCase().includes(q);
        list[0].setOpen(memory.open.has(event.id) || Boolean(choiceHit));
        return list;
      }),
    );
    count.textContent =
      visible.length === events.length
        ? `${nf.format(events.length)} events`
        : `${nf.format(visible.length)} of ${nf.format(events.length)} events`;
    updateExpandAll();
  }

  const expandAll = el("button", { type: "button" });
  function updateExpandAll() {
    const allOpen = visible.length > 0 && visible.every((event) => memory.open.has(event.id));
    expandAll.textContent = allOpen ? "Collapse all" : "Expand all";
    expandAll.onclick = () => {
      for (const event of visible) {
        if (allOpen) memory.open.delete(event.id);
        else memory.open.add(event.id);
      }
      draw();
    };
  }

  const searchInput = el("input", {
    type: "search",
    placeholder: "Search events or choices...",
    "aria-label": "Search events or choices",
    value: memory.search,
  });
  searchInput.addEventListener("input", () => {
    memory.search = searchInput.value;
    draw();
  });

  const headRow = el("tr");
  COLUMNS.forEach(([key, label, title]) => {
    const th = el("th", { scope: "col", tabindex: "0", text: label, title });
    const sort = () => {
      if (memory.sort === key) memory.ascending = !memory.ascending;
      else {
        memory.sort = key;
        memory.ascending = key === "name";
      }
      draw();
    };
    th.addEventListener("click", sort);
    th.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        sort();
      }
    });
    headerCells.push(th);
    headRow.append(th);
  });

  draw();
  swapView(
    host,
    el("div", { class: "table-tools" }, searchInput, expandAll, count),
    el("div", { class: "table-wrap" }, el("table", { class: "events-table" }, el("thead", {}, headRow), tbody)),
    el("p", {
      class: "hint",
      text: `Click an event to see its choices, and a choice's "Enchanted cards" to see which cards it enchanted. Win % is the run win rate: of runs that met the event, of the visits where a choice was made, or of the times that card got that enchantment. ★ marks the best one made at least ${EVENT_BEST_MIN} times. Min sample applies to the event.`,
    }),
  );
}

// ---------- data loading ----------
// Its own counter, not state.loadId: a tab switch (which leaves the overview alone) mustn't throw away
// an overview still loading for new filters.
let overviewLoad = 0;
async function renderOverview() {
  const loadId = ++overviewLoad;
  const [o] = await statsApi(`/api/table/overview?${statsQuery()}`);
  if (loadId !== overviewLoad) return;
  const runsLabel = { multi: "Multiplayer runs", all: "Solo + multiplayer runs" }[activeFilters().mode] || "Solo runs";
  const counted = $("fAbandoned").value !== "exclude";
  const items = [
    [runsLabel, nf.format(o.runs)],
    ["Wins", nf.format(o.wins)],
    ["Win rate", `${o.win_pct}%`],
    ["Avg run length", `${o.avg_minutes} min`],
  ];
  // Abandoned runs count as losses by default; the switch on this card leaves them out of every stat
  // (not achievements, which always count them).
  // The switch sits beside the number, so this card is no taller than the others.
  const abandonedCard = el(
    "div",
    { class: "stat stat-abandoned" },
    el(
      "div",
      { class: "stat-head" },
      el("b", { text: nf.format(o.abandoned) }),
      el(
        "button",
        {
          type: "button",
          class: "stat-toggle",
          role: "switch",
          "aria-checked": String(counted),
          "aria-label": "Count abandoned runs as losses",
          title: counted
            ? "Abandoned runs count as losses. Click to leave them out of the stats."
            : "Abandoned runs are left out. Click to count them as losses.",
          onclick: () => {
            $("fAbandoned").value = counted ? "exclude" : "";
            refreshStats();
          },
        },
        el("span", { class: "switch-track", "aria-hidden": "true" }, el("span", { class: "switch-knob" })),
      ),
    ),
    el("span", { text: counted ? "Abandoned (counted as losses)" : "Abandoned (not counted)" }),
  );
  $("overview").replaceChildren(
    ...items.map(([label, value]) =>
      el("div", { class: "stat" }, el("b", { text: value }), el("span", { text: label })),
    ),
    abandonedCard,
  );
}

// Card rarity and colour (Ironclad, Silent, ..., Colorless) are fixed game data from the wiki card
// list, kept in a static file and added to card tables as "Color" and "Rarity" columns after the name.
const RARITY_ORDER = ["Basic", "Common", "Uncommon", "Rare", "Ancient", "Event", "Status", "Curse", "Quest", "Token"];
const rarityRank = (value) => {
  const i = RARITY_ORDER.indexOf(value);
  return i < 0 ? RARITY_ORDER.length : i;
};
let cardInfo = null;
function loadCardInfo() {
  cardInfo ||= fetch("card-info.json?v=1")
    .then((res) => (res.ok ? res.json() : {}))
    .catch(() => ({}));
  return cardInfo;
}
async function withCardInfo(rows) {
  if (!rows.length || !("card" in rows[0])) return rows;
  const info = await loadCardInfo();
  return rows.map((row) => {
    const out = {};
    for (const [key, value] of Object.entries(row)) {
      out[key] = value;
      if (key === "card") {
        out.color = info[value]?.[1] ?? null;
        out.rarity = info[value]?.[0] ?? null;
      }
    }
    return out;
  });
}

async function renderView(loadId) {
  const host = $("view");
  host.setAttribute("aria-busy", "true");
  host.classList.add("loading");
  try {
    const tab = state.tabs.find((t) => t.id === state.tab);
    const character = $("fChar").value;
    const trends = tab?.kind === "trends";
    // With one character picked, the play-rate chart still needs everyone's runs (same other filters).
    // Trends also shows the top cards and relics, from the Card WR and Relic WR statistics.
    const events = tab?.kind === "events";
    // Tables shown under this one on the same tab (Characters/Asc: ascensions under characters).
    const below = tab?.below || [];
    // The same URLs a hover on the tab button prefetches (tabRequests), through the same memory.
    const query = statsQuery();
    const [rows, allRows, cardRows, relicRows, enchantRows, eventData, belowRows] = await Promise.all([
      statsApi(`/api/table/${state.tab}?${query}`),
      trends && character
        ? statsApi(`/api/table/${state.tab}?${statsQuery({ allCharacters: true })}`)
        : null,
      trends ? statsApi(`/api/table/card_win_rate?${query}`).catch(() => []) : null,
      trends ? statsApi(`/api/table/relic_win_rate?${query}`).catch(() => []) : null,
      // Events also lists which cards their enchantments went on.
      events ? statsApi(`/api/table/choice_cards?${query}`).catch(() => []) : null,
      // ...and each event's picture and wiki text.
      events ? loadEventInfo() : null,
      Promise.all(below.map((other) => statsApi(`/api/table/${other.id}?${query}`))),
    ]);
    let shown = tab?.kind === "trends" ? rows : await withCardInfo(rows);
    // Solo runs have no teammates, so an all-solo table leaves that column out.
    if (shown.length && "teammates" in shown[0] && shown.every((row) => !row.teammates))
      shown = shown.map(({ teammates, ...row }) => row);
    if (tab?.kind !== "trends") await loadSteamNames(shown);
    if (loadId !== state.loadId) return;
    if (tab?.kind === "trends")
      renderTrends(rows, host, {
        character,
        allRows,
        cardRows,
        relicRows,
        minRuns: Number($("fMin").value) || 1,
      });
    else if (events) renderEvents(rows, host, enchantRows || [], eventData || {});
    else if (tab?.kind === "synergies") renderSynergies(rows, host);
    else if (tab?.kind === "upgrades") renderUpgrades(shown, host);
    else if (tab?.kind === "tiers") renderTiers(rows, host);
    else if (below.length) {
      // Each table in its own section, with its heading, swapped in together. Card tables get their
      // colour and rarity columns like any other. The Compare tool goes on the first table of its kind
      // only (Card WR & PR: its panel already shows both win and pick rate).
      const belowShown = await Promise.all(belowRows.map(withCardInfo));
      if (loadId !== state.loadId) return;
      const comparing = new Set();
      const sections = [
        { id: state.tab, title: tab.heading || tab.title, rows: shown },
        ...below.map((other, i) => ({ ...other, rows: belowShown[i] })),
      ].map(({ id, title, rows: tableRows }) => {
        const section = el("section", { class: "stacked-table", "aria-label": title });
        const body = el("div");
        const kind = COMPARE_TABS[id];
        renderTable(tableRows, body, id, { compare: !kind || !comparing.has(kind) });
        if (kind) comparing.add(kind);
        section.append(el("h3", { class: "stacked-title", text: title }), body);
        return section;
      });
      swapView(host, ...sections);
    } else renderTable(shown, host);
  } catch (error) {
    if (loadId !== state.loadId) return;
    swapView(host, el("div", { class: "err", text: error.message }));
  } finally {
    if (loadId === state.loadId) {
      host.removeAttribute("aria-busy");
      host.classList.remove("loading");
    }
  }
}

function fillSelect(select, values, labelFor, allLabel) {
  const previous = select.value;
  select.replaceChildren(
    el("option", { value: "", text: allLabel }),
    ...values.map((value) =>
      el("option", { value: String(value), text: labelFor(value) }),
    ),
  );
  select.value = values.map(String).includes(previous) ? previous : "";
}

// The game's areas in the order they are played (game-data.js). The key is what the server stores
// in run_acts.area.
const AREA_NAMES = Object.fromEntries(GAME_DATA.areas.map((a) => [a.id, a.name]));

async function fillFilters() {
  fillSelect(
    $("fArea"),
    Object.keys(AREA_NAMES),
    (area) => AREA_NAMES[area],
    "All areas",
  );
  const filters = await api(`/api/filters?${scopeParams()}`);
  state.characters = filters.characters;
  renderCharacterPicker();
  fillSelect(
    $("fAsc"),
    filters.ascensions,
    (a) => `Ascension ${a}`,
    "All ascensions",
  );
  // Newest patch first; version numbers compare numerically (0.100 after 0.99).
  fillSelect(
    $("fPatch"),
    [...filters.patches].sort((a, b) => collator.compare(b, a)),
    (patch) => patch,
    "All patches",
  );
}

async function updateStatus() {
  const s = await api(`/api/status?${scopeParams()}`);
  setStatus(`${nf.format(s.runs)} runs in ${viewLabel()}`);
}

// Reloads everything. withFilters: false when the dropdown options were just loaded (page start).
async function refresh({ withFilters = true } = {}) {
  const loadId = ++state.loadId;
  try {
    if (withFilters) await fillFilters();
    if (loadId !== state.loadId) return;
    writeHash();
    await Promise.all([
      renderOverview(),
      renderView(loadId),
      updateStatus(),
    ]);
    state.lastRefresh = Date.now();
  } catch (error) {
    if (loadId !== state.loadId) return;
    // A profile that no longer exists falls back to the combined view.
    if (state.view.scope === "profile" && /not found/i.test(error.message)) {
      setView("global");
      return;
    }
    $("view").replaceChildren(el("div", { class: "err", text: error.message }));
    setStatus(error.message, "warn");
  }
}

// Only the table and overview depend on filters/tabs, so skip refetching dropdown options.
// withOverview: false when only the tab changed (the overview cards don't depend on it).
function refreshStats({ withOverview = true } = {}) {
  const loadId = ++state.loadId;
  writeHash();
  if (withOverview) renderOverview().catch((error) => setStatus(error.message, "warn"));
  renderView(loadId);
}

// ---------- tabs ----------
// Where a relic came from, as stored in run_relics.origin (see lib/relics.js). Only Relic WR uses it.
// "All Ancients" is every act 2 and 3 Ancient; Neow is the act 1 one. (The server also understands
// SHOP, ELITE, BOSS, TREASURE, EVENT, REST and OTHER; they just have no dropdown.)
const ANCIENT_NAMES = GAME_DATA.ancients;
const RELIC_SOURCES = {
  NEOW: "Neow",
  ANCIENT: "All Ancients",
  ...Object.fromEntries(ANCIENT_NAMES.map((name) => [`ANCIENT_${name.toUpperCase()}`, name])),
  NOT_ANCIENT: "No Neow or Ancients", // every other relic: shops, chests, fights, events...
};

const relicSourceOptions = () => [
  el("option", { value: "", text: "All relics" }),
  ...Object.entries(RELIC_SOURCES).map(([value, text]) => el("option", { value, text })),
];

// The visible dropdown, shown in the table toolbar on the Relic WR tab. The hidden #fSource keeps the
// value (so the URL, Reset and stats requests treat it like any other filter).
function relicSourceSelect() {
  const select = el(
    "select",
    { "aria-label": "Relic source", title: "Where the relic came from: Neow, an Ancient, or anywhere else. Starting relics are never counted." },
    ...relicSourceOptions(),
  );
  select.value = $("fSource").value;
  select.addEventListener("change", () => {
    $("fSource").value = select.value;
    refreshStats();
  });
  return select;
}

// Opens a statistics tab (also used by the "See every card/relic" links on Trends).
function setTab(id) {
  if (!state.tabs.some((tab) => tab.id === id)) return;
  state.tab = id;
  tableMemory.clear();
  renderTabs();
  refreshStats({ withOverview: false }); // the overview cards don't depend on the tab
  $("tabs").scrollIntoView({ block: "nearest" });
}

// Pointing at (or tabbing to) a tab button starts loading its statistics, so they are often ready by
// the click. Only that tab's own requests, once per filter set (statsApi remembers them).
function prefetchTab(tab) {
  if (tab.id === state.tab) return;
  for (const url of tabRequests(tab)) statsApi(url).catch(() => {});
}

function renderTabs() {
  const tabs = state.tabs.filter(tabAllowed);
  $("tabs").replaceChildren(
    ...tabs.map((tab) =>
      el("button", {
        type: "button",
        class: tab.id === state.tab ? "on" : "",
        "aria-pressed": String(tab.id === state.tab),
        text: tab.title,
        onclick: () => setTab(tab.id),
        onpointerenter: () => prefetchTab(tab),
        onfocus: () => prefetchTab(tab),
      }),
    ),
  );
}

// ---------- scope / profile switching ----------
function renderScope() {
  const { scope, profile } = state.view;
  const viewingOther = scope === "profile" && profile && profile.id !== state.me?.id;
  const onAchievements = state.page === "achievements";
  const viewingMe = scope === "profile" && !viewingOther && !onAchievements;

  $("globalScope").setAttribute("aria-pressed", String(scope === "global" && !onAchievements));
  $("profileScope").hidden = !state.me;
  $("profileScope").setAttribute("aria-pressed", String(viewingMe));
  // Badges can be viewed for my own profile and for anyone else's.
  $("achievementsScope").hidden = !state.me && !viewingOther;
  $("achievementsScope").setAttribute("aria-pressed", String(onAchievements));
  $("statsPage").hidden = onAchievements;
  $("achievementsPage").hidden = !onAchievements;
  $("otherScope").hidden = !viewingOther;
  if (viewingOther) {
    // On their badges the chip goes back to their stats; on their stats it goes back to everyone.
    $("otherScope").textContent = onAchievements ? profile.username : `${profile.username} ✕`;
    $("otherScope").title = onAchievements ? `Back to ${profile.username}'s stats` : "Back to everyone";
    $("otherScope").setAttribute("aria-pressed", String(!onAchievements));
  }
  $("achievementsScope").textContent = viewingOther ? `${profile.username}'s achievements` : "Personal achievements";

  // Mode filter and Teammates tab only on a profile. Leaving the Teammates tab for Everyone goes to
  // the first tab instead.
  $("modeFilter").hidden = !multiplayerAllowed();
  fixTab();
  if (state.tabs.length) renderTabs();

  $("signInButton").hidden = Boolean(state.me);
  $("createProfileButton").hidden = Boolean(state.me);
  $("signOutButton").hidden = !state.me;
  $("settingsButton").hidden = !state.me;
  $("importRunButton").hidden = !state.me;
  $("runFiles").disabled = !state.me || state.importing;
  $("importRunButton").classList.toggle("disabled", state.importing);
}

function setView(target, profile) {
  state.page = "stats";
  if (target === "global") state.view = { scope: "global", profile: null };
  else if (target === "me" && state.me)
    state.view = { scope: "profile", profile: state.me };
  else if (target === "other")
    state.view = { scope: "profile", profile };
  else state.view = { scope: "global", profile: null };
  renderScope();
  return refresh();
}

const searchBox = {
  results: [],
  active: -1,
};

function closeResults() {
  $("profileResults").hidden = true;
  searchBox.active = -1;
}

function highlightResult() {
  [...$("profileResults").children].forEach((item, i) =>
    item.classList.toggle("active", i === searchBox.active),
  );
}

function choosePlayer(player) {
  closeResults();
  $("profileSearch").value = "";
  if (state.me && player.id === state.me.id) setView("me");
  else setView("other", { id: player.id, username: player.username });
}

const searchPlayers = debounce(async () => {
  const query = $("profileSearch").value.trim();
  try {
    const found = await api(`/api/profiles?q=${encodeURIComponent(query)}`);
    if ($("profileSearch").value.trim() !== query) return; // stale
    searchBox.results = found;
    searchBox.active = found.length ? 0 : -1;
    $("profileResults").replaceChildren(
      ...(found.length
        ? found.map((player) =>
            el("li", {
              role: "option",
              text: `${player.username} · ${nf.format(player.runs)} ${player.runs === 1 ? "run" : "runs"}`,
              onmousedown: (event) => {
                event.preventDefault();
                choosePlayer(player);
              },
            }),
          )
        : [
            el("li", {
              class: "none",
              text: query ? "No players found" : "No profiles yet",
            }),
          ]),
    );
    $("profileResults").hidden = false;
    highlightResult();
  } catch (error) {
    setStatus(error.message, "warn");
  }
}, 250);

// ---------- personal achievements ----------
// A page of its own (it replaces the filters, cards and tabs) for the signed-in player's badges.
// The server decides what is earned (lib/achievements.js).
// SVG_NS comes from trends.js, which loads first.
function svgIcon(...shapes) {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 48 48");
  svg.setAttribute("aria-hidden", "true");
  for (const [tag, attrs] of shapes) {
    const shape = document.createElementNS(SVG_NS, tag);
    for (const [key, value] of Object.entries(attrs)) shape.setAttribute(key, value);
    svg.append(shape);
  }
  return svg;
}
const STROKE = { fill: "none", stroke: "currentColor", "stroke-width": 3.5, "stroke-linecap": "round", "stroke-linejoin": "round" };
const BADGE_ICONS = {
  all_a10: () =>
    el("img", { src: `img/ascension/${ASCENSION_MAX}.png`, alt: "", width: ASCENSION_SIZE[0] * 1.4, height: ASCENSION_SIZE[1] * 1.4 }),
  // Two arrows chasing each other round a circle.
  rotating_streak: () =>
    svgIcon(
      ["path", { ...STROKE, d: "M38 18a15 15 0 0 0-26-3" }],
      ["path", { ...STROKE, d: "M10 30a15 15 0 0 0 26 3" }],
      ["path", { ...STROKE, d: "M12 7v8h8" }],
      ["path", { ...STROKE, d: "M36 41v-8h-8" }],
    ),
  // A stopwatch.
  speedrunner: () =>
    svgIcon(
      ["circle", { ...STROKE, cx: 24, cy: 27, r: 15 }],
      ["path", { ...STROKE, d: "M20 6h8M24 6v6M24 27l6-6M37 13l3-3" }],
    ),
};

function badgeCard(badge, allCharacters) {
  const done = new Set(badge.characters);
  const earnedOn = badge.earnedAt ? ` on ${new Date(badge.earnedAt).toLocaleDateString()}` : "";
  // Outdated: earned under an earlier requirement (before a new character was added). Still earned.
  const card = el(
    "article",
    { class: `badge ${badge.earned ? "earned" : "locked"}${badge.outdated ? " outdated" : ""}` },
    el("div", { class: "badge-medal" }, BADGE_ICONS[badge.id]?.() || null),
    el(
      "h3",
      {},
      badge.name,
      badge.outdated
        ? el("span", { class: "outdated-tag", text: "Outdated", title: badge.outdatedNote || "" })
        : null,
    ),
    el("p", { class: "badge-desc", text: badge.description }),
    el("p", {
      class: "badge-status",
      text: badge.earned ? `Earned${earnedOn} · ${badge.progress}` : badge.progress,
    }),
    badge.outdated ? el("p", { class: "badge-outdated", text: badge.outdatedNote }) : null,
  );
  if (badge.id !== "speedrunner" && allCharacters.length) {
    card.append(
      el(
        "div",
        { class: "badge-chars" },
        ...sortCharacters(allCharacters).map((c) => {
          const logo = characterLogo(c, 0.6) || el("span", { text: pretty(c) });
          const wrap = el("span", { class: done.has(c) ? "have" : "missing", title: `${pretty(c)}${done.has(c) ? "" : " (not yet)"}` }, logo);
          return wrap;
        }),
      ),
    );
  }
  return card;
}

// The player whose profile is open when it isn't the signed-in one (null on Everyone and on my own).
const otherProfile = () => {
  const { scope, profile } = state.view;
  return scope === "profile" && profile && profile.id !== state.me?.id ? profile : null;
};

// Badges of the player being viewed: someone else's profile when one is open, otherwise my own.
async function showAchievements() {
  const other = otherProfile();
  if (!other && !state.me) return setView("global");
  if (!other) state.view = { scope: "profile", profile: state.me };
  state.page = "achievements";
  state.loadId++; // drop any stats still loading
  renderScope();
  writeHash();
  const page = $("achievementsPage");
  page.replaceChildren(el("div", { class: "empty", text: "Loading achievements..." }));
  try {
    const data = await api(`/api/achievements?scope=profile${other ? `&profileId=${other.id}` : ""}`);
    if (state.page !== "achievements") return;
    const earned = data.badges.filter((b) => b.earned).length;
    updateStatus().catch(() => {});
    page.replaceChildren(
      el("h2", { class: "achievements-title", text: `${data.profile.username}'s achievements` }),
      el("p", { class: "hint", text: `${earned} of ${data.badges.length} earned. Abandoned runs count as losses.` }),
      el("div", { class: "badges" }, ...data.badges.map((badge) => badgeCard(badge, data.characters))),
    );
  } catch (error) {
    page.replaceChildren(el("div", { class: "err", text: error.message }));
  }
}

// ---------- account ----------
function setAccountMode(mode) {
  state.accountMode = mode;
  const register = mode === "register";
  $("accountTitle").textContent = register ? "Create profile" : "Sign in";
  $("accountSubmit").textContent = register ? "Create profile" : "Sign in";
  $("accountSwitch").textContent = register
    ? "Have an account? Sign in"
    : "New here? Create profile";
  $("accountPassword").autocomplete = register
    ? "new-password"
    : "current-password";
}

function openAccountPanel(mode) {
  setAccountMode(mode);
  $("accountPanel").hidden = false;
  $("accountMessage").textContent = "";
  $("accountUsername").focus();
}

function closeAccountPanel() {
  $("accountPanel").hidden = true;
  $("accountPassword").value = "";
}

async function submitAccount(event) {
  event.preventDefault();
  const submit = $("accountSubmit");
  submit.disabled = true;
  $("accountMessage").textContent = "Working...";
  try {
    const result = await api(`/api/${state.accountMode}`, {
      method: "POST",
      body: JSON.stringify({
        username: $("accountUsername").value.trim(),
        password: $("accountPassword").value,
      }),
    });
    state.me = result.profile;
    closeAccountPanel();
    $("accountUsername").value = "";
    await setView("me");
  } catch (error) {
    $("accountMessage").textContent = error.message;
  } finally {
    submit.disabled = false;
  }
}

async function signOut() {
  try {
    await api("/api/logout", { method: "POST" });
    state.me = null;
    closeSettings();
    await setView("global");
  } catch (error) {
    setStatus(error.message, "warn");
  }
}

// ---------- account settings (change password, delete account) ----------
function settingsMessage(id, text, kind = "") {
  $(id).textContent = text;
  $(id).className = `hint ${kind}`;
}

function openSettings() {
  closeAccountPanel();
  for (const id of ["passwordMessage", "deleteMessage"]) settingsMessage(id, "");
  $("passwordUsername").value = state.me?.username || "";
  $("settingsPanel").hidden = false;
  $("currentPassword").focus();
}

function closeSettings() {
  $("settingsPanel").hidden = true;
  for (const id of ["currentPassword", "newPassword", "deletePassword"]) $(id).value = "";
  $("deleteConfirm").checked = false;
}

// Runs one settings form's request, with its button disabled and errors shown under the form.
async function submitSettings(event, messageId, work) {
  event.preventDefault();
  const button = event.target.querySelector("button[type=submit]");
  button.disabled = true;
  settingsMessage(messageId, "Working...");
  try {
    await work();
  } catch (error) {
    settingsMessage(messageId, error.message, "err");
  } finally {
    button.disabled = false;
  }
}

function submitPassword(event) {
  return submitSettings(event, "passwordMessage", async () => {
    await api("/api/password", {
      method: "POST",
      body: JSON.stringify({
        currentPassword: $("currentPassword").value,
        newPassword: $("newPassword").value,
      }),
    });
    $("currentPassword").value = "";
    $("newPassword").value = "";
    settingsMessage("passwordMessage", "Password changed. Your other devices have been signed out.", "ok");
  });
}

function submitDelete(event) {
  return submitSettings(event, "deleteMessage", async () => {
    await api("/api/delete-account", {
      method: "POST",
      body: JSON.stringify({ password: $("deletePassword").value }),
    });
    state.me = null;
    state.dataVersion = Date.now(); // skip cached statistics that still include the deleted runs
    statsMemory.clear();
    closeSettings();
    await setView("global");
    setStatus("Your account and its runs have been deleted.", "live");
  });
}

// ---------- import ----------
// The Steam id found in every multiplayer run of the selection, if exactly one is (same rule as the
// server's inferSelfId). Solo runs list player id 1, so only multiplayer files have 17-digit ids.
async function inferSteamId(files, maxBytes) {
  const counts = new Map();
  let multi = 0;
  for (const file of files) {
    if (file.size > maxBytes) continue;
    let text;
    try {
      text = await file.text();
    } catch {
      continue; // unreadable files are counted as invalid by the import itself
    }
    const ids = new Set([...text.matchAll(/"(?:id|player_id)"\s*:\s*"?(7656\d{13})\b/g)].map((m) => m[1]));
    if (ids.size < 2) continue;
    multi++;
    for (const id of ids) counts.set(id, (counts.get(id) || 0) + 1);
  }
  const everywhere = [...counts].filter(([, n]) => n === multi).map(([id]) => id);
  return multi >= 2 && everywhere.length === 1 ? everywhere[0] : null;
}
async function importFiles(files) {
  if (!state.me) {
    setStatus("Create a profile or sign in before importing runs.", "warn");
    openAccountPanel("register");
    return;
  }
  if (state.importing) return;
  const runFiles = [...files].filter((file) =>
    file.name.toLowerCase().endsWith(".run"),
  );
  if (!runFiles.length) {
    setStatus("No .run files found in that selection.", "warn");
    return;
  }

  state.importing = true;
  renderScope();
  const totals = {
    imported: 0,
    duplicate: 0,
    multiplayer: 0,
    invalid: 0,
    abandoned: 0,
    coop: 0,
  };
  const maxBatchBytes = 3 * 1024 * 1024;
  let batch = [];
  let batchBytes = 2;
  let processed = 0;
  // Multiplayer runs are stored from your side, so the server needs your Steam id. Picking the Steam
  // folder (or anything above it) puts it in the path: .../steam/7656119.../profile1/saves/history.
  // Otherwise it is the one player in all of the selected multiplayer runs (worked out over the whole
  // selection first, since a single batch may only hold runs with the same teammate).
  const pathIds = new Set(
    runFiles
      .map((file) => (file.webkitRelativePath || "").match(/(?:^|\/)(7656\d{13})(?:\/|$)/)?.[1])
      .filter(Boolean),
  );
  let playerId = pathIds.size === 1 ? [...pathIds][0] : null;
  if (!playerId) {
    setStatus("Reading runs...");
    playerId = await inferSteamId(runFiles, maxBatchBytes);
  }

  const sendBatch = async () => {
    if (!batch.length) return;
    const result = await api("/api/import", {
      method: "POST",
      body: JSON.stringify(playerId ? { runs: batch, playerId } : batch),
    });
    for (const key of Object.keys(totals)) totals[key] += result[key] || 0;
    state.dataVersion = Date.now();
    statsMemory.clear();
    batch = [];
    batchBytes = 2;
  };

  try {
    for (const file of runFiles) {
      processed++;
      setStatus(`Importing ${processed} of ${runFiles.length}...`);
      // file.size is a close, cheap estimate of the JSON payload size.
      if (file.size + 1 > maxBatchBytes) {
        totals.invalid++;
        continue;
      }
      let run;
      try {
        // Steam ids (17 digits) don't fit in a JS number, so they're turned into strings first.
        run = JSON.parse(
          (await file.text()).replace(/("(?:id|player_id)"\s*:\s*)(\d{16,})/g, '$1"$2"'),
        );
      } catch {
        totals.invalid++;
        continue;
      }
      if (batch.length && batchBytes + file.size + 1 > maxBatchBytes)
        await sendBatch();
      batch.push(run);
      batchBytes += file.size + 1;
    }
    await sendBatch();
    const notes = [];
    if (totals.coop) notes.push(`${totals.coop} multiplayer`);
    if (totals.abandoned) notes.push(`${totals.abandoned} abandoned, counted as losses`);
    const parts = [
      notes.length ? `${totals.imported} imported (${notes.join("; ")})` : `${totals.imported} imported`,
    ];
    if (totals.duplicate) parts.push(`${totals.duplicate} already added`);
    if (totals.multiplayer)
      parts.push(
        `${totals.multiplayer} multiplayer skipped (couldn't tell which player is you; import your whole history folder, or the Steam folder above it)`,
      );
    if (totals.invalid) parts.push(`${totals.invalid} invalid`);
    await setView("me");
    setStatus(`Done: ${parts.join(", ")}.`, "live");
  } catch (error) {
    setStatus(
      `Import stopped: ${error.message} (${totals.imported} imported so far)`,
      "warn",
    );
  } finally {
    state.importing = false;
    renderScope();
  }
}

// ---------- startup ----------
function resetFilters() {
  for (const id of Object.values(FILTER_INPUTS)) $(id).value = "";
  $("fMin").value = 1;
  renderCharacterPicker();
  fixTab();
  if (state.tabs.length) renderTabs();
  refreshStats();
}

function wireEvents() {
  $("globalScope").addEventListener("click", () => setView("global"));
  $("profileScope").addEventListener("click", () => setView("me"));
  $("achievementsScope").addEventListener("click", showAchievements);
  $("otherScope").addEventListener("click", () =>
    state.page === "achievements" && otherProfile() ? setView("other", otherProfile()) : setView("global"),
  );
  $("signInButton").addEventListener("click", () => openAccountPanel("login"));
  $("createProfileButton").addEventListener("click", () =>
    openAccountPanel("register"),
  );
  $("accountSwitch").addEventListener("click", () =>
    setAccountMode(state.accountMode === "login" ? "register" : "login"),
  );
  $("accountClose").addEventListener("click", closeAccountPanel);
  $("accountForm").addEventListener("submit", submitAccount);
  $("signOutButton").addEventListener("click", signOut);
  $("settingsButton").addEventListener("click", () =>
    $("settingsPanel").hidden ? openSettings() : closeSettings(),
  );
  $("settingsClose").addEventListener("click", closeSettings);
  $("passwordForm").addEventListener("submit", submitPassword);
  $("deleteForm").addEventListener("submit", submitDelete);

  setupCardPreview();
  wireRunPage();
  const onFilter = () => refreshStats();
  $("fMode").addEventListener("change", () => {
    fixTab();
    if (state.tabs.length) renderTabs();
    refreshStats();
  });
  $("fAsc").addEventListener("change", onFilter);
  $("fPatch").addEventListener("change", onFilter);
  $("fArea").addEventListener("change", onFilter);
  $("fMin").addEventListener("input", debounce(onFilter, 300));
  $("resetFilters").addEventListener("click", resetFilters);

  const search = $("profileSearch");
  search.addEventListener("input", searchPlayers);
  search.addEventListener("focus", searchPlayers);
  search.addEventListener("blur", closeResults);
  search.addEventListener("keydown", (event) => {
    const count = searchBox.results.length;
    if (event.key === "Escape") {
      closeResults();
    } else if (event.key === "ArrowDown" && count) {
      event.preventDefault();
      searchBox.active = (searchBox.active + 1) % count;
      highlightResult();
    } else if (event.key === "ArrowUp" && count) {
      event.preventDefault();
      searchBox.active = (searchBox.active - 1 + count) % count;
      highlightResult();
    } else if (event.key === "Enter" && searchBox.active >= 0) {
      event.preventDefault();
      choosePlayer(searchBox.results[searchBox.active]);
    }
  });

  const runFiles = $("runFiles");
  runFiles.addEventListener("change", () => {
    importFiles([...runFiles.files]);
    runFiles.value = "";
  });

  // Drag-and-drop import with a visible drop target.
  let dragDepth = 0;
  const hasFiles = (event) => [...(event.dataTransfer?.types || [])].includes("Files");
  document.addEventListener("dragenter", (event) => {
    if (!hasFiles(event)) return;
    dragDepth++;
    $("dropOverlay").hidden = false;
  });
  document.addEventListener("dragleave", (event) => {
    if (!hasFiles(event)) return;
    dragDepth = Math.max(0, dragDepth - 1);
    if (!dragDepth) $("dropOverlay").hidden = true;
  });
  document.addEventListener("dragover", (event) => {
    if (hasFiles(event)) event.preventDefault();
  });
  document.addEventListener("drop", (event) => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    dragDepth = 0;
    $("dropOverlay").hidden = true;
    importFiles([...event.dataTransfer.files]);
  });

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !$("accountPanel").hidden) closeAccountPanel();
    if (event.key === "Escape" && !$("settingsPanel").hidden) closeSettings();
  });

  // Catch up after the tab has been in the background for a while.
  document.addEventListener("visibilitychange", () => {
    if (
      document.visibilityState === "visible" &&
      !state.importing &&
      Date.now() - state.lastRefresh > 2 * 60 * 1000
    )
      refresh();
  });
}

async function main() {
  wireEvents();
  setAccountMode("login");
  try {
    const [me, tabs] = await Promise.all([api("/api/me"), api("/api/tabs")]);
    state.me = me.profile;
    state.tabs = tabs;
  } catch (error) {
    setStatus(error.message, "warn");
    $("view").replaceChildren(el("div", { class: "err", text: error.message }));
    return;
  }

  const initial = readHash();
  if (initial.tab && state.tabs.some((tab) => tab.id === initial.tab))
    state.tab = initial.tab;
  else if (!state.tabs.some((tab) => tab.id === state.tab))
    state.tab = state.tabs[0]?.id;
  if (initial.view?.scope === "profile") state.view = initial.view;
  else if (initial.view?.scope === "me" && state.me)
    state.view = { scope: "profile", profile: state.me };

  // Filter dropdowns are filled from the server, then given the values from the URL.
  // (A value the dropdown doesn't offer, like an unknown relic source, is ignored by the select.)
  $("fSource").replaceChildren(...relicSourceOptions());
  renderScope();
  renderTabs();
  const filtersLoaded = await fillFilters().then(() => true, () => false);
  for (const [name, value] of Object.entries(initial.filters)) $(FILTER_INPUTS[name]).value = value;
  if (!$("fMin").value) $("fMin").value = 1;
  if (initial.filters.character) renderCharacterPicker();
  fixTab();
  renderTabs();
  if (initial.page === "achievements" && (state.me || initial.view?.scope === "profile")) {
    // The stats underneath load when the player goes back (through setView). With no player named in
    // the link these are my own badges (showAchievements sets the view); otherwise state.view is already
    // the other player.
    return showAchievements();
  }
  if (initial.run) openRun(initial.run);
  await refresh({ withFilters: !filtersLoaded });
}

main();
