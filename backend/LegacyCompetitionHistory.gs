const SLAPS_LEGACY_MATCH_STAGES = ['league', 'knockout', 'quarter_final', 'semi_final', 'final', 'third_place'];

// Only stage labels and competition settings are editable through this plan.
// Placements are projected separately from the original saved match results.
function slapsPlanLegacyCompetitionEdit_(change, matches, competition, currentDetails) {
  const key = slapsLegacyEloKey;
  const validStages = new Set(['', ...SLAPS_LEGACY_MATCH_STAGES]);
  function fail(message, code = 'invalid_request') {
    throw Object.assign(new Error(message), { code, slapsCode: code });
  }
  const integerId = value => typeof value === 'number' || typeof value === 'string' && /^\d+$/.test(value.trim())
    ? Number(value) : NaN;
  const name = key(competition?.name);
  if (!name || name !== key(change?.source)) fail('Choose an existing competition.', 'not_found');
  const { kind, format, world_championship, stages } = change;
  if (kind !== 'competition_edit' || !['league', 'league_knockout'].includes(format)) {
    fail('Choose League or League and knockout.');
  }
  if (typeof world_championship !== 'boolean' || !Array.isArray(stages)) {
    fail('Provide the competition settings and any match stage changes.');
  }
  if (world_championship && format !== 'league_knockout') {
    fail('A World Championship needs a knockout stage and a recorded final.');
  }

  const eventMatches = [];
  const counts = new Map();
  const eventById = new Map();
  for (const row of matches) {
    const id = integerId(row.match_id);
    counts.set(id, (counts.get(id) || 0) + 1);
    if (key(row.competition_name) === name) {
      eventMatches.push(row);
      eventById.set(id, row);
    }
  }
  if (!eventMatches.length) fail('No recorded results were found for this competition.', 'not_found');

  const nextStages = new Map();
  const matchUpdates = [];
  const affectedMatches = [];
  for (const entry of stages) {
    const matchId = integerId(entry?.match_id);
    if (!Number.isSafeInteger(matchId) || matchId < 1 || !eventById.has(matchId)) {
      fail('Every selected result must belong to this competition.');
    }
    if (counts.get(matchId) !== 1 || nextStages.has(matchId)) {
      fail(`Match #${matchId} is listed more than once. Select one stage for that result.`);
    }
    const { stage } = entry;
    if (!validStages.has(stage)) fail(`Choose a valid stage for match #${matchId}.`);
    nextStages.set(matchId, stage);
    const row = eventById.get(matchId);
    const previousStage = row.stage ?? '';
    if (previousStage === stage) continue;
    matchUpdates.push({ match_id: matchId, changes: { stage } });
    const { date, player1, player2, winner, competition_name } = row;
    affectedMatches.push({ match_id: matchId, date, player1, player2, winner, competition_name,
      stage, previous_stage: previousStage });
  }

  let final;
  const taggingPlacement = [...nextStages.values()].some(stage => stage === 'final' || stage === 'third_place');
  if (format === 'league_knockout' || taggingPlacement) {
    function placement(stage, label) {
      const rows = eventMatches.filter(row => (nextStages.get(integerId(row.match_id)) ?? row.stage) === stage);
      if (rows.length > 1) fail(`Choose only one ${label} for this competition.`, 'competition_conflict');
      if (!rows.length) return null;
      const row = rows[0];
      const id = integerId(row.match_id);
      const players = [key(row.player1), key(row.player2)];
      if (!Number.isSafeInteger(id) || id < 1 || counts.get(id) !== 1 ||
          !players[0] || !players[1] || players[0] === players[1] || !players.includes(key(row.winner))) {
        fail(`The ${label} needs a saved result with two different players and a recorded winner.`, 'competition_conflict');
      }
      return players;
    }
    final = placement('final', 'final');
    const thirdPlace = placement('third_place', 'third-place match');
    if (final && thirdPlace?.some(player => final.includes(player))) {
      fail('The final and third-place match must involve different players.', 'competition_conflict');
    }
  }

  if (!matchUpdates.length && currentDetails?.format === format &&
      (currentDetails.world_championship === true) === world_championship) {
    fail('Change the competition settings or at least one match stage.');
  }
  const details = { format, world_championship };
  let message = 'Save the league format. Existing stage labels will be retained.';
  if (format === 'league_knockout') {
    message = world_championship && !final
      ? 'Save the World Championship format. A champion can be shown once a final is recorded.'
      : 'Save the league and knockout format using the recorded results.';
  }
  return { matchUpdates, affectedMatches, details, message };
}
