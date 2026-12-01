// A player change is planned on copies. The caller checks the preview
// revision and commits the final match and rating writes under the script lock.
function slapsPlanLegacyPlayerChange({ mode, matches, ratings, players = [], source, target, resolutions = {}, preserveElo = false }) {
  const key = slapsLegacyEloKey;
  const nameFields = ['player1', 'player2', 'winner', 'referee'];
  const snapshotFields = ['p1_elo_before', 'p2_elo_before', 'p1_elo_after', 'p2_elo_after', 'p1_elo_delta', 'p2_elo_delta'];
  const publicMatchFields = ['match_id', 'date', ...nameFields, 'match_type', 'competition_name', 'stage', 'elo_applied',
    'player1_games', 'player2_games', 'player1_slaps', 'player2_slaps', 'player1_yellow', 'player2_yellow', 'player1_red', 'player2_red'];
  const display = value => typeof value === 'string' ? value.trim() : '';
  const registeredName = row => typeof row === 'string' ? row : row?.player_name ?? row?.name;
  function fail(message, code = 'invalid_request') {
    throw Object.assign(new Error(message), { code, slapsCode: code });
  }
  if (!['rename', 'merge'].includes(mode) || !source || typeof target !== 'string' ||
      !target.trim() || target.trim().length > 80 || /[\u0000-\u001f\u007f]/.test(target.trim())) {
    fail('Choose an existing player and enter a valid name.');
  }
  if (!resolutions || typeof resolutions !== 'object' || Array.isArray(resolutions)) {
    fail('Choose a resolution for each conflict.');
  }
  if (typeof preserveElo !== 'boolean' || (preserveElo && mode !== 'merge')) {
    fail('Choose whether to keep the saved Elo when merging these profiles.');
  }
  const sourceKey = key(source);
  const targetKey = key(target);
  const known = new Map();
  const remember = value => { if (key(value)) known.set(key(value), display(value)); };
  for (const row of matches) {
    remember(row.player1);
    remember(row.player2);
  }
  for (const player of players) remember(registeredName(player));
  for (const rating of ratings) remember(rating.player_name);
  const from = known.get(sourceKey);
  if (!from) fail('This player does not appear in the original ledger.', 'not_found');
  const to = mode === 'merge' ? known.get(targetKey) : display(target);
  if (!to) fail('Choose an existing player to keep.', 'not_found');
  if (mode === 'merge' && sourceKey === targetKey) fail('Choose two different players.');
  if (mode === 'rename' && sourceKey !== targetKey && known.has(targetKey)) {
    fail('A player already uses that name. Use Merge Players to combine their records.', 'conflict');
  }

  const identityPatch = row => Object.fromEntries(nameFields.filter(field => key(row[field]) === sourceKey && row[field] !== to)
    .map(field => [field, to]));
  const ordered = matches.slice().sort((left, right) => Number(left.match_id) - Number(right.match_id));
  const moving = ordered.filter(row => Object.keys(identityPatch(row)).length);
  const view = row => Object.fromEntries(publicMatchFields.filter(field => field in row).map(field => [field, row[field]]));
  const ratingsFor = player => ratings.filter(row => key(row.player_name) === player);
  const registrations = player => players.filter(row => key(registeredName(row)) === player);
  const sourceRatings = ratingsFor(sourceKey);
  const targetRatings = ratingsFor(targetKey);
  const sourceRegistrations = registrations(sourceKey);
  const targetRegistrations = registrations(targetKey);
  const sourceRating = sourceRatings[0];
  const targetRating = targetRatings[0];
  const conflicts = mode === 'merge' ? slapsLegacyPlayerConflicts_(matches, sourceKey, targetKey, view) : [];
  const removed = new Set();
  const choices = new Map();
  for (const [id, value] of Object.entries(resolutions)) {
    if (!conflicts.find(conflict => conflict.id === id)?.options.some(option => option.value === value)) {
      fail('A conflict choice no longer applies. Preview the player change again.', 'stale_preview');
    }
    choices.set(id, value);
  }
  for (const conflict of conflicts) {
    const choice = choices.get(conflict.id);
    if (choice?.startsWith('remove:')) removed.add(Number(choice.slice(7)));
    if (choice?.startsWith('keep:')) {
      const kept = Number(choice.slice(5));
      for (const id of conflict.match_ids) if (id !== kept) removed.add(id);
    }
  }
  const affectedIds = new Set([...moving.map(row => Number(row.match_id)), ...conflicts.flatMap(conflict => conflict.match_ids)]);
  const result = { can_commit: false, blocked: null, source: from, target: to, conflicts,
    affected_matches: ordered.filter(row => affectedIds.has(Number(row.match_id))).map(view),
    matchUpdates: [], removedMatchIds: [], ratings: [], playerUpdates: [],
    alias: sourceKey === targetKey ? null : { from, to }, changesElo: false,
    canPreserveElo: false, preservedElo: null, preservingElo: false };
  if (sourceRatings.length > 1 || targetRatings.length > 1 ||
      sourceRegistrations.length > 1 || targetRegistrations.length > 1) {
    result.blocked = 'The original ledger has duplicate saved rows for one of these players. Review those rows before applying this change.';
    return result;
  }
  const ids = new Set();
  for (const row of ordered) {
    const id = Number(row.match_id);
    if (!Number.isSafeInteger(id) || id < 1 || ids.has(id)) {
      result.blocked = 'The original ledger has missing or duplicate match IDs.';
      return result;
    }
    ids.add(id);
  }
  if (conflicts.some(conflict => !choices.has(conflict.id))) return result;

  const sourceRegistration = sourceRegistrations[0];
  if (sourceRegistration && (mode === 'merge' || registeredName(sourceRegistration) !== to)) {
    const renamed = typeof sourceRegistration === 'string' ? to : {
      ...sourceRegistration, [sourceRegistration.player_name !== undefined ? 'player_name' : 'name']: to
    };
    result.playerUpdates.push({ player_name: registeredName(sourceRegistration), before: sourceRegistration,
      after: mode === 'merge' && targetRegistrations.length ? null : renamed });
  }
  const currentValues = rating => rating ? { elo: rating.elo, games_played: rating.games_played } : null;
  if (mode === 'rename') {
    result.matchUpdates = moving.map(row => ({ match_id: Number(row.match_id), changes: identityPatch(row) }));
    if (sourceRating && sourceRating.player_name !== to) result.ratings.push({ player_name: sourceRating.player_name,
      before: currentValues(sourceRating), after: { player_name: to } });
    result.can_commit = result.matchUpdates.length > 0 || result.ratings.length > 0 || result.playerUpdates.length > 0;
    if (!result.can_commit) result.blocked = 'This player already uses that name.';
    return result;
  }

  const patchedMatches = moving.filter(row => !removed.has(Number(row.match_id))).map(row => {
    const patch = identityPatch(row);
    return { row, patch, reassignsResult: ['player1', 'player2', 'winner'].some(field => field in patch) };
  });
  for (const { row, patch, reassignsResult } of patchedMatches) {
    if (!reassignsResult) continue;
    const edited = { ...row, ...patch };
    const [first, second, winner] = ['player1', 'player2', 'winner'].map(field => key(edited[field]));
    if (!first || !second || first === second || ![first, second].includes(winner)) {
      result.blocked = `Match #${row.match_id} has saved players or a winner that need checking before this merge.`;
      result.playerUpdates = [];
      return result;
    }
  }

  const liveMatches = new Map(ordered.map(row => [Number(row.match_id), { ...row }]));
  const liveRatings = ratings.map(row => ({ ...row }));
  const changedRatings = new Set();
  const liveRating = player => liveRatings.find(row => key(row.player_name) === player);
  function applyMatch(id, replacement) {
    const plan = slapsPlanLegacyEloChange({ matches: [...liveMatches.values()], ratings: liveRatings,
      matchId: id, replacement, playedOrder: true });
    if (plan.match) liveMatches.set(id, plan.match);
    else liveMatches.delete(id);
    for (const update of plan.matchUpdates) Object.assign(liveMatches.get(update.match_id), update.changes);
    for (const update of plan.ratings) {
      const player = key(update.player_name);
      const saved = liveRating(player);
      if (saved) Object.assign(saved, update.after);
      else liveRatings.push({ player_name: update.player_name, ...update.after });
      changedRatings.add(player);
    }
    result.changesElo = result.changesElo || plan.changesElo;
  }
  try {
    for (const id of [...removed].sort((a, b) => a - b)) applyMatch(id, null);
    for (const { row, patch, reassignsResult } of patchedMatches) {
      const id = Number(row.match_id);
      if (reassignsResult) applyMatch(id, patch);
      else Object.assign(liveMatches.get(id), patch);
    }
    if (sourceRating && (!/^(?:\d+)$/.test(String(sourceRating.games_played)) ||
        Number(liveRating(sourceKey).games_played) !== 0)) {
      fail(`The saved rated history for ${from} could not be fully reassigned.`, 'unverified_history');
    }
  } catch (error) {
    if (error.slapsCode !== 'unverified_history') throw error;
    result.blocked = error.message;
    result.changesElo = false;
    result.playerUpdates = [];
    const savedInteger = value => (typeof value === 'number' || typeof value === 'string' && value.trim()) &&
      Number.isSafeInteger(Number(value));
    if (!removed.size && savedInteger(targetRating?.elo) && savedInteger(targetRating?.games_played) &&
        Number(targetRating.games_played) >= 0) {
      result.canPreserveElo = true;
      result.preservedElo = { elo: Number(targetRating.elo), games_played: Number(targetRating.games_played) };
      if (preserveElo) {
        // The catalogue links the names. The original matches, snapshots and
        // both players' saved rating rows remain in place.
        result.can_commit = true;
        result.preservingElo = true;
        result.blocked = null;
      }
    }
    return result;
  }
  if (preserveElo) {
    fail('This merge can now be verified. Preview the recalculated Elo before saving.', 'stale_preview');
  }

  for (const row of ordered) {
    const id = Number(row.match_id);
    const updated = liveMatches.get(id);
    if (!updated) {
      result.removedMatchIds.push(id);
      continue;
    }
    const fields = [...nameFields, ...snapshotFields].filter(field => row[field] !== updated[field]);
    if (fields.length) result.matchUpdates.push({ match_id: id,
      changes: Object.fromEntries(fields.map(field => [field, updated[field]])) });
  }
  if (sourceRating) {
    const keepRating = !liveRating(targetKey);
    result.ratings.push({ player_name: sourceRating.player_name, before: currentValues(sourceRating),
      after: keepRating ? { player_name: to } : null });
  }
  for (const player of changedRatings) {
    if (player === sourceKey) continue;
    const updated = liveRating(player);
    const original = player === targetKey ? targetRating : ratings.find(row => key(row.player_name) === player);
    const before = currentValues(original);
    const after = currentValues(updated);
    if (before && before.elo === after.elo && before.games_played === after.games_played) continue;
    if (!original && player === targetKey && sourceRating?.flag) after.flag = sourceRating.flag;
    result.ratings.push({ player_name: updated.player_name, before, after });
  }
  result.affected_matches = ordered.filter(row =>
    affectedIds.has(Number(row.match_id)) || result.matchUpdates.some(update => update.match_id === Number(row.match_id))).map(view);
  result.can_commit = true;
  return result;
}

function slapsLegacyPlayerConflicts_(matches, source, target, view) {
  const key = slapsLegacyEloKey;
  const toTarget = value => key(value) === source ? target : key(value);
  const conflicts = [];
  const groups = new Map();
  for (const row of matches) {
    const before = [key(row.player1), key(row.player2)];
    const moving = before.includes(source);
    if (!moving && !before.includes(target)) continue;
    const [first, second] = [row.player1, row.player2].map(toTarget);
    const id = Number(row.match_id);
    if (moving && first && first === second) {
      conflicts.push({ id: `self:${id}`, type: 'self_match', match_ids: [id], matches: [view(row)],
        message: 'These profiles played each other. Merging them would turn this result into a self-match.',
        options: [{ value: `remove:${id}`, label: `Remove match #${id}` }] });
      continue;
    }
    const date = slapsLegacyEloDay_(row.date);
    const winner = toTarget(row.winner);
    if (!date || !first || !second || ![first, second].includes(winner)) continue;
    const sides = [1, 2].map(side => [side === 1 ? first : second, ...['games', 'slaps'].map(field => {
      const value = row[`player${side}_${field}`];
      if (value == null || value === '' || (typeof value === 'string' && !value.trim())) return null;
      const score = Number(value);
      return Number.isFinite(score) ? score : String(value).trim();
    })]).sort((a, b) => a[0].localeCompare(b[0]));
    const fingerprint = JSON.stringify([date, winner, sides]);
    if (!groups.has(fingerprint)) groups.set(fingerprint, []);
    groups.get(fingerprint).push({ row, moving, id });
  }
  for (const entries of groups.values()) {
    if (!entries.some(entry => entry.moving) || !entries.some(entry => !entry.moving)) continue;
    entries.sort((a, b) => a.id - b.id);
    const ids = entries.map(entry => entry.id);
    conflicts.push({ id: `duplicate:${ids.join(',')}`, type: 'duplicate', match_ids: ids,
      matches: entries.map(entry => view(entry.row)),
      message: 'These results would have the same date, players, winner and scores after merging.',
      options: [...ids.map(id => ({ value: `keep:${id}`, label: `Keep only match #${id}` })),
        { value: 'keep_all', label: 'Keep all as separate matches' }] });
  }
  return conflicts;
}
