// Which of an event's wiki options (public/event-info.json, scripts/update-event-info.js) a choice the
// game recorded was. The game names a choice by an id like
//   "SELF_HELP_BOOK.pages.INITIAL.options.READ_PASSAGE.title"
// and the wiki by what the button says, "Read a Random Passage", so they are matched by their words.
// Used by the Events tab (public/app.js) and tested in test/smoke.js.
//
// An option is [title, pieces, relic ids, heading, game ids] (see parseOptions in the update script).
// eventOption(options, step) tries, in order:
//   1. a game id the wiki can't be matched on, listed in the update script (PLAIN -> "This");
//   2. a title holding every word of the id ("Read a Random Passage" for READ_PASSAGE), fewest extra words first;
//   3. a title whose words are all in the id;
//   4. the option giving the relic the id names (POLLINOUS_CORE -> "Enter the Center");
//   5. the one option whose text holds every word of the id (IRONCLAD -> "Obtain 3 Ironclad cards").
// Options under a sub-heading naming the step's page are preferred ("TRIAL.pages.NOBLE..." -> "Noble Trial"),
// since some events reuse option names. A step with no match returns null (it is just not described).
(function (root) {
  "use strict";

  const STOP_WORDS = new Set(["the", "a", "an", "of", "to", "into", "your", "my"]);
  // Steps that only lead on to something (the fight after choosing it); never matched by text.
  const FOLLOW_UPS = new Set(["FIGHT", "LEAVE", "CONTINUE", "PROCEED"]);

  const words = (text) =>
    String(text || "")
      .toLowerCase()
      .replace(/['’]/g, "")
      .split(/[^a-z0-9]+/)
      .filter((w) => w && !STOP_WORDS.has(w));

  // "X.pages.NOBLE.options.REACH_DEEPER_2.title" -> { page: "NOBLE", id: "REACH_DEEPER_2" }. Stored ids
  // can be cut off at 64 characters, so the ".title" ending is optional.
  function parseStep(step) {
    const match = String(step || "").match(/(?:pages\.([A-Z0-9_]+)\.)?options\.([A-Z0-9_]+)/);
    return match ? { page: match[1] || "", id: match[2] } : null;
  }

  function eventOption(options, step) {
    const parsed = parseStep(step);
    if (!parsed || !Array.isArray(options) || !options.length) return null;
    const { page, id } = parsed;
    // Prefer the options under a heading that names this page (one trial of The Trial).
    const pageWords = page && page !== "INITIAL" ? words(page.replace(/_/g, " ")) : [];
    const underPage = pageWords.length
      ? options.filter((o) => pageWords.every((w) => words(o[3]).includes(w)))
      : [];
    const pool = underPage.length ? underPage : options;
    // A number on the end is either part of the option ("Setting 2") or which time it was picked
    // (REACH_DEEPER_2, HOLD_ON_0): try it as written first, then without the number.
    const bare = id.replace(/_\d+$/, "");
    return match(pool, id) || (bare !== id ? match(pool, bare) : null);
  }

  function match(pool, id) {
    const listed = pool.find((o) => (o[4] || []).includes(id));
    if (listed) return listed;

    const want = words(id.replace(/_/g, " "));
    if (!want.length) return null;
    const scored = pool.map((o) => ({ o, have: words(o[0]) }));
    const covering = scored
      .filter((s) => want.every((w) => s.have.includes(w)))
      .sort((a, b) => a.have.length - b.have.length);
    if (covering.length) return covering[0].o;
    const inside = scored
      .filter((s) => s.have.length && s.have.every((w) => want.includes(w)))
      .sort((a, b) => b.have.length - a.have.length);
    if (inside.length) return inside[0].o;

    const givesRelic = pool.find((o) => (o[2] || []).includes(`RELIC.${id}`));
    if (givesRelic) return givesRelic;

    if (FOLLOW_UPS.has(id)) return null;
    const byText = pool.filter((o) => {
      const text = words((o[1] || []).map((piece) => piece[0]).join(" "));
      return want.every((w) => text.includes(w));
    });
    return byText.length === 1 ? byText[0] : null;
  }

  const api = { eventOption, parseStep };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else Object.assign(root, api);
})(typeof window !== "undefined" ? window : globalThis);
