// Tier List: cards and relics sorted into tiers S to F by how their runs do compared with the rest, from
// the tier_list statistic's rows (db/queries.js):
//   { kind: "card" | "relic", id, runs, wins }  runs that ended with that card / relic
// -> one row per card and relic: { kind, id, runs, wins, win_pct, base_win_pct, score, tier }.
//
// The baseline is the average card (or relic): all their wins over all their runs. Not the plain run win
// rate: a winning run reaches more floors and collects more cards and relics, so nearly every card beats
// that. Against the average card, only the ones that do better than other cards rank high.
//
// score is the win rate with it minus the baseline, in percentage points, after pulling it toward the
// baseline as if it had PRIOR_RUNS extra average runs. So 1 win in 1 run scores a few points, not +60,
// while 30 wins in 40 runs keeps most of its lead: a few lucky runs can't reach S, a steady record can.
// The baseline follows the filters, so with one character picked a card is rated against that
// character's cards.

const PRIOR_RUNS = 10;

// Lowest score for each tier, in percentage points over the baseline; anything lower is F.
const TIERS = [
  ["S", 15],
  ["A", 8],
  ["B", 3],
  ["C", -3],
  ["D", -8],
];

const pct = (x) => Math.round(1000 * x) / 10;

function tierFor(score) {
  for (const [tier, min] of TIERS) if (score >= min) return tier;
  return "F";
}

function tierList(rows) {
  const baseline = {};
  for (const kind of ["card", "relic"]) {
    const own = rows.filter((row) => row.kind === kind);
    const runs = own.reduce((sum, row) => sum + Number(row.runs), 0);
    const wins = own.reduce((sum, row) => sum + Number(row.wins), 0);
    baseline[kind] = runs ? wins / runs : 0;
  }
  return rows
    .filter((row) => row.kind in baseline && Number(row.runs) > 0)
    .map((row) => {
      const runs = Number(row.runs);
      const wins = Number(row.wins);
      const base = baseline[row.kind];
      const score = pct((wins + PRIOR_RUNS * base) / (runs + PRIOR_RUNS) - base);
      return { kind: row.kind, id: row.id, runs, wins, win_pct: pct(wins / runs), base_win_pct: pct(base), score, tier: tierFor(score) };
    })
    .sort((a, b) => b.score - a.score || b.runs - a.runs);
}

module.exports = { tierList, tierFor, TIERS, PRIOR_RUNS };
