// The calendar uses the same results, roster and ordering as today's standings.
function slapsPlayerHistory(state, playerId, replay, today, competitionForMatch) {
  const cutoff = state.baseline?.through;
  const snapshotFields = ['p1_elo_before', 'p2_elo_before', 'p1_elo_after',
    'p2_elo_after', 'p1_elo_delta', 'p2_elo_delta'];
  const normalize = value => String(value || '').trim().normalize('NFC').toLowerCase().replace(/\s+/g, ' ');
  const number = value => value === '' || value == null || !Number.isFinite(Number(value)) ? null : Number(value);
  const calendarDay = value => {
    const day = String(value || '').match(/^\d{4}-\d{2}-\d{2}/)?.[0] || '';
    const time = Date.parse(day + 'T00:00:00Z');
    return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === day ? day : '';
  };
  const accepted = row => !row.status || row.status === 'accepted';
  const rated = row => row.elo_applied === true || row.elo_applied === 'true';
  const players = new Map(state.players.map(player => [player.id, player]));
  const aliases = new Map();
  const names = new Map();
  for (const player of players.values()) {
    for (const id of player.alias_ids || []) aliases.set(id, player.id);
    for (const name of [player.name, ...(player.aliases || [])]) {
      const key = normalize(name);
      if (key) names.set(key, names.has(key) && names.get(key) !== player.id ? null : player.id);
    }
  }
  const identify = (id, name) => players.has(id) ? id : aliases.get(id) || names.get(normalize(name));

  const results = new Map();
  let unresolvedDate = false;
  for (const row of state.matches.filter(accepted)) {
    const day = calendarDay(row.date);
    if (!day) { unresolvedDate = true; continue; }
    if (day > today) continue;
    if (!results.has(day)) results.set(day, []);
    results.get(day).push({ row, p1: identify(row.player1_id, row.player1), p2: identify(row.player2_id, row.player2) });
  }
  for (const rows of results.values()) rows.sort((a, b) => Number(a.row.match_id) - Number(b.row.match_id));

  const profiles = new Map(state.players.map(player => [player.id, { name: player.name, archived: !!player.archived }]));
  const updates = new Map();
  const unknown = new Set();
  const audited = new Set();
  const audit = (state.audit || []).filter(entry => ['admin_archive_player', 'admin_update_player'].includes(entry.action)
    && players.has(entry.before?.id) && entry.before.id === entry.after?.id &&
    (entry.before.name !== entry.after.name || entry.before.archived !== entry.after.archived));
  for (const entry of audit) {
    const id = entry.before.id;
    const day = calendarDay(entry.date);
    if (!day) { unknown.add(id); continue; }
    if (!audited.has(id)) profiles.set(id, entry.before);
    audited.add(id);
    if (!updates.has(day)) updates.set(day, []);
    updates.get(day).push(entry.after);
  }
  for (const player of players.values()) if (player.archived && !audited.has(player.id)) unknown.add(player.id);

  let failure = '';
  let endingDrift = false;
  const verified = new Map();
  if (!state.baseline?.verified || (cutoff && calendarDay(cutoff) !== cutoff) ||
      (!cutoff && Object.keys(state.baseline.ratings || {}).length)) {
    failure = 'The historical ratings baseline has not been verified.';
  } else if (unresolvedDate) {
    failure = 'One or more results have an unresolved date.';
  } else {
    try {
      const copy = JSON.parse(JSON.stringify(state));
      replay(copy);
      for (const row of copy.matches) if (accepted(row) && rated(row)) verified.set(row.match_id, row);
      const ids = new Set([...Object.keys(copy.ratings), ...Object.keys(state.ratings)]);
      endingDrift = [...ids].some(id => number(copy.ratings[id]?.elo) !== number(state.ratings[id]?.elo) ||
        number(copy.ratings[id]?.games_played) !== number(state.ratings[id]?.games_played)) &&
        ![...results].some(([day, rows]) => (!cutoff || day > cutoff) && rows.some(({ row }) =>
          rated(row) && snapshotFields.some(field => number(row[field]) !== number(verified.get(row.match_id)?.[field]))));
    } catch {
      failure = 'The rated results could not be replayed from the verified baseline.';
    }
  }

  const dates = new Set([...results.keys(), ...updates.keys()]);
  if (calendarDay(cutoff)) dates.add(cutoff);
  const expiry = day => new Date(Date.parse(day + 'T00:00:00Z') +
    SLAPS_INACTIVITY_DAYS * SLAPS_DAY_MS).toISOString().slice(0, 10);
  const checkpoint = Object.entries(state.baseline?.ratings || {});
  for (const day of [...results.keys(), ...checkpoint.map(([, value]) => calendarDay(value.last_played)).filter(Boolean)]) {
    dates.add(expiry(day));
  }
  const ratings = new Map();
  const activity = new Map();
  const points = [];
  const days = [];
  const rank_timeline = [];
  let lastElo = null;
  let best_rank = null;

  function position(day) {
    const unavailable = rank_reason => ({ rank: null, rank_total: null, rank_status: 'unavailable', rank_reason });
    if (cutoff && day < cutoff) return unavailable('This date predates the verified leaderboard history.');
    if (failure) return unavailable(failure);
    if (endingDrift) return unavailable('The rating history does not reconcile with the standings.');
    const eligible = [];
    for (const [id, value] of ratings) {
      if (value.games_played == null || value.elo == null) return unavailable('A historical rating or match count is missing.');
      if (value.games_played < SLAPS_MIN_RATED_MATCHES) continue;
      const player = profiles.get(id);
      if (!player || unknown.has(id)) return unavailable('Earlier player eligibility cannot be verified.');
      if (player.archived) continue;
      const last = activity.get(id);
      if (value.games_played <= 15 && !last) return unavailable('A historical activity date is missing.');
      if (slapsLeaderboardStatus(player, value, last, day) === 'ranked') eligible.push({ id, name: player.name, elo: value.elo });
    }
    eligible.sort(slapsRankOrder);
    const index = eligible.findIndex(entry => entry.id === playerId);
    return index < 0 ? { rank: null, rank_total: null, rank_status: 'unranked', rank_reason: '' } :
      { rank: index + 1, rank_total: eligible.length, rank_status: 'ranked', rank_reason: '' };
  }

  for (const day of [...dates].filter(day => day <= today).sort()) {
    const own = [];
    const rows = results.get(day) || [];
    for (const { row, p1, p2 } of rows) {
      for (const id of [p1, p2]) if (id) activity.set(id, day);
      if (!failure && (!p1 || !p2) && (!cutoff || day > cutoff)) failure = 'One or more results have an unresolved player.';
      if (!rated(row)) continue;
      if ((!cutoff || day > cutoff) && !failure) {
        const expected = verified.get(row.match_id);
        if (!expected || snapshotFields.some(field => number(row[field]) !== number(expected[field]))) {
          failure = 'The saved rating snapshot does not match the chronological replay.';
        } else {
          for (const [side, id] of [[1, p1], [2, p2]]) ratings.set(id, {
            elo: number(row['p' + side + '_elo_after']), games_played: (ratings.get(id)?.games_played || 0) + 1
          });
        }
      }
      const side = p1 === playerId ? 1 : p2 === playerId ? 2 : 0;
      if (!side) continue;
      const event = competitionForMatch(row);
      const opponent = side === 1 ? players.get(p2)?.name || row.player2 : players.get(p1)?.name || row.player1;
      own.push({ date: day, match_id: row.match_id, opponent, event_id: event?.id || '',
        competition_name: event?.name || row.competition_name || '',
        before: number(row['p' + side + '_elo_before']), elo: number(row['p' + side + '_elo_after']),
        delta: number(row['p' + side + '_elo_delta']) });
    }
    if (day === cutoff) for (const [id, value] of checkpoint) {
      ratings.set(id, { elo: number(value.elo), games_played: number(value.games_played) });
      const last = calendarDay(value.last_played);
      if (last && last > (activity.get(id) || '')) activity.set(id, last);
    }
    for (const player of updates.get(day) || []) profiles.set(player.id, player);
    const status = position(day);
    for (const { before, ...point } of own) {
      if (!points.length && before !== null) points.push({ ...point, elo: before, delta: null, phase: 'before' });
      if (point.elo !== null) points.push({ ...point, phase: 'after', ...status });
    }
    const last = own[own.length - 1];
    if (last) lastElo = last.elo;
    if (day === cutoff && ratings.has(playerId)) lastElo = ratings.get(playerId).elo;
    if (last && lastElo !== null) days.push({ date: day, match_id: last.match_id, elo: lastElo, ...status });
    const entry = { date: day, elo: lastElo, ...status };
    const previous = rank_timeline[rank_timeline.length - 1];
    if ((lastElo !== null || previous) && (!previous ||
        ['elo', 'rank', 'rank_total', 'rank_status', 'rank_reason'].some(key => entry[key] !== previous[key]))) {
      rank_timeline.push(entry);
    }
    if (status.rank !== null && (!best_rank || status.rank < best_rank.rank)) best_rank = { rank: status.rank, date: day };
  }
  return { points, days, rank_timeline, best_rank, as_of: today, verified_from: cutoff || null,
    reason: failure || (endingDrift ? 'The rating history does not reconcile with the standings.' : '') };
}
