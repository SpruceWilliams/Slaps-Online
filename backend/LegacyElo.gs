function slapsLegacyEloKey(value) {
  return String(value || '').trim().normalize('NFC').toLowerCase().replace(/\s+/g, ' ');
}

// The original ISF deployment (version 27) scores in submission ID order.
function slapsLegacyEloV27(first, second, firstWon) {
  function k(completed) {
    if (completed <= 5) return 64;
    if (completed <= 15) return 32;
    if (completed <= 30) return 16;
    return 8;
  }
  const firstK = k(first.games_played) / (second.games_played < 6 ? 2 : 1);
  const secondK = k(second.games_played) / (first.games_played < 6 ? 2 : 1);
  const expected = 1 / (1 + 10 ** ((second.elo - first.elo) / 400));
  return [Math.round(first.elo + firstK * (Number(firstWon) - expected)),
    Math.round(second.elo + secondK * (Number(!firstWon) - (1 - expected)))];
}

// Verify the original rating chain before planning any changes to it. The
// caller commits an accepted plan under the original script lock.
function slapsPlanLegacyEloChange({ matches, ratings = [], matchId, replacement, playedOrder = false }) {
  const startingElo = 1000;
  const snapshots = ['p1_elo_before', 'p2_elo_before', 'p1_elo_after', 'p2_elo_after', 'p1_elo_delta', 'p2_elo_delta'];
  const name = value => typeof value === 'string' ? value.trim() : '';
  const integer = value => (typeof value === 'number' || name(value)) && Number.isSafeInteger(Number(value))
    ? Number(value) : null;
  const rated = row => {
    if (row?.elo_applied === true || name(row?.elo_applied).toLowerCase() === 'true') return true;
    if (row?.elo_applied === false || name(row?.elo_applied).toLowerCase() === 'false') return false;
    return null;
  };
  function fail(message, code = 'unverified_history') {
    throw Object.assign(new Error(message), { code, slapsCode: code });
  }

  const id = integer(matchId);
  const found = matches.filter(row => integer(row.match_id) === id);
  if (id === null || id < 1 || !found.length) fail('This result could not be found.', 'not_found');
  if (found.length !== 1) fail('This match ID is duplicated in the original ledger.');
  const original = found[0];
  if (replacement !== null && (!replacement || typeof replacement !== 'object' || Array.isArray(replacement))) {
    fail('Provide a corrected result or confirm deletion.', 'invalid_request');
  }
  const match = replacement === null ? null : { ...original, ...replacement, match_id: original.match_id };
  const identity = row => [slapsLegacyEloKey(row.player1), slapsLegacyEloKey(row.player2), slapsLegacyEloKey(row.winner)];
  const originalRated = rated(original);
  const updatedRated = match ? rated(match) : false;
  if (originalRated === null || updatedRated === null) {
    fail('This result has no confirmed rating status.');
  }
  if (match && match.date !== original.date && (originalRated || updatedRated)) {
    const before = slapsLegacyEloDay_(original.date);
    const after = slapsLegacyEloDay_(match.date);
    if (!before || !after) fail('Use a verified calendar date for a rated result.');
    if (before !== after) {
      const players = new Set([...identity(original).slice(0, 2), ...identity(match).slice(0, 2)]);
      const precedes = (date, other, otherId) => date < other || (date === other && id < otherId);
      for (const row of matches) {
        if (row === original || rated(row) === false || !identity(row).slice(0, 2).some(player => players.has(player))) continue;
        const day = slapsLegacyEloDay_(row.date);
        const otherId = integer(row.match_id);
        if (!day || otherId === null ||
            precedes(before, day, otherId) !== precedes(after, day, otherId)) {
          if (day && otherId !== null && playedOrder && originalRated && updatedRated) {
            return slapsPlanLegacyEloDateMove_(matches, ratings, id, match);
          }
          fail('This date change would alter or cannot verify the played order of rated results for these players.');
        }
      }
    }
  }
  if (originalRated === updatedRated && (!originalRated ||
      JSON.stringify(identity(original)) === JSON.stringify(identity(match)))) {
    if (match) {
      match.elo_applied = original.elo_applied;
      for (const field of snapshots) {
        if (Object.prototype.hasOwnProperty.call(original, field)) match[field] = original[field];
        else delete match[field];
      }
    }
    return { match, matchUpdates: [], ratings: [], changesElo: false };
  }
  const dates = playedOrder ? new Map(matches.map(row => [row, slapsLegacyEloDay_(row.date)])) : null;
  const ordered = matches.slice().sort((a, b) => (dates ? dates.get(a).localeCompare(dates.get(b)) : 0) ||
    Number(a.match_id) - Number(b.match_id));
  const byPlayer = new Map();
  const unknown = new Set();
  const positions = new Map();
  for (const [position, row] of ordered.entries()) {
    const rowId = integer(row.match_id);
    if (rowId === null || rowId < 1 || positions.has(rowId)) fail('The original ledger has missing or duplicate match IDs.');
    positions.set(rowId, position);
    const applied = rated(row);
    for (const [player, side] of [[slapsLegacyEloKey(row.player1), 'p1'], [slapsLegacyEloKey(row.player2), 'p2']]) {
      if (!player) continue;
      if (applied === null || (applied && dates && !dates.get(row))) unknown.add(player);
      if (!applied) continue;
      if (!byPlayer.has(player)) byPlayer.set(player, []);
      byPlayer.get(player).push({ position, before: integer(row[side + '_elo_before']), after: integer(row[side + '_elo_after']) });
    }
  }

  const current = new Map();
  for (const row of ratings) {
    const player = slapsLegacyEloKey(row.player_name);
    if (!player) continue;
    const elo = integer(row.elo);
    const games = integer(row.games_played);
    current.set(player, !current.has(player) && elo !== null && games !== null && games >= 0
      ? { player_name: row.player_name, elo, games_played: games } : null);
  }
  const active = new Map();
  const matchUpdates = [];

  function anchor(player, rowId) {
    const history = byPlayer.get(player) || [];
    const standing = current.get(player);
    if (unknown.has(player) || (current.has(player) && !standing) ||
        (standing?.games_played ?? 0) !== history.length) {
      fail(`The saved rated-match count or status for ${standing?.player_name || player} does not match the available history.`);
    }
    const next = history.findIndex(entry => entry.position >= positions.get(rowId));
    const games = next < 0 ? history.length : next;
    const before = games ? history[games - 1].after : standing?.games_played === 0 ? standing.elo : startingElo;
    const check = next < 0 ? standing?.elo ?? startingElo : history[next].before;
    if (before === null || before !== check) {
      fail(`The saved Elo for ${standing?.player_name || player} does not join up at match #${rowId}.`);
    }
    return { elo: before, games_played: games };
  }

  function play(row, rowId, branch) {
    const [first, second, winner] = identity(row);
    if (!first || !second || first === second || ![first, second].includes(winner)) {
      fail(`Match #${rowId} has invalid players or winner.`, branch === 'original' ? 'unverified_history' : 'invalid_request');
    }
    const players = [first, second];
    const before = players.map(player => active.get(player)?.[branch] || anchor(player, rowId));
    const after = slapsLegacyEloV27(before[0], before[1], winner === first);
    if (!Array.isArray(after) || after.length !== 2 || !after.every(Number.isSafeInteger)) {
      fail(`The legacy Elo calculator could not verify match #${rowId}.`);
    }
    const values = [before[0].elo, before[1].elo, ...after, after[0] - before[0].elo, after[1] - before[1].elo];
    if (branch === 'original' && snapshots.some((field, index) => integer(row[field]) !== values[index])) {
      fail(`The saved rating change for match #${rowId} does not match the original scoring rules.`);
    }
    return {
      standings: new Map(players.map((player, i) => [player, { elo: after[i], games_played: before[i].games_played + 1 }])),
      values: Object.fromEntries(snapshots.map((field, i) => [field, values[i]]))
    };
  }

  function reconcile(before, after, rowId) {
    const players = new Set([...(before?.standings.keys() || []), ...(after?.standings.keys() || [])]);
    for (const player of players) {
      const prior = active.get(player);
      const previous = before?.standings.get(player) || prior?.original || anchor(player, rowId);
      const revised = after?.standings.get(player) || prior?.revised || anchor(player, rowId);
      if (previous.elo === revised.elo && previous.games_played === revised.games_played) active.delete(player);
      else active.set(player, { original: previous, revised });
    }
  }

  const originalResult = originalRated ? play(original, id, 'original') : null;
  const replacementResult = updatedRated ? play(match, id, 'revised') : null;
  reconcile(originalResult, replacementResult, id);
  if (match) Object.assign(match, replacementResult?.values || Object.fromEntries(snapshots.map(field => [field, ''])));

  for (const [position, row] of ordered.entries()) {
    const rowId = Number(row.match_id);
    if (position <= positions.get(id) || !rated(row) || !identity(row).slice(0, 2).some(player => active.has(player))) continue;
    const before = play(row, rowId, 'original');
    const after = play(row, rowId, 'revised');
    reconcile(before, after, rowId);
    const changes = Object.fromEntries(snapshots.filter(field => before.values[field] !== after.values[field])
      .map(field => [field, after.values[field]]));
    if (Object.keys(changes).length) matchUpdates.push({ match_id: rowId, changes });
  }

  const ratingUpdates = [];
  for (const [player, { original: previous, revised }] of active) {
    const saved = current.get(player) || null;
    if ((saved?.elo ?? startingElo) !== previous.elo ||
        (saved?.games_played ?? 0) !== previous.games_played) {
      fail(`The verified match history does not reach the saved rating for ${player}.`);
    }
    const playerName = saved?.player_name || (slapsLegacyEloKey(match?.player1) === player ? match.player1 : match.player2);
    ratingUpdates.push({ player_name: playerName,
      before: saved ? { elo: saved.elo, games_played: saved.games_played } : null, after: revised });
  }
  return { match, matchUpdates, ratings: ratingUpdates, changesElo: true };
}

function slapsPlanLegacyEloDateMove_(matches, ratings, matchId, replacement) {
  const key = slapsLegacyEloKey;
  const liveMatches = new Map(matches.map(row => [Number(row.match_id), { ...row }]));
  const liveRatings = ratings.map(row => ({ ...row }));
  const matchFields = new Map();
  const touched = new Set();
  function apply(plan) {
    for (const { match_id, changes } of plan.matchUpdates) {
      Object.assign(liveMatches.get(match_id), changes);
      if (!matchFields.has(match_id)) matchFields.set(match_id, new Set());
      for (const field of Object.keys(changes)) matchFields.get(match_id).add(field);
    }
    for (const change of plan.ratings) {
      const player = key(change.player_name);
      const row = liveRatings.find(rating => key(rating.player_name) === player);
      if (row) Object.assign(row, change.after);
      else liveRatings.push({ player_name: change.player_name, ...change.after });
      touched.add(player);
    }
  }
  // Remove the old result from the verified sequence, then replay its
  // insertion at the new day. Both plans are combined before a sheet write.
  apply(slapsPlanLegacyEloChange({ matches, ratings, matchId, replacement: null, playedOrder: true }));
  liveMatches.set(matchId, { ...replacement, elo_applied: false });
  const inserted = slapsPlanLegacyEloChange({ matches: [...liveMatches.values()], ratings: liveRatings,
    matchId, replacement, playedOrder: true });
  apply(inserted);
  const changes = [];
  for (const row of matches) {
    const id = Number(row.match_id);
    const fields = matchFields.get(id);
    if (!fields || id === matchId) continue;
    const next = liveMatches.get(id);
    const patch = [...fields].filter(field => Number(row[field]) !== Number(next[field]))
      .map(field => [field, next[field]]);
    if (patch.length) changes.push({ match_id: id, changes: Object.fromEntries(patch) });
  }
  const updates = [];
  for (const player of touched) {
    const original = ratings.find(row => key(row.player_name) === player);
    const final = liveRatings.find(row => key(row.player_name) === player);
    const values = row => row ? { elo: Number(row.elo), games_played: Number(row.games_played) } : null;
    const before = values(original), after = values(final);
    if (!before || before.elo !== after.elo || before.games_played !== after.games_played) {
      updates.push({ player_name: final.player_name, before, after });
    }
  }
  return { match: inserted.match, matchUpdates: changes, ratings: updates, changesElo: true };
}

function slapsLegacyEloDay_(value) {
  const day = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}(?=T|$)/.exec(value.trim())?.[0];
  const time = day && Date.parse(day + 'T00:00:00Z');
  return day && Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === day ? day : '';
}
