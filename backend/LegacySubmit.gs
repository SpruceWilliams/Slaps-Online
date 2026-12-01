const SLAPS_LEGACY_SUBMISSION_SHEET = 'slaps_submission_receipts';
const SLAPS_LEGACY_SUBMISSION_HEADERS = ['request_digest', 'payload_digest', 'match_id', 'elo_applied'];

function slapsLegacyMatchRecording(workbook) {
  const fixtures = Boolean(workbook && typeof slapsManagedTournamentEnabled_ === 'function' &&
    slapsManagedTournamentEnabled_(workbook));
  return slapsLegacyAdminJson_({ atomic_results: true, stage: true, nationality: true,
    blank_friendly_competition: true, fixture_scoring: fixtures });
}

function slapsLegacySubmit(e, openWorkbook) {
  try {
    const data = slapsLegacySubmissionData_(e.parameter || {});
    const receipt = slapsLegacyAdminLocked_(() => slapsLegacySaveSubmission_(openWorkbook(), data));
    return slapsLegacyAdminJson_({ success: true, ...receipt });
  } catch (error) {
    const code = error.slapsCode || 'unavailable';
    if (!error.slapsCode) console.error('Public result could not be confirmed', error);
    return slapsLegacyAdminJson_({ success: false, code, error: error.slapsCode ? error.message :
      'The save could not be confirmed. Retry the same draft.' });
  }
}

function slapsLegacySubmissionData_(form) {
  function text(field, label, limit, required = false) {
    const value = form[field] ?? '';
    if (typeof value !== 'string' || value.length > limit || /[\u0000-\u001f\u007f]/.test(value) ||
        (required && !value.trim())) slapsLegacyAdminFail_('Enter a valid ' + label + '.', 'invalid_request');
    return value.trim();
  }
  const date = text('date', 'played date', 10, true);
  const day = Date.parse(date);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(day) || new Date(day).toISOString().slice(0, 10) !== date) {
    slapsLegacyAdminFail_('Enter a valid played date.', 'invalid_request');
  }
  const request_id = text('request_id', 'submission ID', 120, true);
  if (!/^[A-Za-z0-9_-]{16,120}$/.test(request_id)) slapsLegacyAdminFail_('This draft has an invalid submission ID.', 'invalid_request');
  const matchtype = text('matchtype', 'match type', 16, true);
  if (!['friendly', 'headtohead', 'tournament'].includes(matchtype)) slapsLegacyAdminFail_('Choose a match type.', 'invalid_request');
  const event_id = text('event_id', 'event ID', 120);
  const fixture_id = text('fixture_id', 'fixture ID', 160);
  if (Boolean(event_id) !== Boolean(fixture_id) || (event_id && matchtype !== 'tournament')) {
    slapsLegacyAdminFail_('Select a valid tournament fixture.', 'invalid_request');
  }
  const stage = text('stage', 'tournament stage', 24);
  if (stage && (matchtype !== 'tournament' || !SLAPS_LEGACY_MATCH_STAGES.includes(stage))) {
    slapsLegacyAdminFail_('Choose a valid tournament stage.', 'invalid_request');
  }
  const data = { request_id, date, matchtype, event_id, fixture_id, stage,
    player1: text('player1', 'first player name', 80, true), player2: text('player2', 'second player name', 80, true),
    winnername: text('winnername', 'winner', 80, true), refname: text('refname', 'referee name', 80),
    competitionname: text('competitionname', 'competition name', 120, matchtype !== 'friendly' && !event_id) };
  for (const side of [1, 2]) {
    const field = 'player' + side + 'nationality';
    const code = text(field, 'nationality', 2).toUpperCase();
    if (code && !/^[A-Z]{2}$/.test(code)) slapsLegacyAdminFail_('Choose a valid nationality.', 'invalid_request');
    data[field] = code === 'UK' ? 'GB' : code;
    for (const metric of ['games', 'slaps', 'yellow', 'red']) {
      const scoreField = 'player' + side + metric;
      const score = form[scoreField] ?? '';
      if (typeof score !== 'string' || !/^\d{1,5}$/.test(score) || Number(score) > 10000) {
        slapsLegacyAdminFail_('Enter whole numbers from 0 to 10000 for scores and cards.', 'invalid_request');
      }
      data[scoreField] = Number(score);
    }
  }
  return data;
}

function slapsLegacySubmissionJournal_(workbook) {
  const sheet = workbook.getSheetByName(SLAPS_LEGACY_SUBMISSION_SHEET);
  if (!sheet) return { sheet, rows: [] };
  const range = "'" + SLAPS_LEGACY_SUBMISSION_SHEET + "'!A:D";
  const [headers, ...rows] = Sheets.Spreadsheets.Values.get(workbook.getId(), range,
    { valueRenderOption: 'UNFORMATTED_VALUE' }).values || [];
  if (JSON.stringify(headers) !== JSON.stringify(SLAPS_LEGACY_SUBMISSION_HEADERS)) {
    throw new Error('The submission receipt sheet has unexpected columns.');
  }
  return { sheet, rows };
}

function slapsLegacySubmissionReceipt_(journal, requestId, payloadDigest) {
  const requestDigest = slapsLegacyAdminDigest(requestId);
  const matching = journal.rows.filter(row => row[0] === requestDigest);
  if (!matching.length) return null;
  const saved = matching[0];
  if (matching.length !== 1 || !Number.isSafeInteger(saved[2]) || saved[2] < 1 || typeof saved[3] !== 'boolean') {
    throw new Error('Invalid stored submission receipt.');
  }
  if (payloadDigest && saved[1] !== payloadDigest) {
    slapsLegacyAdminFail_('This draft ID was already used. Start a new draft for a different result.', 'submission_conflict');
  }
  return { matchId: saved[2], elo_applied: saved[3], replayed: true };
}

// Call from the original save handler while its script lock is still held.
function slapsLegacyRecordedSubmission(workbook, requestId) {
  if (typeof requestId !== 'string' || !/^[A-Za-z0-9_-]{16,120}$/.test(requestId)) return null;
  const receipt = slapsLegacySubmissionReceipt_(slapsLegacySubmissionJournal_(workbook), requestId);
  return receipt && slapsLegacyAdminJson_({ success: true, ...receipt });
}

function slapsLegacySaveSubmission_(workbook, data) {
  const requestDigest = slapsLegacyAdminDigest(data.request_id);
  const payloadDigest = slapsLegacyAdminDigest(JSON.stringify(data));
  const journal = slapsLegacySubmissionJournal_(workbook);
  const saved = slapsLegacySubmissionReceipt_(journal, data.request_id, payloadDigest);
  if (saved) return saved;

  const matches = slapsLegacyAdminTable_(workbook, 'matches', 'match_id', true);
  if (matches.requestIds.has(data.request_id)) {
    const match = matches.requestIds.get(data.request_id);
    if (!match) slapsLegacyAdminFail_('More than one existing row uses this draft ID. Contact an admin.', 'submission_conflict');
    return { matchId: Number(match.match_id), elo_applied: String(match.elo_applied).toLowerCase() === 'true', replayed: true };
  }
  const ratings = slapsLegacyAdminTable_(workbook, 'ratings', 'player_name');
  const catalogue = slapsLegacyCatalogue_(workbook);
  slapsLegacyResolveSubmissionAliases(workbook, data, catalogue, true);
  const key = slapsLegacyEloKey;
  const names = new Map();
  function remember(name) {
    if (typeof name === 'string' && key(name) && !names.has(key(name))) names.set(key(name), name.trim());
  }
  for (const row of ratings.rows) remember(row.player_name);
  for (const { row } of catalogue.entries.values()) if (row.kind === 'player') remember(row.name);
  for (const row of matches.rows) {
    remember(row.player1);
    remember(row.player2);
  }
  for (const field of ['player1', 'player2', 'winnername', 'refname']) data[field] = names.get(key(data[field])) || data[field];
  const [first, second, winner] = [data.player1, data.player2, data.winnername].map(key);
  if (!first || !second || first === second || ![first, second].includes(winner)) {
    slapsLegacyAdminFail_('Choose two different players and select their winner.', 'invalid_request');
  }
  let fixture;
  if (data.fixture_id) {
    if (typeof slapsManagedTournamentSubmission_ !== 'function') {
      slapsLegacyAdminFail_('The tournament scorecard is unavailable.', 'unavailable');
    }
    fixture = slapsManagedTournamentSubmission_(workbook, data, matches.rows);
    if (!fixture || typeof fixture.eloEligible !== 'boolean' || !fixture.competitionName ||
        !SLAPS_LEGACY_MATCH_STAGES.includes(fixture.stage) || typeof fixture.requests !== 'function') {
      throw new Error('Invalid managed fixture plan.');
    }
  }
  const rated = fixture ? fixture.eloEligible : data.matchtype !== 'friendly';
  if (rated && !data.refname) slapsLegacyAdminFail_('Enter the referee’s name for a rated result.', 'invalid_request');
  const matchId = matches.rows.reduce((max, row) => Math.max(max, Number(row.match_id) || 0), slapsLegacyLastAssignedMatchId()) + 1;
  if (!Number.isSafeInteger(matchId) || matchId < 1) throw new Error('Invalid next match ID.');
  const stage = fixture?.stage || data.stage;
  const match = { match_id: matchId, date: data.date, played_date: data.date, player1: data.player1, player2: data.player2,
    winner: first === winner ? data.player1 : data.player2, referee: data.refname || (data.matchtype === 'friendly' ? 'NA' : ''),
    match_type: data.matchtype, competition_name: fixture?.competitionName || data.competitionname, elo_applied: rated,
    ...(stage ? { stage } : {}) };
  const ratingUpdates = [];
  const catalogueChanges = [];
  const before = [];
  for (const side of [1, 2]) {
    for (const metric of ['games', 'slaps', 'yellow', 'red']) match['player' + side + '_' + metric] = data['player' + side + metric];
    const name = data['player' + side];
    const known = ratings.rows.filter(row => key(row.player_name) === key(name));
    const player = known[0];
    if (rated && (known.length > 1 || player && (player.elo === '' || player.games_played === '' ||
        !Number.isSafeInteger(Number(player.elo)) || !Number.isSafeInteger(Number(player.games_played)) ||
        Number(player.games_played) < 0))) {
      slapsLegacyAdminFail_('A saved player rating needs checking before this result can be rated.', 'unverified_history');
    }
    before.push(player ? { elo: Number(player.elo), games_played: Number(player.games_played) } : { elo: 1000, games_played: 0 });
    const nationality = data['player' + side + 'nationality'];
    if (nationality && !names.has(key(name))) {
      const directoryKey = slapsLegacyCatalogueKey_('player', name);
      catalogueChanges.push({ key: directoryKey, row: { kind: 'player', name, nationality, aliases: [] } });
    }
  }
  const after = rated ? slapsLegacyEloV27(before[0], before[1], first === winner) : [];
  for (const [index, standing] of before.entries()) {
    const side = index + 1;
    const prefix = 'p' + side + '_elo_';
    match[prefix + 'before'] = rated ? standing.elo : '';
    match[prefix + 'after'] = rated ? after[index] : '';
    match[prefix + 'delta'] = rated ? after[index] - standing.elo : '';
    if (rated) {
      const name = data['player' + side];
      const flag = catalogueChanges.find(change => key(change.row.name) === key(name))?.row.nationality ||
        catalogue.entries.get(slapsLegacyCatalogueKey_('player', name))?.row.nationality;
      ratingUpdates.push({ player_name: name, after: { elo: after[index], games_played: standing.games_played + 1,
        ...(flag && !ratings.locations.has(key(name)) ? { flag } : {}) } });
    }
  }
  const fixtureRequests = fixture ? fixture.requests(matchId, match) : [];
  if (fixture && (!Array.isArray(fixtureRequests) || !fixtureRequests.length)) throw new Error('Missing managed fixture update.');
  slapsLegacyAdminCommit_(workbook, matches, ratings, { operation: 'submit_match', matchInsert: match,
    matchUpdates: [], ratingUpdates, removedMatchIds: [], catalogueChanges,
    receipt: { sheet: journal.sheet, values: [requestDigest, payloadDigest, matchId, rated] },
    fixtureRequests }, catalogue);
  return { matchId, elo_applied: rated, replayed: false };
}
