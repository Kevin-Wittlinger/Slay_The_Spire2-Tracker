// Card Synergies: groups of 2, 3 or 4 cards that ended up in the same final deck, and the run win rate
// when they did. Used by the card_synergies statistic (db/queries.js), which hands over one row per
// run and picked card ({ run_id, card, win }, starting deck left out, like Card WR).
//
// Counting every group in every deck would be far too much work for 3 and 4 cards (a 25-card deck holds
// 12,650 groups of four), so only groups that are common enough are followed: a card must be in at least
// `minRuns` decks to be part of a pair, a pair in at least that many to be part of a group of three, and so
// on (a group can't be in more decks than any smaller group inside it). Curses and status cards are never
// picked, so they are left out.
//
// The result is the best groups (winning more often than these runs do overall) and the worst (less
// often), each ranked so a high win rate seen many times beats 2/2:
//   best:  by the low end of the win rate's 95% confidence range (Wilson score), highest first;
//   worst: by the high end of that range, lowest first.
// vs_alone is the group's win rate minus the average of each card's own win rate in the same runs: how
// much better (or worse) the cards do together than apart. Positive = they help each other.

const NOT_PICKED = new Set(["Curse", "Status"]);
// The fewest decks a group must share, by size (raised by the page's Min sample filter).
const MIN_RUNS = { 2: 3, 3: 4, 4: 5 };
const LIST_SIZE = 50; // groups shown in each of the best and worst lists
// Work cap: a filter that leaves very many runs could make thousands of groups common. Past this many
// groups at one size, the least common are dropped before going on.
const MAX_GROUPS = 60000;

// Range of the true win rate after `wins` of `n` runs (Wilson score interval, 95%).
function wilson(wins, n, z = 1.96) {
  if (!n) return [0, 1];
  const p = wins / n;
  const z2 = z * z;
  const centre = p + z2 / (2 * n);
  const margin = z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n));
  const scale = 1 + z2 / n;
  return [(centre - margin) / scale, (centre + margin) / scale];
}

const pct = (x) => Math.round(1000 * x) / 10;

// rows: [{ run_id, card, win }]; cardInfo: { "CARD.X": [rarity, color] } (public/card-info.json).
function cardSynergies(rows, { size = 2, min = 1 } = {}, cardInfo = {}) {
  size = [2, 3, 4].includes(Number(size)) ? Number(size) : 2;
  const minRuns = Math.max(Number(min) || 1, MIN_RUNS[size]);

  // Each run's picked cards (each card once).
  const runs = new Map();
  for (const row of rows) {
    if (NOT_PICKED.has(cardInfo[row.card]?.[0])) continue;
    let run = runs.get(row.run_id);
    if (!run) runs.set(row.run_id, (run = { win: Number(row.win) ? 1 : 0, cards: new Set() }));
    run.cards.add(row.card);
  }

  // Each card on its own.
  const single = new Map();
  for (const run of runs.values()) {
    for (const card of run.cards) {
      const count = single.get(card) || { runs: 0, wins: 0 };
      count.runs++;
      count.wins += run.win;
      single.set(card, count);
    }
  }

  // Grow from pairs to the asked size, keeping only common groups at each step.
  let usable = new Set([...single].filter(([, c]) => c.runs >= minRuns).map(([card]) => card));
  let common = null; // the previous size's common groups, by key "CARD.A,CARD.B"
  let groups = new Map();
  for (let k = 2; k <= size; k++) {
    groups = new Map();
    for (const run of runs.values()) {
      const cards = [...run.cards].filter((card) => usable.has(card)).sort();
      const picked = [];
      const walk = (from) => {
        if (picked.length === k) {
          // Every smaller group inside this one must have been common too.
          if (common) {
            for (let skip = 0; skip < k; skip++) {
              if (!common.has(picked.filter((_, i) => i !== skip).join(","))) return;
            }
          }
          const key = picked.join(",");
          const count = groups.get(key) || { runs: 0, wins: 0 };
          count.runs++;
          count.wins += run.win;
          groups.set(key, count);
          return;
        }
        for (let i = from; i <= cards.length - (k - picked.length); i++) {
          picked.push(cards[i]);
          walk(i + 1);
          picked.pop();
        }
      };
      walk(0);
    }
    for (const [key, count] of groups) if (count.runs < minRuns) groups.delete(key);
    if (groups.size > MAX_GROUPS) {
      const kept = [...groups].sort((a, b) => b[1].runs - a[1].runs).slice(0, MAX_GROUPS);
      groups = new Map(kept);
    }
    common = new Set(groups.keys());
    usable = new Set([...common].flatMap((key) => key.split(",")));
  }

  const scored = [...groups].map(([key, count]) => {
    const cards = key.split(",");
    const alone = cards.reduce((sum, card) => sum + single.get(card).wins / single.get(card).runs, 0) / cards.length;
    const [low, high] = wilson(count.wins, count.runs);
    return {
      cards: key,
      runs: count.runs,
      wins: count.wins,
      win_pct: pct(count.wins / count.runs),
      vs_alone: pct(count.wins / count.runs - alone),
      low,
      high,
    };
  });
  // Best groups win more often than these runs do overall; worst ones less often.
  let allWins = 0;
  for (const run of runs.values()) allWins += run.win;
  const overall = runs.size ? allWins / runs.size : 0;
  const best = scored
    .filter((g) => g.wins / g.runs > overall)
    .sort((a, b) => b.low - a.low || b.runs - a.runs)
    .slice(0, LIST_SIZE);
  const worst = scored
    .filter((g) => g.wins / g.runs < overall)
    .sort((a, b) => a.high - b.high || b.runs - a.runs)
    .slice(0, LIST_SIZE);
  const strip = (list, name) => list.map(({ low, high, ...g }) => ({ list: name, ...g }));
  return [...strip(best, "best"), ...strip(worst, "worst")];
}

module.exports = { cardSynergies, wilson, MIN_RUNS };
