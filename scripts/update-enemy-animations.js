// Downloads the Slay the Spire 2 enemy idle animations from the wiki, shrinks them, and saves them as
// public/img/monsters/anim/<name>.webp, plus public/enemy-anims.json mapping each enemy picture to its file:
//
//   npm install --no-save sharp     (once: the image tool this script uses; not a site dependency)
//   npm run update:enemy-animations
//
// Hovering an enemy (Enemies tab, run page) shows the animation (public/app.js, setupCardPreview). The
// enemies are the pictures in public/img/monsters/ (ENCOUNTER.NIBBITS_WEAK -> nibbits.png). Each is matched
// to the wiki's "StS2_<Name>_Idle.webp" by name; group fights use one of their members (GROUPS below).
// An enemy without an animation falls back to the wiki's still picture "StS2_<Name>.png", and one with
// neither gets no popup.
//
// The wiki's animations are 1-7 MB, so each is cut to at most 180x180 pixels and every other frame (more
// for long ones, at most ~80 frames) - about 250 KB each. It only reads from the wiki and skips enemies it
// already has a file for; delete a file to fetch it again.

const fs = require("fs");
const path = require("path");

const API = "https://slaythespire.wiki.gg/api.php";
const ROOT = path.join(__dirname, "..", "public");
const MONSTERS = path.join(ROOT, "img", "monsters");
const OUT = path.join(MONSTERS, "anim");
const MAP_FILE = path.join(ROOT, "enemy-anims.json");
const HEADERS = { "User-Agent": "sts2-tracker-fan-site (enemy animation refresh)" };

const BOX = 180; // max width/height in pixels
const MAX_FRAMES = 80;
const QUALITY = 50;

// Pictures whose wiki name differs from the file name: group fights (shown by one member) and renames.
const GROUPS = {
  bowlbugs: "bowlbug_nectar",
  cubex_construct: "cubex_construct_square",
  cultists: "calcified_cultist",
  knights: "flail_knight",
  knight_gang: "spectral_knight",
  overgrowth_crawlers: "fuzzy_wurm_crawler",
  ruby_raiders: "axe_raider",
  scroll_of_biting: "scroll_of_biting_blue",
  scrolls_of_biting: "scroll_of_biting_blue",
  slimes: "leaf_slime_m",
  slithering_strangler: "slither_strangler",
  test_subject: "test_subject_phase_1",
  the_kin: "kin_priest",
  the_lost_and_forgotten: "the_lost",
  kaiser_crab: null, // the wiki only has the crab in separate parts, each very wide
};

function loadSharp() {
  try {
    return require("sharp");
  } catch {
    console.error("This script needs sharp. Install it without adding it to package.json:\n  npm install --no-save sharp");
    process.exit(1);
  }
}

async function wiki(params) {
  const url = new URL(API);
  url.search = new URLSearchParams({ format: "json", ...params });
  const res = await fetch(url, { headers: HEADERS });
  if (!res.ok) throw new Error(`The wiki answered ${res.status}`);
  return res.json();
}

// Every "StS2_<Name>_Idle.webp" on the wiki, keyed by lowercase <name>.
async function idleAnimations() {
  const found = new Map();
  let more = {};
  do {
    const json = await wiki({ action: "query", list: "allimages", aiprefix: "StS2", ailimit: "500", ...more });
    for (const image of json.query.allimages) {
      const match = image.name.match(/^StS2_(.+)_Idle\.webp$/);
      if (match) found.set(match[1].toLowerCase(), image.name);
    }
    more = json.continue || null;
  } while (more);
  return found;
}

async function fileUrl(title) {
  const json = await wiki({ action: "query", titles: `File:${title}`, prop: "imageinfo", iiprop: "url" });
  const page = Object.values(json.query?.pages || {})[0];
  return page?.imageinfo?.[0]?.url || null;
}

async function download(title) {
  const src = await fileUrl(title);
  const res = src && (await fetch(src, { headers: HEADERS }));
  return res?.ok ? Buffer.from(await res.arrayBuffer()) : null;
}

// Shrinks an animated WebP: smaller frames, and only every step-th frame (each shown step times longer).
async function shrinkAnimation(sharp, buffer) {
  const meta = await sharp(buffer, { animated: true }).metadata();
  const pages = meta.pages || 1;
  const step = Math.max(2, Math.ceil(pages / MAX_FRAMES));
  if (pages < step * 2) return shrinkStill(sharp, buffer); // too short to animate
  // Decoded once, all frames stacked top to bottom, then cut into the frames that are kept.
  const { data, info } = await sharp(buffer, { animated: true })
    .resize({ width: BOX, height: BOX, fit: "inside", withoutEnlargement: true })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const frameHeight = info.pageHeight || info.height / pages;
  const frameBytes = info.width * frameHeight * 4;
  const frames = [];
  for (let i = 0; i < pages; i += step) {
    const raw = data.subarray(i * frameBytes, (i + 1) * frameBytes);
    frames.push(await sharp(raw, { raw: { width: info.width, height: frameHeight, channels: 4 } }).png().toBuffer());
  }
  const delay = (meta.delay?.[0] || 50) * step;
  return sharp(frames, { join: { animated: true } })
    .webp({ quality: QUALITY, effort: 4, loop: 0, delay: frames.map(() => delay) })
    .toBuffer();
}

const shrinkStill = (sharp, buffer) =>
  sharp(buffer).resize({ width: BOX, height: BOX, fit: "inside", withoutEnlargement: true }).webp({ quality: 70 }).toBuffer();

// "the_lost" -> "The_Lost" (the wiki's file name style).
const wikiName = (key) => key.split("_").map((w) => w[0].toUpperCase() + w.slice(1)).join("_");

async function main() {
  const sharp = loadSharp();
  fs.mkdirSync(OUT, { recursive: true });
  const animations = await idleAnimations();
  const map = fs.existsSync(MAP_FILE) ? JSON.parse(fs.readFileSync(MAP_FILE, "utf8")) : {};
  const pictures = fs.readdirSync(MONSTERS).filter((f) => f.endsWith(".png")).map((f) => f.slice(0, -4));
  let added = 0;
  const missing = [];

  // Which wiki file each picture uses: its own name, without a plural "s" or a leading "the_", or its
  // group's member. Several pictures can share one file (nibbit.png and nibbits.png).
  const users = new Map(); // key -> pictures
  for (const picture of pictures) {
    const singular = picture.replace(/s$/, "");
    const group = picture in GROUPS ? GROUPS[picture] : GROUPS[singular];
    if (group === null) continue;
    const keys = group ? [group] : [picture, singular, picture.replace(/^the_/, ""), singular.replace(/^the_/, "")];
    // No animation: a plural picture (aeonglasss) uses its single enemy's still picture (aeonglass).
    const key = keys.find((k) => animations.has(k)) || (group || (pictures.includes(singular) ? singular : picture));
    users.set(key, [...(users.get(key) || []), picture]);
  }

  // A few at a time: shrinking is the slow part.
  const todo = [...users.keys()];
  const worker = async () => {
    for (let key = todo.shift(); key; key = todo.shift()) {
      const file = `${key}.webp`;
      const target = path.join(OUT, file);
      if (!fs.existsSync(target)) {
        let data = null;
        if (animations.has(key)) {
          const source = await download(animations.get(key));
          if (source) data = await shrinkAnimation(sharp, source);
        } else {
          const source = await download(`StS2_${wikiName(key)}.png`);
          if (source) data = await shrinkStill(sharp, source);
        }
        if (!data) {
          missing.push(...users.get(key));
          continue;
        }
        fs.writeFileSync(target, data);
        added++;
        console.log(`${file} (${Math.round(data.length / 1024)} KB), ${todo.length} left`);
        await new Promise((resolve) => setTimeout(resolve, 300)); // be gentle with the wiki
      }
      for (const picture of users.get(key)) map[picture] = file;
    }
  };
  await Promise.all([worker(), worker(), worker()]);

  const sorted = Object.fromEntries(Object.entries(map).sort(([a], [b]) => a.localeCompare(b)));
  fs.writeFileSync(MAP_FILE, `${JSON.stringify(sorted, null, 1)}\n`);
  console.log(`${added} new enemy animation(s) saved to ${path.relative(process.cwd(), OUT)}.`);
  if (missing.length) console.log(`Nothing on the wiki for: ${missing.join(", ")}`);
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
