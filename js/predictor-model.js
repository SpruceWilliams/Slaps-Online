const DAY_MS = 86400000;
const ELO_ODDS_SCALE = Math.log(10) / 400;
const COMPLETED = new Set(["", "accepted", "complete", "completed"]);
const HEAD_TO_HEAD = { halfLife: 180, prior: 6, strength: 1.55, limit: 0.55 };
const RECENT_FORM = { halfLife: 35, prior: 7, strength: 1.35, limit: 0.5, window: 180, maximum: 12 };

const text = value => typeof value === "string" || typeof value === "number" ? String(value).trim() : "";
const key = value => text(value).normalize("NFC").toLowerCase().replace(/\s+/g, " ");
const logistic = logOdds => 1 / (1 + Math.exp(-logOdds));
const cap = (value, maximum) => Math.max(-maximum, Math.min(maximum, value));

function day(value) {
  if (value instanceof Date && Number.isFinite(value.getTime())) {
    return [value.getFullYear(), value.getMonth() + 1, value.getDate()].map((part, index) =>
      String(part).padStart(index === 0 ? 4 : 2, "0")).join("-");
  }
  const date = /^\d{4}-\d{2}-\d{2}(?=T|$)/.exec(text(value))?.[0];
  if (!date) return "";
  const timestamp = Date.parse(date + "T00:00:00Z");
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === date ? date : "";
}

function natural(value) {
  const number = /^\d+$/.test(text(value)) ? Number(value) : NaN;
  return Number.isSafeInteger(number) ? number : null;
}

function identities(directory) {
  const profiles = new Map();
  const aliases = new Map();
  const seen = new Map();
  for (const entry of directory) {
    const label = text(entry?.name ?? entry?.player_name);
    const id = text(entry?.id ?? entry?.player_id) || label;
    if (!id || profiles.has(id)) continue;
    const profile = { id, name: text(entry.label) || label || id, archived: entry.archived === true, inactive: entry.inactive === true };
    profiles.set(id, profile);
    for (const reference of [id, label, profile.name, ...(Array.isArray(entry.aliases) ? entry.aliases : [])]) {
      const alias = key(reference);
      if (!alias) continue;
      aliases.set(alias, !aliases.has(alias) || aliases.get(alias) === profile ? profile : null);
    }
  }
  return function resolve(stableId, displayName, register = false) {
    const id = text(stableId);
    const label = text(displayName);
    const candidate = key(id || label);
    if (!candidate) return null;
    const profile = profiles.get(id) || aliases.get(candidate) || aliases.get(key(label)) || seen.get(candidate);
    if (profile) return profile;
    if (!register) return null;
    const discovered = { id: id || label, name: label || id, archived: false, inactive: false };
    seen.set(candidate, discovered);
    return discovered;
  };
}

function rated(row) {
  return row.elo_applied === true || key(row.elo_applied) === "true";
}

function baseK(completed) {
  if (completed <= 5) return 64;
  if (completed <= 15) return 32;
  if (completed <= 30) return 16;
  return 8;
}

function matchEvidence(matches, asOf, resolve) {
  const candidates = [];
  for (const row of matches) {
    if (!row || row.identity_review || (row.status != null && typeof row.status !== "string") || !COMPLETED.has(key(row.status))) continue;
    const matchId = natural(row.match_id ?? row.id);
    const date = day(row.played_date) || day(row.date);
    if (!matchId || !date || date > asOf) continue;
    candidates.push({ row, date, matchId });
  }
  candidates.sort((a, b) => a.date.localeCompare(b.date) || a.matchId - b.matchId);
  const unique = new Map();
  const conflicted = new Set();
  for (const { row, date, matchId } of candidates) {
    const first = resolve(row.player1_id, row.player1, true);
    const second = resolve(row.player2_id, row.player2, true);
    let winner = resolve(row.winner_id, row.winner);
    if (!winner && !text(row.winner_id) && key(row.winner)) {
      const matchingNames = [first, second].filter((profile, index) =>
        profile && key(row["player" + (index + 1)]) === key(row.winner));
      if (matchingNames.length === 1) winner = matchingNames[0];
    }
    if (!first || !second || first.id === second.id || ![first.id, second.id].includes(winner?.id)) continue;
    const firstGames = natural(row.player1_games);
    const secondGames = natural(row.player2_games);
    const friendly = key(row.match_type) === "friendly";
    const official = rated(row);
    const sides = [[first.id, firstGames], [second.id, secondGames]].sort(([a], [b]) => a.localeCompare(b));
    const signature = JSON.stringify([date, sides, winner.id, friendly, official]);
    const existing = unique.get(matchId);
    if (existing) {
      if (existing.signature !== signature) conflicted.add(matchId);
      continue;
    }
    unique.set(matchId, { date, first, second, winner, firstGames, secondGames, friendly, official, signature });
  }
  return [...unique.values()].filter(item => !conflicted.has(item.matchId));
}

function summarize(history) {
  let wins = 0, friendlyPlayed = 0, friendlyWins = 0, ratedPlayed = 0, ratedWins = 0;
  let gamesFor = 0, gamesAgainst = 0, scoredMatches = 0;
  for (const result of history) {
    const won = Number(result.won);
    wins += won;
    if (result.friendly) {
      friendlyPlayed++;
      friendlyWins += won;
    }
    if (result.official) {
      ratedPlayed++;
      ratedWins += won;
    }
    if (result.gamesFor !== null && result.gamesAgainst !== null) {
      gamesFor += result.gamesFor;
      gamesAgainst += result.gamesAgainst;
      scoredMatches++;
    }
  }
  return { played: history.length, wins, losses: history.length - wins, friendlyPlayed, friendlyWins,
    ratedPlayed, ratedWins, gamesFor, gamesAgainst, scoredMatches,
    gameWinRate: gamesFor + gamesAgainst ? gamesFor / (gamesFor + gamesAgainst) : null,
    lastPlayed: history.at(-1)?.date ?? null };
}

function streak(latestFirst) {
  if (!latestFirst.length) return { result: null, length: 0 };
  const first = latestFirst[0].won;
  const change = latestFirst.findIndex(item => item.won !== first);
  return { result: first ? "W" : "L", length: change < 0 ? latestFirst.length : change };
}

function weightedResidual(history, timestamp, settings) {
  let effectiveMatches = 0, residual = 0;
  for (const row of history) {
    const age = (timestamp - row.timestamp) / DAY_MS;
    const weight = 2 ** (-age / settings.halfLife);
    effectiveMatches += weight;
    residual += weight * (Number(row.won) - row.expected);
  }
  return { effectiveMatches, residual: residual / (effectiveMatches + settings.prior) };
}

function formEvidence(player, opponent, timestamp) {
  const recent = [];
  for (let index = player.history.length - 1; index >= 0 && recent.length < RECENT_FORM.maximum; index--) {
    const row = player.history[index];
    if (timestamp - row.timestamp > RECENT_FORM.window * DAY_MS) break;
    if (row.opponentId !== opponent.id) recent.push(row);
  }
  const ordered = recent.slice().reverse();
  return { id: player.id, name: player.name, ...summarize(ordered), ...weightedResidual(recent, timestamp, RECENT_FORM),
    form: recent.map(row => row.won ? "W" : "L").join(""), streak: streak(recent) };
}

function driver(id, impact) {
  return { id, impact, player: Math.abs(impact) < 0.0005 ? null : impact > 0 ? 1 : 2 };
}

// All completed results contribute to this independent replay. No official
// ratings or submitted match snapshots are used or changed.
export function createSlapsPredictor(matches, { players = [], today = new Date() } = {}) {
  if (!Array.isArray(matches) || !Array.isArray(players)) throw new TypeError("Expected the recorded match history and player directory.");
  const asOf = day(today);
  if (!asOf) throw new RangeError("Enter a valid forecast date.");
  const timestamp = Date.parse(asOf + "T00:00:00Z");
  const resolve = identities(players);
  const completed = matchEvidence(matches, asOf, resolve);
  const standings = new Map();
  function getPlayer(profile) {
    if (!standings.has(profile.id)) standings.set(profile.id, { ...profile, elo: 1000, history: [] });
    return standings.get(profile.id);
  }

  let friendlyCount = 0;
  for (const match of completed) {
    const first = getPlayer(match.first);
    const second = getPlayer(match.second);
    const a = first.elo, b = second.elo;
    // Mirror the live scorer's floating-point expression and rounding.
    const expected = 1 / (1 + 10 ** ((b - a) / 400));
    const firstWins = first.id === match.winner.id;
    const firstK = baseK(first.history.length) / (second.history.length < 6 ? 2 : 1);
    const secondK = baseK(second.history.length) / (first.history.length < 6 ? 2 : 1);
    first.elo = Math.round(a + firstK * (Number(firstWins) - expected));
    second.elo = Math.round(b + secondK * (Number(!firstWins) - (1 - expected)));
    const { date, friendly, official } = match;
    const shared = { date, timestamp: Date.parse(date + "T00:00:00Z"), friendly, official };
    first.history.push({ ...shared, opponentId: second.id, won: firstWins, expected,
      gamesFor: match.firstGames, gamesAgainst: match.secondGames });
    second.history.push({ ...shared, opponentId: first.id, won: !firstWins, expected: 1 - expected,
      gamesFor: match.secondGames, gamesAgainst: match.firstGames });
    if (friendly) friendlyCount++;
  }

  const summary = new Map([...standings].map(([id, player]) => [id, {
    id, name: player.name, archived: player.archived, inactive: player.inactive, ...summarize(player.history)
  }]));
  const names = [...summary.values()].sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));

  function forecast(firstId, secondId) {
    const first = standings.get(resolve(firstId)?.id);
    const second = standings.get(resolve(secondId)?.id);
    if (!first || !second || first.id === second.id) return null;

    const mutual = first.history.filter(row => row.opponentId === second.id);
    const [firstForm, secondForm] = [formEvidence(first, second, timestamp), formEvidence(second, first, timestamp)];
    const direct = weightedResidual(mutual, timestamp, HEAD_TO_HEAD);
    const rating = (first.elo - second.elo) * ELO_ODDS_SCALE;
    const h2h = cap(HEAD_TO_HEAD.strength * direct.residual, HEAD_TO_HEAD.limit);
    const form = cap(RECENT_FORM.strength * (firstForm.residual - secondForm.residual), RECENT_FORM.limit);
    const baseline1 = logistic(rating);
    const probability1 = logistic(rating + h2h + form);
    // Give each adjustment an order-independent share of the net change.
    const headToHeadImpact = (logistic(rating + h2h) - baseline1 + probability1 - logistic(rating + form)) / 2;
    const formImpact = probability1 - baseline1 - headToHeadImpact;
    const head = summarize(mutual);
    return {
      probability1, probability2: 1 - probability1, baseline1, baseline2: 1 - baseline1,
      players: [{ ...summary.get(first.id) }, { ...summary.get(second.id) }],
      headToHead: { ...head, wins1: head.wins, wins2: head.losses,
        underdogWins1: mutual.filter(row => row.won && row.expected < 0.5).length,
        underdogWins2: mutual.filter(row => !row.won && row.expected > 0.5).length,
        effectiveMatches: direct.effectiveMatches, adjustment: headToHeadImpact },
      recentForm: { players: [firstForm, secondForm], adjustment: formImpact },
      drivers: [driver("rating", baseline1 - 0.5), driver("head_to_head", headToHeadImpact), driver("recent_form", formImpact)]
    };
  }

  return { players: names.map(player => ({ ...player })), matchCount: completed.length, friendlyCount, asOf, forecast };
}
