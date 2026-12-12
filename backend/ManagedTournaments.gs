const SLAPS_MANAGED_SHEET = 'slaps_tournaments';
const SLAPS_MANAGED_HEADERS = ['event_id', 'state'];
const SLAPS_MANAGED_APPLICATIONS = 'SLAPS_MANAGED_APPLICATION:';
const SLAPS_MANAGED_FORMATS = ['round_robin', 'groups_knockout', 'knockout'];
const SLAPS_MANAGED_TIEBREAKS = ['differential', 'rounds', 'slaps', 'head_to_head'];

function slapsManagedTournamentEnabled_(workbook) {
  const properties = PropertiesService.getScriptProperties();
  return properties.getProperty('SLAPS_MANAGED_TOURNAMENTS') === 'true' &&
    properties.getProperty('SLAPS_MANAGED_TOURNAMENT_BOOK') === workbook.getId();
}

function slapsManagedRead_(workbook) {
  const sheet = workbook.getSheetByName(SLAPS_MANAGED_SHEET);
  const events = [];
  if (!sheet) return { sheet, events };
  const [headers, ...rows] = sheet.getDataRange().getValues();
  if (JSON.stringify(headers.slice(0, 2)) !== JSON.stringify(SLAPS_MANAGED_HEADERS)) throw new Error('Unexpected tournament sheet columns.');
  for (const [index, [id, value]] of rows.entries()) {
    if (!id || !String(id).startsWith('event-')) continue;
    const event = JSON.parse(value);
    if (event?.id !== id || events.some(entry => entry.event.id === id)) throw new Error('Invalid tournament record.');
    events.push({ event, rowIndex: index + 1 });
  }
  return { sheet, events };
}

function slapsManagedFind_(stored, reference) {
  const key = slapsLegacyEloKey(reference);
  return key && stored.events.find(({ event }) => [event.id, event.name, ...event.aliases].some(value => slapsLegacyEloKey(value) === key));
}

function slapsManagedToday_(workbook) {
  return Utilities.formatDate(new Date(), workbook.getSpreadsheetTimeZone(), 'yyyy-MM-dd');
}

function slapsManagedPlayers_(workbook) {
  const players = new Map();
  const { entries } = slapsLegacyCatalogue_(workbook);
  for (const { row } of entries.values()) {
    if (row.kind !== 'player') continue;
    players.set(slapsLegacyEloKey(row.name), row);
    if (row.player_id) players.set(row.player_id, row);
  }
  for (const { row } of entries.values()) {
    if (row.kind !== 'player') continue;
    for (const alias of [...row.aliases, ...(row.previous_ids || [])]) players.set(slapsLegacyEloKey(alias), row);
  }
  return players;
}

function slapsManagedPlayer_(name, players, id) {
  const current = players.get(slapsLegacyEloKey(id)) || players.get(slapsLegacyEloKey(name));
  return { name: current?.name || name, nationality: current?.nationality || '', archived: current?.archived === true,
    player_id: current?.player_id || '', display_name: current?.display_name || name, player_code: current?.player_code || '' };
}

function slapsManagedView_(event, matches, players, today, timezone) {
  const roster = event.roster.map(player => ({ id: player.id, ...slapsManagedPlayer_(player.name, players, player.player_id) }));
  const identities = new Map(roster.map(player => [slapsLegacyEloKey(player.name), player.id]));
  const rosterIds = new Map(roster.filter(player => player.player_id).map(player => [player.player_id, player.id]));
  const byMatch = new Map(matches.map(row => [String(row.match_id), row]));
  const results = Object.entries(event.fixture_matches).flatMap(([fixtureId, matchId]) => {
    const row = byMatch.get(String(matchId));
    if (!row) return [];
    const player = field => slapsManagedPlayer_(row[field], players, row[field + '_id']).name || '';
    const id = field => rosterIds.get(row[field + '_id']) || identities.get(slapsLegacyEloKey(player(field))) || '';
    return [{ fixture_id: fixtureId, match_id: Number(row.match_id), date: row.played_date || slapsLegacyAdminDate_(row.date, timezone),
      player1: player('player1'), player2: player('player2'), winner: player('winner'),
      player1_id: id('player1'), player2_id: id('player2'), winner_id: id('winner'),
      player1_games: row.player1_games, player2_games: row.player2_games, player1_slaps: row.player1_slaps,
      player2_slaps: row.player2_slaps, p1_elo_delta: row.p1_elo_delta, p2_elo_delta: row.p2_elo_delta,
      elo_applied: row.elo_applied === true || String(row.elo_applied).toLowerCase() === 'true', status: row.status || 'accepted' }];
  });
  const view = slapsCompetitionView({ ...event, participant_ids: roster.map(player => player.id) }, results, roster, today);
  const profiles = new Map(roster.map(player => [player.id, player]));
  const archived = new Set(roster.filter(player => player.archived && !view.withdrawn_ids.includes(player.id)).map(player => player.id));
  for (const player of [...view.participants, ...view.final_standings, ...view.groups.flatMap(group => group.standings)]) {
    const profile = profiles.get(player.id);
    player.profile_id = profile?.player_id || profile?.name;
  }
  for (const fixture of view.fixtures) {
    for (const side of [1, 2]) {
      const field = 'player' + side;
      const profile = profiles.get(fixture[field + '_id']);
      fixture[field + '_profile_id'] = profile?.player_id || profile?.name;
      fixture[field + '_display_name'] = profile?.display_name;
      fixture[field + '_code'] = profile?.player_code;
    }
    if (event.cancelled && !fixture.result) fixture.status = 'cancelled';
    if (fixture.status === 'ready' && [fixture.player1_id, fixture.player2_id].some(id => archived.has(id))) fixture.status = 'waiting';
  }
  if (archived.size && view.status !== 'completed') view.issues.push('An archived entrant must be restored or withdrawn before their next fixture.');
  if (roster.length < 2 || (event.format === 'groups_knockout' &&
      view.groups.some(group => group.standings.length < event.qualify_per_group))) {
    view.issues.push('The competition needs more approved entrants for its configured schedule.');
    for (const fixture of view.fixtures) if (fixture.status === 'ready') fixture.status = 'waiting';
    view.final_standings = [];
    view.winner = null;
    if (view.status === 'completed') view.status = 'scheduled';
  }
  if (identities.size !== roster.length) {
    view.issues.push('Two entrants now share a player profile. The organiser needs to review the roster.');
    view.conflicts.push({ reason: 'Two entrants now share a player profile.' });
  }
  const status = event.cancelled ? 'cancelled' : today >= event.date && view.status === 'scheduled' ? 'in_progress' : view.status;
  return { ...view, id: event.id, name: event.name, date: event.date, aliases: event.aliases,
    as_of: today, revision: slapsLegacyAdminDigest(JSON.stringify([event.revision, roster, results])), status,
    approved: roster.map(({ name }) => ({ name })), registration_open: slapsManagedRegistrationOpen_(event, today),
    world_championship: event.world_championship, has_league_scorecard: event.format !== 'knockout',
    final_standings: event.cancelled ? [] : view.final_standings, winner: event.cancelled ? null : view.winner,
    accepts_results: !event.cancelled && view.fixtures.some(fixture => fixture.status === 'ready') };
}

function slapsManagedRegistrationOpen_(event, today) {
  return event.registration_open === true && !event.cancelled && today <= event.date && !Object.keys(event.fixture_matches).length;
}

function slapsManagedSummary_(view) {
  return { id: view.id, name: view.name, date: view.date, location: view.location, status: view.status,
    aliases: view.aliases, managed: true, registration_open: view.registration_open, approved: view.approved,
    world_championship: view.world_championship, has_league_scorecard: view.has_league_scorecard,
    matchCount: view.stats.played, accepts_results: view.accepts_results, podium: slapsManagedPodium_(view) };
}

function slapsManagedPodium_(view) {
  if (view.status !== 'completed' || !view.winner) return [];
  const games = view.fixtures.filter(fixture => fixture.status === 'complete' && fixture.result);
  const completed = games.map(fixture => fixture.result.date).sort().pop();
  const recorded = new Set(games.flatMap(fixture => [fixture.player1_id, fixture.player2_id]));
  if (!completed || !recorded.has(view.winner.id) ||
      (view.format !== 'round_robin' && !games.some(fixture => fixture.stage === 'final'))) return [];
  const counted = place => view.final_standings.filter(row => row.rank === place).length === 1;
  const places = view.format === 'round_robin' ? [1, 2] : [1, 2, 3];
  return view.final_standings.filter(row => places.includes(row.rank) && counted(row.rank) && recorded.has(row.id) &&
    (row.rank !== 3 || games.some(fixture => fixture.stage === 'third_place' && fixture.winner_id === row.id)))
    .map(row => ({ player_name: row.name, player_id: row.profile_id, event_id: view.id, event_name: view.name, date: completed, place: row.rank,
      world_championship: view.world_championship,
      title: row.rank === 1 && view.world_championship ? 'World Champion' : ['Winner', 'Runner-up', 'Third place'][row.rank - 1] }));
}

function slapsManagedTournamentGet(action, workbook, parameters) {
  const enabled = slapsManagedTournamentEnabled_(workbook);
  if (!enabled) return slapsLegacyAdminJson_({ managed_tournaments: false });
  const stored = slapsManagedRead_(workbook);
  const reference = parameters?.competition;
  const entry = action === 'managed_competition' ? slapsManagedFind_(stored, reference) : null;
  const all = { managed_tournaments: true, upcoming: [], in_progress: [], past: [] };
  if (action === 'managed_competition' && !entry) return slapsLegacyAdminJson_({ managed_tournaments: true, competition: null });
  if (!entry && !stored.events.length) return slapsLegacyAdminJson_(all);
  const matches = slapsLegacyAdminTable_(workbook, 'matches', 'match_id').rows;
  const players = slapsManagedPlayers_(workbook);
  const timezone = workbook.getSpreadsheetTimeZone();
  const today = slapsManagedToday_(workbook);
  const project = event => slapsManagedView_(event, matches, players, today, timezone);
  if (entry) return slapsLegacyAdminJson_({ managed_tournaments: true, competition: project(entry.event) });
  for (const { event } of stored.events) {
    const summary = slapsManagedSummary_(project(event));
    const bucket = { scheduled: 'upcoming', in_progress: 'in_progress' }[summary.status] || 'past';
    all[bucket].push(summary);
  }
  for (const key of ['upcoming', 'in_progress', 'past']) all[key].sort((a, b) => a.date.localeCompare(b.date) || a.name.localeCompare(b.name));
  return slapsLegacyAdminJson_(all);
}

function slapsManagedStateRequest_(sheet, entry, event) {
  const json = JSON.stringify(event);
  if (json.length > 47000) slapsLegacyAdminFail_('The tournament is too large for this workbook.', 'tournament_limit');
  const values = [event.id, json].map(value => ({ userEnteredValue: { stringValue: value } }));
  if (!entry) return { appendCells: { sheetId: sheet.getSheetId(), fields: 'userEnteredValue', rows: [{ values }] } };
  return { updateCells: { start: { sheetId: sheet.getSheetId(), rowIndex: entry.rowIndex, columnIndex: 0 },
    fields: 'userEnteredValue', rows: [{ values }] } };
}

function slapsManagedPersist_(workbook, stored, entry, event, action) {
  let sheet = stored.sheet;
  if (!sheet) {
    sheet = workbook.insertSheet(SLAPS_MANAGED_SHEET);
    sheet.getRange(1, 1, 1, SLAPS_MANAGED_HEADERS.length).setValues([SLAPS_MANAGED_HEADERS]);
    sheet.hideSheet();
    SpreadsheetApp.flush();
  }
  event.revision++;
  const values = ['audit-' + Utilities.getUuid(), JSON.stringify({ event_id: event.id, revision: event.revision,
    at: new Date().toISOString(), action })].map(value => ({ userEnteredValue: { stringValue: value } }));
  const requests = [slapsManagedStateRequest_(sheet, entry, event),
    { appendCells: { sheetId: sheet.getSheetId(), fields: 'userEnteredValue', rows: [{ values }] } }];
  Sheets.Spreadsheets.batchUpdate({ requests }, workbook.getId());
}

// The match workbook can be publicly readable even when a sheet is hidden.
function slapsManagedApplications_(eventId) {
  const prefix = SLAPS_MANAGED_APPLICATIONS + eventId + ':';
  const properties = PropertiesService.getScriptProperties().getProperties();
  return Object.entries(properties).filter(([name]) => name.startsWith(prefix)).map(([, value]) => JSON.parse(value))
    .sort((a, b) => a.submitted_at.localeCompare(b.submitted_at));
}

function slapsManagedSaveApplication_(eventId, application) {
  PropertiesService.getScriptProperties().setProperty(SLAPS_MANAGED_APPLICATIONS + eventId + ':' + application.id, JSON.stringify(application));
}

function slapsManagedTournamentPost(e, openWorkbook) {
  try {
    if (e.parameter.action !== 'tournament_apply' || String(e.parameter.payload || '').length > 800) {
      slapsLegacyAdminFail_('Invalid tournament application.', 'invalid_request');
    }
    let data;
    try { data = JSON.parse(e.parameter.payload); }
    catch { slapsLegacyAdminFail_('Invalid tournament application.', 'invalid_request'); }
    const result = slapsLegacyAdminLocked_(() => {
      const workbook = openWorkbook();
      if (!slapsManagedTournamentEnabled_(workbook)) slapsLegacyAdminFail_('Tournament applications are unavailable.', 'unavailable');
      const stored = slapsManagedRead_(workbook);
      const entry = slapsManagedFind_(stored, data?.event_id);
      if (!entry || !slapsManagedRegistrationOpen_(entry.event, slapsManagedToday_(workbook))) {
        slapsLegacyAdminFail_('This tournament is closed for applications.', 'registration_closed');
      }
      const { event } = entry;
      const players = slapsManagedPlayers_(workbook);
      const applicant = slapsManagedPlayer_(slapsLegacyValidateName_(data.name, 80, 'Enter your name.'), players);
      if (applicant.archived) slapsLegacyAdminFail_('This player is archived. Contact the event organiser.', 'invalid_request');
      const { name } = applicant;
      const samePlayer = applicant => slapsLegacyEloKey(slapsManagedPlayer_(applicant.name, players).name) === slapsLegacyEloKey(name);
      if (!slapsManagedApplications_(event.id).some(samePlayer) && !event.roster.some(samePlayer)) {
        slapsManagedSaveApplication_(event.id, { id: Utilities.getUuid(), name, status: 'pending', submitted_at: new Date().toISOString() });
      }
      return { success: true, status: 'pending' };
    });
    return slapsLegacyAdminJson_(result);
  } catch (error) {
    if (!error.slapsCode) console.error('Tournament application failed', error);
    return slapsLegacyAdminJson_({ success: false, code: error.slapsCode || 'unavailable',
      error: error.slapsCode ? error.message : 'The application could not be saved.' });
  }
}

function slapsManagedTournamentSubmission_(workbook, data, matches) {
  if (!data.event_id && !data.fixture_id) return null;
  const entry = slapsManagedTournamentEnabled_(workbook) && slapsManagedFind_(slapsManagedRead_(workbook), data.event_id);
  if (!entry || !data.fixture_id) slapsLegacyAdminFail_('This tournament fixture is unavailable.', 'fixture_unavailable');
  const { event } = entry;
  const today = slapsManagedToday_(workbook);
  if (event.cancelled || data.date < event.date || data.date > today || today < event.date) {
    slapsLegacyAdminFail_('This fixture can only be recorded from the tournament date, ' + event.date + '.', 'fixture_not_open');
  }
  const view = slapsManagedView_(event, matches, slapsManagedPlayers_(workbook), today, workbook.getSpreadsheetTimeZone());
  const fixture = view.fixtures.find(game => game.id === data.fixture_id);
  if (!fixture || (fixture.status !== 'ready') || view.conflicts.length) {
    slapsLegacyAdminFail_('This fixture changed or already has a result.', 'fixture_conflict');
  }
  const key = slapsLegacyEloKey;
  if (key(data.player1) !== key(fixture.player1) || key(data.player2) !== key(fixture.player2) ||
      [1, 2].some(side => {
        const profile = fixture['player' + side + '_profile_id'];
        return profile?.startsWith('p-') && data['player' + side + '_id'] && profile !== data['player' + side + '_id'];
      }) ||
      ![key(fixture.player1), key(fixture.player2)].includes(key(data.winnername))) {
    slapsLegacyAdminFail_('The submitted players do not match this fixture.', 'fixture_conflict');
  }
  const sheet = workbook.getSheetByName(SLAPS_MANAGED_SHEET);
  return { competitionId: event.id, competitionName: event.name, stage: fixture.stage, eloEligible: event.elo_eligible,
    refereeRequired: event.referee_required === true || event.elo_eligible,
    requests(matchId) {
      const next = { ...event, revision: event.revision + 1, fixture_matches: { ...event.fixture_matches, [fixture.id]: matchId } };
      return [slapsManagedStateRequest_(sheet, entry, next)];
    } };
}

function slapsManagedTournamentCorrection_(workbook, matches, matchId, replacement) {
  if (!slapsManagedTournamentEnabled_(workbook)) return;
  const found = slapsManagedRead_(workbook).events.find(({ event }) => Object.values(event.fixture_matches).some(id => Number(id) === Number(matchId)));
  if (!found) return;
  const { event } = found;
  if (replacement && (slapsLegacyEloKey(replacement.competition_name) !== slapsLegacyEloKey(event.name) ||
    (replacement.elo_applied === true || String(replacement.elo_applied).toLowerCase() === 'true') !== event.elo_eligible)) {
    slapsLegacyAdminFail_('A tournament fixture must keep its competition and Elo eligibility.', 'fixture_conflict');
  }
  const corrected = matches.flatMap(row => Number(row.match_id) === Number(matchId) ? (replacement ? [replacement] : []) : [row]);
  const view = slapsManagedView_(event, corrected, slapsManagedPlayers_(workbook), slapsManagedToday_(workbook), workbook.getSpreadsheetTimeZone());
  const fixture = view.fixtures.find(game => Number(game.result?.match_id) === Number(matchId));
  if (view.conflicts.length || (replacement && fixture?.stage !== replacement.stage)) {
    slapsLegacyAdminFail_('This correction conflicts with a played tournament fixture. Review the affected bracket first.', 'fixture_conflict');
  }
}

function slapsManagedSettings_(data, previous, players, matches, stored) {
  const key = slapsLegacyEloKey;
  const text = (value, limit, label, optional = false) => (optional && !value ? '' :
    slapsLegacyValidateName_(value, limit, 'Enter a valid ' + label + '.'));
  const name = text(data.name, 120, 'tournament name');
  const date = String(data.date || '');
  const stamp = new Date(date + 'T00:00:00Z');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(stamp.getTime()) || stamp.toISOString().slice(0, 10) !== date) {
    slapsLegacyAdminFail_('Choose a valid tournament date.', 'invalid_request');
  }
  const matching = slapsManagedFind_(stored, name);
  if ((matching && matching.event.id !== previous?.id) || (!matching && matches.some(row => key(row.competition_name) === key(name)))) {
    slapsLegacyAdminFail_('Another competition already uses this name. Include the year or venue to distinguish it.', 'name_conflict');
  }
  if (!SLAPS_MANAGED_FORMATS.includes(data.format) || !Array.isArray(data.roster) || data.roster.length > 40) {
    slapsLegacyAdminFail_('Choose a tournament format and enter up to 40 roster names.', 'invalid_request');
  }
  const priorByName = new Map((previous?.roster || []).map(player => [key(slapsManagedPlayer_(player.name, players).name), player.id]));
  const roster = data.roster.map(value => {
    const player = slapsManagedPlayer_(text(value, 80, 'player name'), players);
    const id = priorByName.get(key(player.name));
    if (player.archived && !id) slapsLegacyAdminFail_('Restore an archived player before adding them.', 'invalid_request');
    return { id: id || 'player-' + Utilities.getUuid(), name: player.name,
      ...(player.player_id ? { player_id: player.player_id } : {}) };
  });
  const format = data.format;
  const group_count = format === 'groups_knockout' ? Number(data.group_count) : 1;
  const qualify_per_group = format === 'groups_knockout' ? Number(data.qualify_per_group) : 0;
  const meetings_per_pair = format === 'knockout' ? 1 : Number(data.meetings_per_pair);
  const win_points = Number(data.win_points), loss_points = Number(data.loss_points);
  const unique = new Set(roster.map(player => key(player.name)));
  if (unique.size !== roster.length || ![1, 2, 3].includes(meetings_per_pair) ||
      ![win_points, loss_points, group_count, qualify_per_group].every(Number.isSafeInteger) ||
      loss_points < 0 || win_points < loss_points || group_count < 1 || group_count > 20 ||
      (format === 'groups_knockout' && (qualify_per_group < 1 || group_count * qualify_per_group < 2 || group_count * qualify_per_group > 40))) {
    slapsLegacyAdminFail_('Check the roster, group counts, qualification places, meetings and match points.', 'invalid_request');
  }
  const tiebreak = data.tiebreak;
  if (!Array.isArray(tiebreak) || new Set(tiebreak).size !== tiebreak.length || tiebreak.some(rule => !SLAPS_MANAGED_TIEBREAKS.includes(rule))) {
    slapsLegacyAdminFail_('Choose distinct supported tie-breaks.', 'invalid_request');
  }
  const seed_pairs = format === 'round_robin' ? [] : data.seed_pairs;
  const seeds = format === 'knockout' ? roster.length : group_count * qualify_per_group;
  const slots = Math.max(2, 2 ** Math.ceil(Math.log2(seeds || 2)));
  if (!Array.isArray(seed_pairs) || (seed_pairs.length && (seed_pairs.length * 2 !== slots ||
      !seed_pairs.every(pair => Array.isArray(pair) && pair.length === 2 && pair.some(seed => seed <= seeds)) ||
      new Set(seed_pairs.flat()).size !== slots || seed_pairs.flat().some(seed => !Number.isInteger(seed) || seed < 1 || seed > slots)))) {
    slapsLegacyAdminFail_('Use each opening seed exactly once, with at least one player per match.', 'invalid_request');
  }
  return { name, date, format, roster, group_count, qualify_per_group, meetings_per_pair, win_points, loss_points, tiebreak,
    seed_pairs, scorecard: true, third_place: data.third_place === true && format !== 'round_robin',
    elo_eligible: data.elo_eligible === true, referee_required: data.referee_required === true || data.elo_eligible === true,
    world_championship: data.world_championship === true,
    registration_open: data.registration_open === true, cancelled: data.cancelled === true,
    location: text(data.location, 120, 'location', true), match_rules: text(data.match_rules, 320, 'match rules', true) };
}

function slapsManagedTournamentAdmin_(workbook, action, data) {
  if (!action.startsWith('tournament_')) return null;
  if (!slapsManagedTournamentEnabled_(workbook)) slapsLegacyAdminFail_('Managed tournaments are not enabled for this workbook.', 'unavailable');
  const stored = slapsManagedRead_(workbook);
  const entry = slapsManagedFind_(stored, data.event_id);
  const today = slapsManagedToday_(workbook);
  const timezone = workbook.getSpreadsheetTimeZone();
  const players = slapsManagedPlayers_(workbook);
  const matches = slapsLegacyAdminTable_(workbook, 'matches', 'match_id').rows;
  const project = event => slapsManagedView_(event, matches, players, today, timezone);
  if (action === 'tournament_state') return { events: stored.events.map(({ event }) => ({ id: event.id, name: event.name, date: event.date })),
    tournament: entry ? { ...entry.event, applications: slapsManagedApplications_(entry.event.id), view: project(entry.event) } : null };
  const reason = slapsLegacyValidateName_(data.reason, 240, 'Enter a reason for the change.');
  if (data.event_id && !entry) slapsLegacyAdminFail_('This tournament could not be found.', 'not_found');
  if (entry && entry.event.revision !== data.revision) slapsLegacyAdminFail_('The tournament changed. Reload it before saving.', 'stale_preview');
  const event = entry?.event || { id: 'event-' + Utilities.getUuid(), aliases: [], revision: 0,
    fixture_matches: {}, withdrawn_ids: [], late_withdrawn_ids: [], cancelled_fixture_ids: [], tie_resolutions: [] };
  const locked = Object.keys(event.fixture_matches).length > 0;
  if (action === 'tournament_save') {
    const settings = slapsManagedSettings_(data, entry?.event, players, matches, stored);
    const fixed = ['name', 'format', 'group_count', 'qualify_per_group', 'meetings_per_pair', 'third_place', 'elo_eligible', 'seed_pairs'];
    if (locked && (fixed.some(field => JSON.stringify(settings[field]) !== JSON.stringify(event[field])) ||
      JSON.stringify(settings.roster.map(player => player.id)) !== JSON.stringify(event.roster.map(player => player.id)))) {
      slapsLegacyAdminFail_('The name, roster, bracket format and Elo eligibility are locked after the first result.', 'roster_locked');
    }
    if (event.name && event.name !== settings.name) event.aliases = [...new Set([event.name, ...event.aliases])];
    Object.assign(event, settings);
    const ids = new Set(event.roster.map(player => player.id));
    event.withdrawn_ids = event.withdrawn_ids.filter(id => ids.has(id));
    event.late_withdrawn_ids = event.late_withdrawn_ids.filter(id => ids.has(id));
    if (!locked && !event.cancelled_fixture_ids.every(id => project(event).fixtures.some(game => game.id === id))) event.cancelled_fixture_ids = [];
  } else {
    if (!entry) slapsLegacyAdminFail_('Choose a tournament to update.', 'not_found');
    const view = project(event);
    if (action === 'tournament_review') {
      const application = slapsManagedApplications_(event.id).find(item => item.id === data.application_id);
      if (!application || application.status !== 'pending' || !['approved', 'denied'].includes(data.status)) {
        slapsLegacyAdminFail_('Choose a pending application and a decision.', 'invalid_request');
      }
      if (data.status === 'approved') {
        const player = slapsManagedPlayer_(application.name, players);
        if (player.archived) slapsLegacyAdminFail_('Restore this player before approving their place.', 'invalid_request');
        const { name } = player;
        if (!event.roster.some(player => slapsLegacyEloKey(slapsManagedPlayer_(player.name, players).name) === slapsLegacyEloKey(name))) {
          if (locked || event.roster.length >= 40) slapsLegacyAdminFail_('The tournament roster is locked or full.', 'roster_locked');
          event.roster.push({ id: 'player-' + Utilities.getUuid(), name,
            ...(player.player_id ? { player_id: player.player_id } : {}) });
          if (project(event).conflicts.length) slapsLegacyAdminFail_('This approval conflicts with recorded fixtures.', 'fixture_conflict');
          slapsManagedPersist_(workbook, stored, entry, event, action);
        }
      }
      slapsManagedSaveApplication_(event.id, { ...application, status: data.status, review_reason: reason, reviewed_at: new Date().toISOString() });
      return { event_id: event.id };
    } else if (action === 'tournament_fixture') {
      const fixture = view.fixtures.find(item => item.id === data.fixture_id);
      if (!fixture || fixture.result || typeof data.cancelled !== 'boolean') slapsLegacyAdminFail_('Choose an unplayed fixture.', 'fixture_conflict');
      event.cancelled_fixture_ids = event.cancelled_fixture_ids.filter(id => id !== fixture.id);
      if (data.cancelled) event.cancelled_fixture_ids.push(fixture.id);
    } else if (action === 'tournament_withdraw') {
      if (!event.roster.some(player => player.id === data.player_id) || typeof data.withdrawn !== 'boolean') {
        slapsLegacyAdminFail_('Choose an approved entrant.', 'invalid_request');
      }
      event.withdrawn_ids = event.withdrawn_ids.filter(id => id !== data.player_id);
      event.late_withdrawn_ids = event.late_withdrawn_ids.filter(id => id !== data.player_id);
      const playoffsStarted = view.fixtures.some(item => item.phase !== 'group' && item.result);
      if (data.withdrawn) (playoffsStarted ? event.late_withdrawn_ids : event.withdrawn_ids).push(data.player_id);
    } else if (action === 'tournament_tie') {
      const ids = Array.isArray(data.player_ids) ? data.player_ids : [];
      const group = view.groups.find(item => item.name === data.group);
      const tie = group?.seeding_ties.find(item => item.player_ids.length === ids.length && item.player_ids.every(id => ids.includes(id)));
      if (!tie || ids.length < 2 || new Set(ids).size !== ids.length) slapsLegacyAdminFail_('Resolve the exact tied entrant group.', 'fixture_conflict');
      event.tie_resolutions = event.tie_resolutions.filter(item => item.group !== group.name || !item.player_ids.every(id => ids.includes(id)));
      event.tie_resolutions.push({ group: group.name, player_ids: ids });
    } else slapsLegacyAdminFail_('Unknown tournament action.', 'invalid_request');
  }
  if (project(event).conflicts.length) slapsLegacyAdminFail_('This change conflicts with recorded fixtures.', 'fixture_conflict');
  slapsManagedPersist_(workbook, stored, entry, event, action);
  return { event_id: event.id };
}
