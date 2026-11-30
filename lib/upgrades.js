// Upgrades: what an upgraded copy of a card is worth, from the upgrades statistic's rows (db/queries.js):
//   { card, runs, upgraded_runs, upgraded_wins, base_wins }  (per card, over final decks)
// -> one row per card: how often it ended upgraded (upgraded_rate, a percentage), the run win rate without
// and with an upgraded copy, and upgrade_gain, the difference in percentage points.
//
// Longer runs reach more rest sites, so upgraded copies come from longer (more often won) runs and nearly
// every card shows a gain. What matters is which cards gain much more than the rest; the page shows the
// typical gain beside the table. Rows come surest-biggest-gain first (see "sure" below), so 60 runs at
// +34 comes before 7 runs at +100.

const { wilson } = require("./synergies");

const pct = (x) => Math.round(1000 * x) / 10;

function upgradeGains(rows) {
  return rows
    .map((row) => {
      const upRuns = Number(row.upgraded_runs);
      const baseRuns = Number(row.runs) - upRuns;
      const up = Number(row.upgraded_wins) / upRuns;
      const base = Number(row.base_wins) / baseRuns;
      const gain = up - base;
      // How sure the gain is: the lowest likely upgraded win rate minus the highest likely one without
      // (Wilson ranges, which stay honest at 0% and 100%: 5 of 5 isn't certain).
      const sure = wilson(Number(row.upgraded_wins), upRuns)[0] - wilson(Number(row.base_wins), baseRuns)[1];
      return {
        card: row.card,
        runs: Number(row.runs),
        upgraded_rate: pct(upRuns / Number(row.runs)),
        base_win_pct: pct(base),
        upgraded_win_pct: pct(up),
        upgrade_gain: pct(gain),
        sure,
      };
    })
    .sort((a, b) => b.sure - a.sure || b.runs - a.runs)
    .map(({ sure, ...row }) => row);
}

// The middle gain of a set of rows: what an upgrade typically adds (median, so a few odd cards don't move it).
function typicalGain(rows) {
  const gains = rows.map((row) => row.upgrade_gain).sort((a, b) => a - b);
  if (!gains.length) return null;
  const mid = gains.length >> 1;
  return gains.length % 2 ? gains[mid] : Math.round(((gains[mid - 1] + gains[mid]) / 2) * 10) / 10;
}

module.exports = { upgradeGains, typicalGain };
