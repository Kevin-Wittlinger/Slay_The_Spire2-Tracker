// Rebuilds public/event-info.json (event descriptions) and public/img/events/ (event pictures) from the
// Slay the Spire wiki.
//
//   npm run update:events
//
// The wiki's Events List (Slay_the_Spire_2:Events_List) is drawn from one data page,
// Module:Events/StS2_data: a Lua table with each event's name, acts, a short description, the game's
// own flavour text and its picture. This reads that page, turns the wiki markup into plain text, and
// writes one entry per event:
//   "EVENT.BRAIN_LEECH": ["Brain Leech", "Overgrowth, Underdocks, Hive", "You contract a Brain Leech...", "*thunk* A sharp pain...", "brain_leech.png"]
// (name, acts, description, flavour, picture). The Events tab shows it in the popup over an event (public/app.js).
// Pictures are saved in two sizes, both named after the event (EVENT.BRAIN_LEECH -> brain_leech.png):
// img/events/ for the popup and img/events/small/ for the table, so the tab doesn't load the big ones for
// every row. Files already there are kept (pass --force to download them all again). Run it after a game patch adds or changes
// events, then commit the files. It only reads from the wiki, never writes to it.
//
// The text comes from wiki editors, so the page only ever shows it as plain text (never as HTML).

const fs = require("fs");
const path = require("path");
const { toPlainText } = require("./update-relic-info");

const API = "https://slaythespire.wiki.gg/api.php";
const DATA_PAGE = "Module:Events/StS2_data";
const OUT = path.join(__dirname, "..", "public", "event-info.json");
const IMAGES = path.join(__dirname, "..", "public", "img", "events");
const HEADERS = { "User-Agent": "sts2-tracker-fan-site (event data refresh)" };
// Widths in pixels: twice what the page shows (160 in the popup, 40 in the table), for hi-dpi screens.
// The wiki makes the smaller copies itself.
const SIZES = [
  { dir: IMAGES, width: 320 },
  { dir: path.join(IMAGES, "small"), width: 80 },
];

// Wiki names whose game id isn't simply the name in capitals ("Brain Leech" -> EVENT.BRAIN_LEECH).
// A leading "The" is handled on its own: "The Trial" is stored under EVENT.TRIAL as well.
const GAME_IDS = {
  "The Merchant???": "EVENT.FAKE_MERCHANT",
  "Reflections snoitcelfeR": "EVENT.REFLECTIONS",
};

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms)); // be gentle with the wiki

async function wikiJson(params) {
  const url = new URL(API);
  url.search = new URLSearchParams({ ...params, format: "json" });
  const res = await fetch(url, { headers: HEADERS });
  if (!res.ok) throw new Error(`The wiki answered ${res.status}`);
  return res.json();
}

async function fetchDataPage() {
  const body = await wikiJson({ action: "query", prop: "revisions", rvprop: "content", rvslots: "main", titles: DATA_PAGE });
  const page = Object.values(body.query?.pages || {})[0];
  const text = page?.revisions?.[0]?.slots?.main?.["*"];
  if (!text) throw new Error(`Couldn't read ${DATA_PAGE} from the wiki`);
  return text;
}

// A Lua string literal's contents ("a \"b\"" -> a "b").
const luaString = (raw) => raw.replace(/\\(["'\\n])/g, (_, c) => (c === "n" ? " " : c));
const STRING = String.raw`"((?:[^"\\]|\\.)*)"`;

// The data page is `return { ["Name"] = { Name = "...", Act = {"1 - Overgrowth", ...} or "2 - Hive",
// Description = "...", Flavor = "...", Image = "File.png", ... }, ... }`. Each entry is read field by
// field; anything else in it is ignored.
function parseEvents(lua) {
  const events = [];
  const entry = new RegExp(String.raw`\[${STRING}\]\s*=\s*\{([\s\S]*?)\n\t?\},?`, "g");
  for (const [, key, body] of lua.matchAll(entry)) {
    const field = (name) => {
      const match = body.match(new RegExp(String.raw`\b${name}\s*=\s*${STRING}`));
      return match ? luaString(match[1]) : "";
    };
    const actList = body.match(/\bAct\s*=\s*\{([^}]*)\}/);
    const acts = actList
      ? [...actList[1].matchAll(new RegExp(STRING, "g"))].map((m) => luaString(m[1]))
      : [field("Act")].filter(Boolean);
    events.push({
      name: field("Name") || luaString(key),
      acts,
      description: field("Description"),
      flavor: field("Flavor"),
      image: field("Image"),
    });
  }
  return events;
}

// "Brain Leech" -> "EVENT.BRAIN_LEECH"; "Pael's ..." -> "EVENT.PAELS_..."
const eventId = (name) =>
  GAME_IDS[name] || `EVENT.${name.replace(/['’]/g, "").replace(/[^A-Za-z0-9]+/g, "_").replace(/^_|_$/g, "").toUpperCase()}`;

// The picture's file in img/events/, named after the event's id: "Brain Leech" -> brain_leech.png. Each
// event-info.json entry names its own picture, because some ids are kept in two spellings ("The Trial").
const pictureName = (name) => `${eventId(name).slice("EVENT.".length).toLowerCase()}.png`;

// "1 - Overgrowth" -> "Overgrowth"; no acts -> "All acts".
const actNames = (acts) => (acts.length ? acts.map((a) => a.replace(/^\s*\d+\s*-\s*/, "").trim()).join(", ") : "All acts");

// {{R2|Bing Bong}} and other templates -> their last argument ("Bing Bong"), then the relic script's
// markup-to-text rules ([[links]], ''italics'', tags...).
const plain = (wikitext) =>
  toPlainText(String(wikitext).replace(/\{\{[^{}|]*\|([^{}]*)\}\}/g, (_, args) => args.split("|").pop()).replace(/\{\{[^{}]*\}\}/g, ""));

// A copy of each picture at this width (made by the wiki), 50 files per request.
async function imageUrls(files, width) {
  const urls = new Map();
  for (let i = 0; i < files.length; i += 50) {
    const batch = files.slice(i, i + 50);
    const body = await wikiJson({
      action: "query",
      prop: "imageinfo",
      iiprop: "url",
      iiurlwidth: String(width),
      titles: batch.map((f) => `File:${f}`).join("|"),
    });
    // The wiki may rename titles (underscores, capitals); "normalized" maps them back.
    const back = new Map((body.query?.normalized || []).map((n) => [n.to, n.from]));
    for (const page of Object.values(body.query?.pages || {})) {
      const info = page.imageinfo?.[0];
      const asked = (back.get(page.title) || page.title).replace(/^File:/, "");
      if (info) urls.set(asked, info.thumburl || info.url);
    }
    await pause(500);
  }
  return urls;
}

async function main() {
  const force = process.argv.includes("--force");
  const events = parseEvents(await fetchDataPage());
  if (events.length < 10) throw new Error(`Only ${events.length} events found; has the wiki's data page changed shape?`);

  const info = {};
  for (const ev of events) {
    if (!ev.name) continue;
    const entry = [ev.name, actNames(ev.acts), plain(ev.description), plain(ev.flavor), ev.image ? pictureName(ev.name) : ""];
    info[eventId(ev.name)] = entry;
    // The wiki says "The Trial" where the game id is EVENT.TRIAL, so both spellings are kept.
    if (/^The /i.test(ev.name)) info[eventId(ev.name.replace(/^The /i, ""))] ||= entry;
  }
  const ids = Object.keys(info).sort();
  fs.writeFileSync(OUT, `{\n${ids.map((id) => `${JSON.stringify(id)}:${JSON.stringify(info[id])}`).join(",\n")}\n}\n`);
  console.log(`Wrote ${ids.length} events to ${path.relative(process.cwd(), OUT)}.`);

  const withPicture = events.filter((ev) => ev.image);
  for (const { dir, width } of SIZES) {
    fs.mkdirSync(dir, { recursive: true });
    const todo = withPicture
      .map((ev) => ({ file: ev.image, target: path.join(dir, pictureName(ev.name)) }))
      .filter((w) => force || !fs.existsSync(w.target));
    const urls = await imageUrls([...new Set(todo.map((w) => w.file))], width);
    let saved = 0;
    for (const { file, target } of todo) {
      const url = urls.get(file) || urls.get(file.replace(/_/g, " "));
      if (!url) {
        console.log(`No picture on the wiki for ${file}`);
        continue;
      }
      const res = await fetch(url, { headers: HEADERS });
      if (!res.ok) {
        console.log(`Skipped ${file} (${res.status})`);
        continue;
      }
      fs.writeFileSync(target, Buffer.from(await res.arrayBuffer()));
      saved++;
      await pause(300);
    }
    console.log(`${withPicture.length} event pictures on the wiki, ${saved} saved at ${width}px to ${path.relative(process.cwd(), dir)}.`);
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

module.exports = { parseEvents, eventId, plain, actNames };
