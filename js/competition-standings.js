export function isTrue(v) {
  return v === true || String(v).toLowerCase() === "true";
}
export function toNum(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

const nameKey = value => String(value ?? "").trim().normalize("NFC").toLowerCase().replace(/\s+/g, " ");

// Solve Rp s.t. sum expected = observed
function performanceRating(opponentRatings, observedScores) {
  // Use only valid opponent ratings (>0)
  const pairs = opponentRatings
    .map((r, i) => ({ r: Number(r), s: Number(observedScores[i]) }))
    .filter(x => Number.isFinite(x.r) && x.r > 0 && Number.isFinite(x.s));

  if (!pairs.length) return null;

  const Rs = pairs.map(x => x.r);
  const Ss = pairs.map(x => x.s);

  const n = Ss.length;
  const S = Ss.reduce((a, b) => a + b, 0);
  const Ravg = Rs.reduce((a, b) => a + b, 0) / n;

  // Laplace smoothing to avoid p=0 or p=1 infinities (important for small n)
  const p = (S + 0.5) / (n + 1); // always in (0,1)

  // Elo logistic inverse: D = -400*log10(1/p - 1)
  const D = -400 * Math.log10(1 / p - 1);

  // Optional: clamp to avoid silly extremes in tiny samples
  const perf = Ravg + D;
  const clamp = 800; // you can use 600 if you want it tighter
  return Math.max(Ravg - clamp, Math.min(Ravg + clamp, perf));
}

export function standingsBasis(players) {
  const countByMatches = new Map();
  let largestGroup = 0;
  for (const player of players) {
    const count = (countByMatches.get(player.matches) || 0) + 1;
    countByMatches.set(player.matches, count);
    largestGroup = Math.max(largestGroup, count);
  }
  if (!players.length || largestGroup * 2 > players.length) return "wins";
  return players.some(player => player.perf !== null) ? "rating" : "wins-fallback";
}

function compareStandings(a, b, basis) {
  const winDifference = b.wins - a.wins;
  const performanceDifference = (b.perf ?? -1e9) - (a.perf ?? -1e9);
  const difference = basis === "rating" ? performanceDifference || winDifference : winDifference || performanceDifference;
  if (difference) return difference;
  const gameShare = ({ gamesFor, gamesAgainst }) => gamesFor + gamesAgainst ? gamesFor / (gamesFor + gamesAgainst) : 0;
  return gameShare(b) - gameShare(a);
}

export function computeStandings(compMatches) {
  // per player aggregates
  const agg = Object.create(null);

  function ensure(id, label) {
    const key = nameKey(id);
    if (!agg[key]) {
      agg[key] = {
        player: label,
        player_id: id,
        matches: 0,
        wins: 0,
        losses: 0,
        gamesFor: 0,
        gamesAgainst: 0,
        slapsFor: 0,
        slapsAgainst: 0,
        yellow: 0,
        red: 0,
        eloDelta: 0,
        oppRatings: [],
        scores: [],
        results: [] // for the “chess-results style” card
      };
    }
    return agg[key];
  }

  compMatches.forEach((m, idx) => {
    const p1 = m.player1_label || m.player1;
    const p2 = m.player2_label || m.player2;
    const winner = nameKey(m.winner_id || m.winner);

    const s1 = ensure(m.player1_id || m.player1, p1);
    const s2 = ensure(m.player2_id || m.player2, p2);

    const p1win = winner === nameKey(s1.player_id);
    const p2win = winner === nameKey(s2.player_id);

    // If you ever have draws, set score = 0.5 accordingly
    const p1Score = p1win ? 1 : 0;
    const p2Score = p2win ? 1 : 0;

    // Elo delta (rated matches only)
    if (isTrue(m.elo_applied)) {
    s1.eloDelta += toNum(m.p1_elo_delta);
    s2.eloDelta += toNum(m.p2_elo_delta);
    }


    // opponent rating before match (rated matches only are meaningful)
    const p1OppR = toNum(m.p2_elo_before);
    const p2OppR = toNum(m.p1_elo_before);

    // update p1
    s1.matches++;
    s1.wins += p1win ? 1 : 0;
    s1.losses += p1win ? 0 : 1;
    s1.gamesFor += toNum(m.player1_games);
    s1.gamesAgainst += toNum(m.player2_games);
    s1.slapsFor += toNum(m.player1_slaps);
    s1.slapsAgainst += toNum(m.player2_slaps);
    s1.yellow += toNum(m.player1_yellow);
    s1.red += toNum(m.player1_red);
    if (isTrue(m.elo_applied)) { s1.oppRatings.push(p1OppR); s1.scores.push(p1Score); }
    s1.results.push({
        no: idx + 1,
        date: m.date,
        opp: p2,
        oppRating: isTrue(m.elo_applied) ? p1OppR : null,
        res: p1win ? "W" : "L",
        games: `${toNum(m.player1_games)}–${toNum(m.player2_games)}`,
        slaps: `${toNum(m.player1_slaps)}–${toNum(m.player2_slaps)}`,
        eloDelta: isTrue(m.elo_applied) ? toNum(m.p1_elo_delta) : null
    });

    // update p2
    s2.matches++;
    s2.wins += p2win ? 1 : 0;
    s2.losses += p2win ? 0 : 1;
    s2.gamesFor += toNum(m.player2_games);
    s2.gamesAgainst += toNum(m.player1_games);
    s2.slapsFor += toNum(m.player2_slaps);
    s2.slapsAgainst += toNum(m.player1_slaps);
    s2.yellow += toNum(m.player2_yellow);
    s2.red += toNum(m.player2_red);
    if (isTrue(m.elo_applied)) { s2.oppRatings.push(p2OppR); s2.scores.push(p2Score); }
    s2.results.push({
        no: idx + 1,
        date: m.date,
        opp: p1,
        oppRating: isTrue(m.elo_applied) ? p2OppR : null,
        res: p2win ? "W" : "L",
        games: `${toNum(m.player2_games)}–${toNum(m.player1_games)}`,
        slaps: `${toNum(m.player2_slaps)}–${toNum(m.player1_slaps)}`,
        eloDelta: isTrue(m.elo_applied) ? toNum(m.p2_elo_delta) : null
    });
  });

  const standings = Object.values(agg);
  standings.forEach(s => {
    s.perf = performanceRating(s.oppRatings, s.scores);
  });

  const basis = standingsBasis(standings);
  const compare = (a, b) => compareStandings(a, b, basis);
  standings.sort(compare);
  for (const [index, row] of standings.entries()) {
    const previous = standings[index - 1];
    row.place = previous && compare(previous, row) === 0 ? previous.place : index + 1;
  }
  return standings;
}
