// Downloads the Slay the Spire 2 Ancient icons (the coloured heads) from the wiki into public/img/ancients/.
//
//   npm run update:ancient-icons
//
// The wiki names them "StS2_Icon<Name>.png" (StS2_IconNeow.png). Each is saved lowercase as <name>.png,
// which is how the page looks them up: a relic an Ancient offers shows that Ancient's icon after its name
// (public/app.js, relicCell; the Ancient comes from public/relic-info.json). The Ancients are Neow plus
// GAME_DATA.ancients. Run it after a patch adds an Ancient; a missing icon just isn't shown. It only reads
// from the wiki and skips files it already has.

const fs = require("fs");
const path = require("path");
const { GAME_DATA } = require("../public/game-data");

const API = "https://slaythespire.wiki.gg/api.php";
const OUT = path.join(__dirname, "..", "public", "img", "ancients");
const HEADERS = { "User-Agent": "sts2-tracker-fan-site (ancient icon refresh)" };

async function imageUrl(name) {
  const url = new URL(API);
  url.search = new URLSearchParams({
    action: "query",
    titles: `File:StS2_Icon${name}.png`,
    prop: "imageinfo",
    iiprop: "url",
    format: "json",
  });
  const res = await fetch(url, { headers: HEADERS });
  if (!res.ok) throw new Error(`The wiki answered ${res.status}`);
  const page = Object.values((await res.json()).query?.pages || {})[0];
  return page?.imageinfo?.[0]?.url || null;
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  let added = 0;
  for (const name of ["Neow", ...GAME_DATA.ancients]) {
    const target = path.join(OUT, `${name.toLowerCase()}.png`);
    if (fs.existsSync(target)) continue;
    const src = await imageUrl(name);
    const res = src && (await fetch(src, { headers: HEADERS }));
    if (!res?.ok) {
      console.log(`No icon for ${name} on the wiki`);
      continue;
    }
    fs.writeFileSync(target, Buffer.from(await res.arrayBuffer()));
    added++;
    await new Promise((resolve) => setTimeout(resolve, 300)); // be gentle with the wiki
  }
  console.log(`${added} new Ancient icon(s) saved to ${path.relative(process.cwd(), OUT)}.`);
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
