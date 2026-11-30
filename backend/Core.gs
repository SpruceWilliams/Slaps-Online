// Shared by the Apps Script web app and the local preview. The staging rating
// implementation follows appscriptbackup.js pending confirmation against production.
const SLAPS_MIN_RATED_MATCHES = 5;
const SLAPS_INACTIVITY_DAYS = 270;
const SLAPS_DAY_MS = 86400000;

function slapsInactiveSince(lastPlayed, day) {
  return !!lastPlayed && Date.parse(day + 'T00:00:00Z') -
    Date.parse(lastPlayed + 'T00:00:00Z') >= SLAPS_INACTIVITY_DAYS * SLAPS_DAY_MS;
}

function slapsLeaderboardStatus(player, rating, last, day) {
  if (player.archived) return 'archived';
  if (rating?.elo == null) return 'unrated';
  if (rating.games_played < SLAPS_MIN_RATED_MATCHES) return 'unranked';
  if (rating.games_played <= 15 && slapsInactiveSince(last, day)) return 'inactive';
  return 'ranked';
}

function slapsRankOrder(a, b) {
  return b.elo - a.elo || a.name.localeCompare(b.name) || a.id.localeCompare(b.id);
}

function createSlapsState() {
  return {
    revision: 0,
    baseline: { verified: true, through: null, ratings: {} },
    players: [], matches: [], ratings: {}, events: [], applications: [], historical_brackets: [],
    requests: {}, audit: [], auth: { sessions: {}, failures: 0, retryAfter: 0 }
  };
}

function slapsReject(message, code = 'invalid_request') {
  const error = new Error(message);
  error.slapsCode = code;
  throw error;
}

function slapsCalendarDate(value) {
  const key = String(value || '');
  const time = Date.parse(key + 'T00:00:00Z');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(key) || !Number.isFinite(time) ||
      new Date(time).toISOString().slice(0, 10) !== key) slapsReject('Enter a valid calendar date.');
  return key;
}

function slapsNormalizedPlayerName(value) {
  return String(value || '').trim().normalize('NFC').toLowerCase().replace(/\s+/g, ' ');
}

function slapsFindPlayer(state, key) {
  const query = slapsNormalizedPlayerName(key);
  if (!query) return undefined;
  const id = String(key);
  return state.players.find(player => player.id === id || player.alias_ids?.includes(id)) || state.players.find(player =>
    [player.name, ...(player.aliases || [])].some(name => slapsNormalizedPlayerName(name) === query));
}

function slapsMatchAccepted(match) {
  return !match.status || match.status === 'accepted';
}

function slapsMatchRated(match) {
  return slapsMatchAccepted(match) && (match.elo_applied === true || match.elo_applied === 'true');
}

function slapsPlayerForSide(state, match, side) {
  return slapsFindPlayer(state, match[`player${side}_id`] || match[`player${side}`]);
}

function slapsMatchesInRatingOrder(state) {
  const through = state.baseline.through;
  const rows = state.matches.filter(match => slapsMatchRated(match) && (!through || slapsCalendarDate(match.date) > through));
  for (const row of rows) slapsCalendarDate(row.date);
  return rows.sort((a, b) => a.date.localeCompare(b.date) || Number(a.match_id) - Number(b.match_id));
}

function slapsReplayRatings(state) {
  const ratings = JSON.parse(JSON.stringify(state.baseline.ratings));
  function k(completed) {
    if (completed < 5) return 64;
    if (completed < 32) return 32;
    if (completed < 64) return 16;
    return 8;
  }
  for (const row of slapsMatchesInRatingOrder(state)) {
    const p1 = slapsPlayerForSide(state, row, 1);
    const p2 = slapsPlayerForSide(state, row, 2);
    const winner = slapsFindPlayer(state, row.winner_id || row.winner);
    if (!p1 || !p2 || p1.id === p2.id || !winner || ![p1.id, p2.id].includes(winner.id)) {
      slapsReject(`Match ${row.match_id} has unresolved player identities.`, 'unverified_history');
    }
    if (!ratings[p1.id]) ratings[p1.id] = { elo: 1000, games_played: 0, form5: '' };
    if (!ratings[p2.id]) ratings[p2.id] = { elo: 1000, games_played: 0, form5: '' };
    const a = ratings[p1.id];
    const b = ratings[p2.id];
    const isA = winner.id === p1.id;
    const expected = 1 / (1 + Math.pow(10, (b.elo - a.elo) / 400));
    const nextA = Math.round(a.elo + k(a.games_played) / (b.games_played < 5 ? 2 : 1) * (Number(isA) - expected));
    const nextB = Math.round(b.elo + k(b.games_played) / (a.games_played < 5 ? 2 : 1) * (Number(!isA) - (1 - expected)));
    Object.assign(row, { p1_elo_before: a.elo, p2_elo_before: b.elo, p1_elo_after: nextA,
      p2_elo_after: nextB, p1_elo_delta: nextA - a.elo, p2_elo_delta: nextB - b.elo });
    Object.assign(a, { elo: nextA, games_played: a.games_played + 1, form5: ((isA ? 'W' : 'L') + (a.form5 || '')).slice(0, 5) });
    Object.assign(b, { elo: nextB, games_played: b.games_played + 1, form5: ((isA ? 'L' : 'W') + (b.form5 || '')).slice(0, 5) });
  }
  state.ratings = ratings;
}

function createSlapsService(store, clock) {
  const MATCH_TYPES = ['friendly', 'headtohead', 'tournament'];
  const TOURNAMENT_STAGES = ['league', 'knockout', 'quarter_final', 'semi_final', 'final', 'third_place'];
  const STATS = ['player1_games', 'player2_games', 'player1_slaps', 'player2_slaps',
    'player1_yellow', 'player2_yellow', 'player1_red', 'player2_red'];
  const SNAPSHOTS = ['p1_elo_before', 'p2_elo_before', 'p1_elo_after',
    'p2_elo_after', 'p1_elo_delta', 'p2_elo_delta'];
  const owns = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
  const normalize = value => String(value || '').trim().normalize('NFC').toLowerCase();
  const copy = value => JSON.parse(JSON.stringify(value));
  const stageCache = new WeakMap();
  const legacyCache = new WeakMap();
  const reject = slapsReject;
  const date = slapsCalendarDate;
  const normalizedName = slapsNormalizedPlayerName;
  const findPlayer = slapsFindPlayer;
  const accepted = slapsMatchAccepted;
  const rated = slapsMatchRated;
  const playerForSide = slapsPlayerForSide;
  const matchesInRatingOrder = slapsMatchesInRatingOrder;
  const replay = slapsReplayRatings;

  function cleanText(value, label, length, required = false) {
    if (typeof value !== 'string' && value !== undefined && value !== null) {
      reject(`${label} must be text.`);
    }
    const result = String(value || '').trim();
    if ((required && !result) || result.length > length || /[\u0000-\u001f\u007f]/.test(result)) {
      reject(`Enter a valid ${label}.`);
    }
    return result;
  }

  function findEvent(state, key) {
    if (!key) return undefined;
    const id = String(key);
    const name = competitionKey(key);
    return state.events.find(event => event.id === id || event.alias_ids?.includes(id)) || state.events.find(event =>
      [event.name, ...(event.aliases || [])].some(candidate => competitionKey(candidate) === name));
  }

  function competitionKey(value) {
    return normalize(value).replace(/[\p{P}\p{S}]/gu, '').replace(/\s+/g, ' ').trim();
  }

  function namedCompetition(value) {
    const key = competitionKey(value);
    return !!key && !['na', 'none', 'not applicable', 'unknown'].includes(key);
  }

  function legacyCompetitions(state) {
    if (legacyCache.has(state)) return legacyCache.get(state);
    const events = new Map();
    const known = new Set(state.events.flatMap(event => [event.name, ...(event.aliases || [])]).map(competitionKey));
    for (const row of state.matches) {
      if (!accepted(row) || row.event_id || !row.competition_name) continue;
      const name = String(row.competition_name).trim();
      const key = competitionKey(name);
      if (!namedCompetition(name) || known.has(key)) continue;
      const day = String(row.date || '').slice(0, 10);
      const prior = events.get(key);
      if (!prior) events.set(key, { id: 'legacy-' + clock.hash(key).slice(0, 24), name, date: day, history_only: true, aliases: [] });
      else if (day && (!prior.date || day < prior.date)) prior.date = day;
    }
    const results = [...events.values()];
    legacyCache.set(state, results);
    return results;
  }

  function findCompetition(state, key) {
    return findEvent(state, key) || (key ? legacyCompetitions(state).find(event =>
      event.id === String(key) || competitionKey(event.name) === competitionKey(key)) : undefined);
  }

  function competitionRows(state, event) {
    const aliases = new Set([event.name, ...(event.aliases || [])].map(competitionKey));
    const ids = new Set([event.id, ...(event.alias_ids || [])]);
    return state.matches.filter(row =>
      row.event_id ? ids.has(row.event_id) : aliases.has(competitionKey(row.competition_name)));
  }

  function competitionRoster(state, event) {
    const participant_ids = new Set(event.participant_ids);
    let roster_pending = 0;
    if (event.scorecard && event.include_approved && !event.roster_locked) {
      for (const application of state.applications) {
        if (application.event_id !== event.id || application.status !== 'approved') continue;
        const player = findPlayer(state, application.player_id || application.name);
        if (player && !player.archived) participant_ids.add(player.id);
        else roster_pending++;
      }
    }
    return { participant_ids: [...participant_ids], roster_pending };
  }

  function bracketSlots(format, participants, groups, qualifiers) {
    const entries = format === 'groups_knockout' ? groups * qualifiers : participants;
    return 2 ** Math.ceil(Math.log2(Math.max(2, entries)));
  }

  function validOpeningPairs(pairs, slots) {
    if (!Array.isArray(pairs)) return false;
    const seeds = pairs.flat();
    return pairs.length === slots / 2 && pairs.every(pair => Array.isArray(pair) && pair.length === 2) &&
      seeds.every(seed => Number.isInteger(seed) && seed >= 1 && seed <= slots) &&
      new Set(seeds).size === slots;
  }

  function structure(event, state) {
    const roster = competitionRoster(state, event);
    const today = clock.today();
    const projected = slapsCompetitionView({ ...event, ...roster }, competitionRows(state, event), state.players, today);
    if (!event.scorecard) return projected;

    const count = roster.participant_ids.length;
    const slots = bracketSlots(event.format, count, event.group_count, event.qualify_per_group);
    let blocked = '';
    if (roster.roster_pending) blocked = 'Some approved entrants still need an active player profile.';
    else if (count < 2 || event.group_count > count ||
        (event.format === 'groups_knockout' && event.qualify_per_group > Math.ceil(count / event.group_count))) {
      blocked = 'Add enough registered players for the selected groups and qualifying places.';
    } else if (event.seed_pairs?.length && !validOpeningPairs(event.seed_pairs, slots)) {
      blocked = 'The configured knockout pairings do not fit the current roster.';
    }
    const base = { ...projected, as_of: today, roster_pending: roster.roster_pending,
      roster_locked: !!event.roster_locked, revision: state.revision };
    if (!blocked) {
      if (today >= event.date && base.status === 'scheduled') base.status = 'in_progress';
      return base;
    }
    return { ...base, status: 'scheduled', issues: [...base.issues, blocked],
      fixtures: base.fixtures.map(fixture => fixture.status === 'ready' ? { ...fixture, status: 'scheduled' } : fixture) };
  }

  function competitionForMatch(state, key, value, played) {
    const existing = findCompetition(state, key || value);
    if (existing) {
      if (!state.events.some(event => event.id === existing.id)) state.events.push(existing);
      return existing;
    }
    if (key) reject('Choose a valid competition.');
    if (!competitionKey(value) || ['na', 'none'].includes(competitionKey(value))) return undefined;
    const event = { id: 'legacy-' + clock.hash(competitionKey(value)).slice(0, 24),
      name: value, date: played, aliases: [], history_only: true };
    state.events.push(event);
    return event;
  }

  function newId(rows, prefix) {
    const used = new Set(rows.flatMap(row => [row.id, ...(row.alias_ids || [])]));
    let index = rows.length + 1;
    while (used.has(`${prefix}-${index}`)) index++;
    return `${prefix}-${index}`;
  }

  function nationality(value) {
    const flag = cleanText(value, 'nationality', 2).toUpperCase();
    if (flag && !/^[A-Z]{2}$/.test(flag)) reject('Select a valid nationality.');
    return flag;
  }

  function addPlayer(state, data) {
    const name = cleanText(data.name, 'player name', 80, true);
    if (findPlayer(state, name)) reject('A player already uses that name. Select the existing player.');
    const player = { id: newId(state.players, 'player'), name, nationality: nationality(data.nationality), archived: false, aliases: [] };
    state.players.push(player);
    return player;
  }

  function lastPlayed(state) {
    const dates = new Map();
    for (const [id, rating] of Object.entries(state.baseline.ratings || {})) {
      if (rating.last_played) dates.set(id, rating.last_played);
    }
    for (const match of state.matches.filter(accepted)) {
      const day = String(match.date || '').slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) continue;
      for (const side of [1, 2]) {
        const player = playerForSide(state, match, side);
        if (player && day > (dates.get(player.id) || '')) dates.set(player.id, day);
      }
    }
    return dates;
  }

  function directory(state, includeArchived = false) {
    const lastDates = lastPlayed(state);
    const today = clock.today();
    const saved = new Map();
    if (state.baseline.through) for (const row of state.matches) {
      if (!rated(row)) continue;
      for (const side of [1, 2]) {
        const id = playerForSide(state, row, side)?.id;
        if (!id || state.ratings[id]) continue;
        const prior = saved.get(id) || { games_played: 0, elo: null, date: '', matchId: 0 };
        prior.games_played++;
        const value = row[`p${side}_elo_after`];
        const played = String(row.date || '').slice(0, 10);
        if (played > prior.date || (played === prior.date && Number(row.match_id) > prior.matchId)) {
          prior.date = played;
          prior.matchId = Number(row.match_id);
          prior.elo = value !== '' && value != null && Number.isFinite(Number(value)) ? Number(value) : null;
        }
        saved.set(id, prior);
      }
    }
    return state.players.filter(player => includeArchived || !player.archived).map(player => {
      const official = state.ratings[player.id];
      const rating = official || saved.get(player.id);
      const last = lastDates.get(player.id) || '';
      const standing = slapsLeaderboardStatus(player, rating, last, today);
      const rank_status = !official && standing === 'ranked' ? 'unavailable' : standing;
      return { id: player.id, name: player.name, nationality: player.nationality || '',
        aliases: player.aliases || [],
        elo: rating?.elo ?? null, games_played: rating?.games_played ?? 0,
        rating_source: official ? 'current' : rating?.elo == null ? '' : 'recorded',
        last_played: last, inactive: standing === 'inactive', archived: !!player.archived,
        ranked: rank_status === 'ranked', rank_status };
    });
  }

  function rankingRows(state, players) {
    return players.sort(slapsRankOrder).map(player => ({ player_id: player.id, player_name: player.name, elo: player.elo,
      games_played: player.games_played, flag: player.nationality,
      form5: state.ratings[player.id].form5 || '', inactive: player.inactive }));
  }

  function rankings(state, includeInactive) {
    return rankingRows(state, directory(state).filter(player => player.ranked ||
      (includeInactive && player.inactive && player.rating_source === 'current')));
  }

  function rookieRankings(state) {
    const today = clock.today();
    return rankingRows(state, directory(state).filter(player => player.rating_source === 'current' &&
      player.games_played >= 1 && player.games_played < SLAPS_MIN_RATED_MATCHES && player.last_played &&
      !slapsInactiveSince(player.last_played, today)));
  }

  function matchStageEditable(row, event) {
    return accepted(row) && !row.fixture_id && namedCompetition(event?.name || row.competition_name);
  }

  function matchStage(state, row, event) {
    if (TOURNAMENT_STAGES.includes(row.stage) && (row.match_type === 'tournament' || matchStageEditable(row, event))) return row.stage;
    if (row.match_type !== 'tournament') return '';
    if (!row.fixture_id) return '';
    if (event?.format) {
      if (!stageCache.has(state)) stageCache.set(state, new Map());
      const events = stageCache.get(state);
      if (!events.has(event.id)) {
        events.set(event.id, new Map(structure(event, state).fixtures.map(item => [item.id, item.stage])));
      }
      const projected = events.get(event.id).get(row.fixture_id);
      if (projected) return projected;
    }
    // Archived fixture rows may retain their phase even when their bracket
    // cannot be reconstructed. Report only the stage supported by that phase.
    return row.phase === 'group' ? 'league' : TOURNAMENT_STAGES.includes(row.phase) ? row.phase : '';
  }

  function matchView(state, row, admin = false, historicalStage = '') {
    const p1 = playerForSide(state, row, 1);
    const p2 = playerForSide(state, row, 2);
    const winner = findPlayer(state, row.winner_id || row.winner);
    const event = findEvent(state, row.event_id || row.competition_name);
    const view = { match_id: row.match_id, date: row.date, match_type: row.match_type,
      player1_id: p1?.id || '', player2_id: p2?.id || '', winner_id: winner?.id || '',
      player1: p1?.name || row.player1, player2: p2?.name || row.player2,
      winner: winner?.name || row.winner, referee: row.referee || '', event_id: event?.id || '',
      fixture_id: row.fixture_id || '', phase: row.phase || '', stage: historicalStage || matchStage(state, row, event),
      competition_name: event?.name || row.competition_name || '', elo_applied: rated(row) };
    for (const field of [...STATS, ...SNAPSHOTS]) view[field] = row[field] ?? '';
    if (admin) Object.assign(view, { status: row.status || 'accepted', stage_editable: !historicalStage && matchStageEditable(row, event),
      stage_from_historical_bracket: !!historicalStage,
      rated_requested: row.rated_requested ?? rated(row), referee_verified: row.referee_verified ?? rated(row),
      friendly_consent: !!row.friendly_consent, forfeit: !!row.forfeit });
    return view;
  }

  function registrationOpen(state, event, status) {
    const today = clock.today();
    return !!event && !event.history_only && event.date >= today && (!event.scorecard || event.date > today) &&
      (!event.format || (status ?? structure(event, state).status) === 'scheduled');
  }

  function eventView(state, event, status) {
    const approved = state.applications.filter(application => application.event_id === event.id &&
      application.status === 'approved' && !findPlayer(state, application.player_id || application.name)?.archived)
      .map(application => ({ name: findPlayer(state, application.player_id || application.name)?.name || application.name }));
    const unique = [...new Map(approved.map(entry => [normalizedName(entry.name), entry])).values()];
    return { id: event.id, name: event.name, date: event.date, approved: unique,
      registration_open: registrationOpen(state, event, status), world_championship: event.world_championship === true,
      has_league_scorecard: event.scorecard === true && ['round_robin', 'groups_knockout'].includes(event.format) };
  }

  function historicalMatchDay(row) {
    return String(row.date || '').slice(0, 10);
  }

  function historicalMatches(state, event) {
    const today = clock.today();
    if (event.format || !namedCompetition(event.name) || event.date > today) return [];
    return competitionRows(state, event).filter(row => accepted(row) && !row.fixture_id &&
      /^\d{4}-\d{2}-\d{2}$/.test(historicalMatchDay(row)) && historicalMatchDay(row) <= today);
  }

  function buildHistoricalBracket(state, event, config) {
    const ids = [...config.semifinal_ids, config.final_id];
    if (config.third_place_id) ids.push(config.third_place_id);
    const labels = ['first semi-final', 'second semi-final', 'final', 'third-place playoff'];
    const stages = ['semi_final', 'semi_final', 'final', 'third_place'];
    const rows = new Map(historicalMatches(state, event).map(row => [Number(row.match_id), row]));
    const results = ids.map((id, index) => {
      const row = rows.get(id);
      if (!row) reject(`Select an accepted result from this competition for the ${labels[index]}.`, 'historical_bracket_conflict');
      const winner = findPlayer(state, row.winner_id || row.winner);
      const sides = [playerForSide(state, row, 1), playerForSide(state, row, 2)];
      const loser = sides.find(player => player?.id !== winner?.id);
      if (sides.some(player => !player) || !winner || !loser || !sides.some(player => player.id === winner.id)) {
        reject(`The recorded players or winner for the ${labels[index]} could not be verified.`, 'historical_bracket_conflict');
      }
      return { winner, loser, day: historicalMatchDay(row), match: { ...matchView(state, row), stage: stages[index] } };
    });
    const [first, second, final, third] = results;
    const semifinalPlayers = new Set([first.winner.id, first.loser.id, second.winner.id, second.loser.id]);
    if (semifinalPlayers.size !== 4) reject('The two semi-finals must involve four different players.', 'historical_bracket_conflict');
    const contains = (result, ids) => [result.winner.id, result.loser.id].every(id => ids.includes(id));
    if (!contains(final, [first.winner.id, second.winner.id])) {
      reject('The final must be between the winners of the two semi-finals.', 'historical_bracket_conflict');
    }
    if (third && !contains(third, [first.loser.id, second.loser.id])) {
      reject('The third-place playoff must be between the players who lost the semi-finals.', 'historical_bracket_conflict');
    }
    if (results.slice(2).some(result => result.day < first.day || result.day < second.day)) {
      reject('Playoff results must be played on or after both semi-finals.', 'historical_bracket_conflict');
    }
    const placed = [final.winner, final.loser];
    if (third) placed.push(third.winner);
    const placements = placed.map((player, index) => ({ place: index + 1, player_id: player.id, name: player.name }));
    return { format: 'groups_knockout', semifinals: [first.match, second.match], final: final.match,
      third_place: third?.match || null, placements, world_championship: config.world_championship, excluded_match_ids: ids };
  }

  function historicalBracket(state, event, config) {
    if (!config) return null;
    try {
      return buildHistoricalBracket(state, event, config);
    } catch (error) {
      // An ordinary correction can invalidate a published bracket. Keep its
      // configuration available to admins and withhold unverified placements.
      if (error.slapsCode === 'historical_bracket_conflict') return null;
      throw error;
    }
  }

  function publishedHistoricalBrackets(state) {
    return (state.historical_brackets || []).flatMap(config => {
      const event = findCompetition(state, config.competition);
      const bracket = event && historicalBracket(state, event, config);
      return bracket ? [{ event, bracket }] : [];
    });
  }

  function historicalStages(state) {
    const stages = new Map();
    for (const { bracket } of publishedHistoricalBrackets(state)) {
      for (const match of [...bracket.semifinals, bracket.final, bracket.third_place].filter(Boolean)) {
        stages.set(Number(match.match_id), match.stage);
      }
    }
    return stages;
  }

  function playerHonours(state, playerId) {
    const honours = [];
    const award = (event, day, place, worldChampionship) => {
      const title = worldChampionship && place === 1 ? 'World Champion' : ['Winner', 'Runner-up', 'Third place'][place - 1];
      honours.push({ event_id: event.id, event_name: event.name, date: day,
        place, world_championship: worldChampionship, title });
    };
    for (const { event, bracket } of publishedHistoricalBrackets(state)) {
      const placement = bracket.placements.find(row => row.player_id === playerId);
      if (placement) award(event, historicalMatchDay(bracket.final), placement.place, bracket.world_championship === true);
    }
    for (const event of state.events) {
      if (!event.format || !competitionRoster(state, event).participant_ids.includes(playerId)) continue;
      const result = structure(event, state);
      if (result.status !== 'completed' || !result.winner) continue;
      const standing = result.final_standings.find(row => row.id === playerId);
      const place = standing?.rank;
      if (![1, 2, 3].includes(place) || result.final_standings.some(row => row.rank === place && row.id !== playerId)) continue;
      const played = result.fixtures.filter(fixture => fixture.status === 'complete' && fixture.result && accepted(fixture.result));
      const recordedPlayers = new Set(played.flatMap(fixture => [fixture.player1_id, fixture.player2_id]));
      if (!recordedPlayers.has(playerId) || !recordedPlayers.has(result.winner.id)) continue;
      if (event.format !== 'round_robin' && (!played.some(fixture => fixture.stage === 'final') ||
          (place === 3 && !played.some(fixture => fixture.stage === 'third_place' && fixture.winner_id === playerId)))) continue;
      const completed = played.map(fixture => historicalMatchDay(fixture.result)).sort().pop();
      if (completed) award(event, completed, place, event.world_championship === true);
    }
    return honours.sort((a, b) => b.date.localeCompare(a.date) || a.event_name.localeCompare(b.event_name));
  }

  function eventSummary(state) {
    const matchesByEvent = new Map();
    for (const row of state.matches.filter(accepted)) {
      const event = findCompetition(state, row.event_id || row.competition_name);
      const name = event?.name || String(row.competition_name || '').trim();
      if (!namedCompetition(name)) continue;
      const key = event?.id || normalize(name);
      const day = String(row.date || '').slice(0, 10);
      const entry = matchesByEvent.get(key) || { id: event?.id || '', name, date: event?.date || day,
        minDate: day, maxDate: day, hasRated: false, matchCount: 0 };
      if (day && (!entry.minDate || day < entry.minDate)) entry.minDate = day;
      if (day && day > entry.maxDate) entry.maxDate = day;
      entry.hasRated = entry.hasRated || rated(row);
      entry.matchCount++;
      matchesByEvent.set(key, entry);
    }
    const statuses = new Map(state.events.filter(event => event.format).map(event => [event.id, structure(event, state).status]));
    const in_progress = state.events.filter(event => statuses.get(event.id) === 'in_progress')
      .map(event => eventView(state, event, statuses.get(event.id)));
    const upcoming = state.events.filter(event => !event.history_only && (event.scorecard || event.date >= clock.today()) &&
      (!statuses.has(event.id) || statuses.get(event.id) === 'scheduled'))
      .sort((a, b) => a.date.localeCompare(b.date)).map(event => eventView(state, event, statuses.get(event.id)));
    const currentIds = new Set([...upcoming, ...in_progress].map(event => event.id));
    for (const event of state.events.filter(event => event.format && !currentIds.has(event.id))) {
      if (!matchesByEvent.has(event.id)) matchesByEvent.set(event.id, {
        id: event.id, name: event.name, minDate: event.date, maxDate: event.date,
        hasRated: event.elo_eligible, matchCount: 0
      });
    }
    return { upcoming, in_progress, past: [...matchesByEvent.values()].filter(event => !currentIds.has(event.id))
      .sort((a, b) => b.maxDate.localeCompare(a.maxDate)) };
  }

  function bounded(rows, value, defaultValue) {
    if (value === undefined || value === '') return defaultValue === undefined ? rows : rows.slice(0, defaultValue);
    const limit = Number(value);
    return Number.isInteger(limit) && limit >= 1 ? rows.slice(0, Math.min(500, limit)) : rows;
  }

  function competitionOption(state, event) {
    return { id: event.id, name: event.name, date: event.date, location: event.location || '',
      aliases: event.aliases || [], alias_ids: event.alias_ids || [], managed: !!event.format,
      accepts_results: !event.format || structure(event, state).status !== 'completed',
      historical_bracket_eligible: historicalMatches(state, event).length > 0 };
  }

  function csv(rows, headers) {
    function cell(value) {
      let content = String(value ?? '');
      if (typeof value !== 'number' && /^[\s\uFEFF]*[=+@-]/.test(content)) content = "'" + content;
      return '"' + content.replace(/"/g, '""') + '"';
    }
    return [headers, ...rows.map(row => headers.map(header => row[header]))]
      .map(row => row.map(cell).join(',')).join('\r\n');
  }

  function get(action, query = {}) {
    const state = store.read();
    if (action === 'ratings') return bounded(rankings(state, query.includeInactive === '1' || query.includeInactive === true), query.limit);
    if (action === 'rookie_rankings') return bounded(rookieRankings(state), query.limit);
    if (action === 'players') return directory(state).map(player => player.name);
    if (action === 'player_directory' || action === 'player_profile') {
      const selected = query.player || query.id || query.name;
      const player = selected ? findPlayer(state, selected) : undefined;
      const entries = directory(state, action === 'player_profile');
      if (action === 'player_profile') {
        const entry = entries.find(item => item.id === player?.id);
        return entry ? { ...entry, honours: playerHonours(state, entry.id) } : null;
      }
      return selected ? entries.filter(entry => entry.id === player?.id) : entries;
    }
    if (action === 'player_history') {
      const player = findPlayer(state, query.player || query.id);
      return player ? slapsPlayerHistory(state, player.id, replay, clock.today(),
        row => findCompetition(state, row.event_id || row.competition_name)) : { points: [] };
    }
    if (action === 'events') return eventSummary(state);
    if (action === 'competition_options') {
      return [...state.events, ...legacyCompetitions(state)].map(event => competitionOption(state, event))
        .sort((a, b) => a.name.localeCompare(b.name));
    }
    if (action === 'competition') {
      const event = findCompetition(state, query.id || query.name || query.competition);
      if (!event) return null;
      const result = event.format ? structure(event, state) : null;
      const base = { ...eventView(state, event, result?.status), managed: !!event.format, location: event.location || '' };
      if (!result) {
        const config = state.historical_brackets?.find(item => item.competition === event.id);
        const bracket = historicalBracket(state, event, config);
        return { ...base, ...(bracket ? { format: bracket.format, world_championship: bracket.world_championship === true } : {}),
          historical_bracket: bracket };
      }
      for (const fixture of result.fixtures) {
        fixture.result = fixture.result && accepted(fixture.result) && fixture.status === 'complete' ?
          matchView(state, fixture.result) : null;
      }
      return { ...base, ...result };
    }
    if (action === 'download_ratings') {
      return { csv: csv(rankings(state, true), ['player_name', 'elo', 'games_played', 'flag', 'form5']), filename: 'slaps-ratings.csv' };
    }
    if (['matches', 'recent_matches', 'download_matches'].includes(action)) {
      let rows = state.matches.filter(accepted);
      if (query.player) {
        const player = findPlayer(state, query.player);
        rows = player ? rows.filter(row => [1, 2].some(side => playerForSide(state, row, side)?.id === player.id)) : [];
      }
      if (query.competition) {
        const event = findCompetition(state, query.competition);
        const ids = event && new Set(competitionRows(state, event).map(row => row.match_id));
        rows = rows.filter(row => ids ? ids.has(row.match_id) :
          competitionKey(row.competition_name) === competitionKey(query.competition));
      }
      rows.sort((a, b) => action === 'recent_matches' ? b.match_id - a.match_id : a.match_id - b.match_id);
      const stages = historicalStages(state);
      const view = row => matchView(state, row, false, stages.get(Number(row.match_id)));
      if (action === 'download_matches') {
        return { csv: csv(rows.map(view), ['match_id', 'date', 'player1', 'player2', 'winner',
          ...STATS, 'referee', 'match_type', 'competition_name', 'elo_applied', ...SNAPSHOTS, 'stage']), filename: 'slaps-matches.csv' };
      }
      return bounded(rows, query.limit, action === 'recent_matches' ? 10 : undefined).map(view);
    }
    return { success: false, error: 'Unknown read action.', code: 'unknown_action' };
  }

  function verifyRatingHistory(state, before, after) {
    if (!state.baseline?.verified) reject('The historical rating baseline needs verification before this change.', 'unverified_history');
    const through = state.baseline.through;
    if (through && [before, after].some(row => row && rated(row) && row.date <= through)) {
      reject(`Elo changes require a played date after the verified rating checkpoint on ${through}.`, 'unverified_history');
    }
    const saved = new Map(matchesInRatingOrder(state).map(row => [row.match_id, SNAPSHOTS.map(key => row[key])]));
    const current = copy(state);
    replay(current);
    const matchesAgree = matchesInRatingOrder(current).every(row => SNAPSHOTS.every((key, index) =>
      saved.get(row.match_id)[index] === row[key]));
    const ids = new Set([...Object.keys(state.ratings), ...Object.keys(current.ratings)]);
    if (!matchesAgree || [...ids].some(id => state.ratings[id]?.elo !== current.ratings[id]?.elo ||
      state.ratings[id]?.games_played !== current.ratings[id]?.games_played)) {
      reject('Saved ratings do not match the verified replay. Review the ledger before applying this correction.', 'unverified_history');
    }
  }

  function candidateMatch(state, data, before = null) {
    const previous = before ? matchView(state, before, true) : {};
    const field = key => owns(data, key) ? data[key] : previous[key];
    const changingDate = !before || owns(data, 'date');
    const played = changingDate ? date(field('date')) : before.date;
    const latestLocalDate = new Date(clock.now() + 14 * 60 * 60000).toISOString().slice(0, 10);
    if (changingDate && played > clock.today() && played > latestLocalDate) reject('The match date cannot be in the future.');
    const type = field('match_type');
    if (!MATCH_TYPES.includes(type)) reject('Choose a valid match type.');
    const requestedStage = type === 'tournament' ? cleanText(field('stage'), 'tournament stage', 20) : '';
    if (requestedStage && !TOURNAMENT_STAGES.includes(requestedStage)) reject('Choose a tournament stage.');

    const players = [1, 2].map(side => {
      const id = field(`player${side}_id`);
      const draft = before ? null : data[`new_player${side}`];
      if (id && draft) reject('Select a player or add a new player for each side.');
      const player = draft ? addPlayer(state, draft) : findPlayer(state, id);
      if (!player || (player.archived && player.id !== previous[`player${side}_id`])) reject('Select two valid players.');
      return player;
    });
    if (players[0].id === players[1].id) reject('Choose two different players.');
    const winningSide = owns(data, 'winner_side') ? Number(data.winner_side) :
      players.findIndex(player => player.id === previous.winner_id) + 1;
    if (![1, 2].includes(winningSide)) reject('Select the match winner.');

    const referee = cleanText(field('referee'), 'referee name', 80);
    const eventKey = field('event_id');
    const eventName = cleanText(field('competition_name'), 'competition name', 120);
    const event = competitionForMatch(state, eventKey, eventName, played);
    const competition = event?.name || eventName;
    if (type !== 'friendly' && !namedCompetition(competition) && (!before || previous.match_type !== type ||
        namedCompetition(previous.competition_name))) {
      reject('Enter a competition name for this result.');
    }

    const fixtureId = cleanText(field('fixture_id'), 'fixture ID', 80);
    const existingManual = !!before && !before.fixture_id && previous.event_id === event?.id;
    const managedFixture = event?.format && !existingManual;
    let phase = '';
    let stage = before && type === previous.match_type ? previous.stage : '';
    if (before && before.fixture_id && (before.fixture_id !== fixtureId || previous.event_id !== event?.id)) {
      reject('A saved result must stay linked to its original fixture.', 'fixture_conflict');
    }
    if (managedFixture && type !== 'tournament') reject('Choose Tournament for this competition.');
    if (managedFixture && !fixtureId) reject('Open this competition and select a fixture.', 'fixture_required');
    if (fixtureId) {
      if (!event?.format) reject('Choose a scheduled competition fixture.', 'fixture_required');
      if (event.scorecard) {
        const today = clock.today();
        if (today < event.date) reject(`The scorecard opens on ${event.date}.`, 'fixture_not_open');
        if (played < event.date || played > today) {
          reject('Enter a played date from the competition start date through today.', 'fixture_not_open');
        }
      }
      const fixture = structure(event, state).fixtures.find(item => item.id === fixtureId);
      if (!fixture || fixture.player1_id !== players[0].id || fixture.player2_id !== players[1].id) {
        reject('The selected players do not match the current fixture.', 'fixture_conflict');
      }
      if (fixture.status !== 'ready' && (!before || fixture.result?.match_id !== before.match_id)) {
        reject('This fixture is unavailable or already has a submitted result.', 'fixture_unavailable');
      }
      phase = fixture.phase;
      stage = fixture.stage;
    } else if (type === 'tournament') {
      const legacyWithoutStage = before && previous.match_type === 'tournament' && !previous.stage;
      if (!requestedStage && !legacyWithoutStage) reject('Choose a tournament stage.');
      stage = requestedStage;
    }

    const forfeit = !!before && field('forfeit') === true;
    const consent = !!before && field('friendly_consent') === true;
    const verified = before ? field('referee_verified') === true :
      (!!fixtureId && event.scorecard === true && event.elo_eligible === true) ||
      (!managedFixture && type !== 'friendly' && clock.ratePublicResults === true);
    const ratingRequested = !forfeit && (!managedFixture || event.elo_eligible === true) &&
      (before && owns(data, 'rated') ? data.rated === true :
        before && type === previous.match_type ? previous.rated_requested : type !== 'friendly');
    if (ratingRequested && type === 'friendly' && (!consent || !verified)) {
      reject('A rated friendly needs recorded player agreement and referee verification.');
    }
    const oldReferee = before && referee === previous.referee && previous.rated_requested;
    if (ratingRequested && (!referee || /^(?:n\/?a|none|-+)$/i.test(referee)) && !oldReferee) {
      reject('Enter the referee’s name for a rated result.');
    }
    if (verified && previous.status === 'pending' && (!referee || /^(?:n\/?a|none|-+)$/i.test(referee))) {
      reject('A referee name is required to verify this result.');
    }

    const winner = players[winningSide - 1];
    const keepCompetition = before && !owns(data, 'event_id') && !owns(data, 'competition_name');
    const row = { date: played, match_type: type, referee,
      competition_name: keepCompetition ? before.competition_name : competition,
      event_id: keepCompetition ? before.event_id : event?.id || '',
      fixture_id: fixtureId, phase, stage,
      player1_id: players[0].id, player2_id: players[1].id, winner_id: winner.id,
      player1: players[0].name, player2: players[1].name, winner: winner.name, forfeit,
      rated_requested: ratingRequested, referee_verified: verified, friendly_consent: consent,
      status: ratingRequested && !verified ? 'pending' : 'accepted', elo_applied: ratingRequested && verified };
    for (const [index, key] of STATS.entries()) {
      const value = field(key);
      if (before && (value === previous[key] || (value === '' && previous[key] === ''))) {
        row[key] = previous[key];
        continue;
      }
      if ((value === '' || value === undefined || value === null) && index < 4) reject('Enter both round and slap scores.');
      if (value !== '' && value !== undefined && value !== null && typeof value !== 'number' &&
          !(typeof value === 'string' && /^\d+$/.test(value))) reject('Enter a whole number for each score.');
      const number = Number(value ?? 0);
      if (!Number.isSafeInteger(number) || number < 0 || number > 10000) reject('Scores must be whole numbers from 0 to 10000.');
      row[key] = number;
    }
    if (forfeit && (row[`player${winningSide}_games`] !== 2 || row[`player${3 - winningSide}_games`] !== 0 ||
        row.player1_slaps !== 0 || row.player2_slaps !== 0)) {
      reject('Record a forfeit as 2–0 in rounds and 0–0 in slaps.');
    }
    return row;
  }

  function persist(state, dataChanged = true) {
    legacyCache.delete(state);
    stageCache.delete(state);
    if (dataChanged) state.revision++;
    store.write(state, dataChanged);
  }

  function canonical(value) {
    if (!value || typeof value !== 'object') return value;
    if (Array.isArray(value)) return value.map(canonical);
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  }

  function submitMatch(state, data) {
    const identifier = String(data.submission_id || '');
    if (!/^[a-zA-Z0-9_-]{12,100}$/.test(identifier)) reject('A submission ID is required.');
    const scores = { ...data };
    delete scores.session;
    const signature = clock.hash(JSON.stringify(canonical(scores)));
    const key = 'request:' + identifier;
    if (owns(state.requests, key)) {
      const original = state.requests[key];
      if (original.signature !== signature) reject('This submission ID already belongs to a different draft.', 'submission_conflict');
      const match = state.matches.find(row => row.match_id === original.matchId);
      if (match?.status === 'void') reject('This result was removed. Start a new submission to record it again.', 'submission_conflict');
      return { success: true, match_id: original.matchId, matchId: original.matchId,
        status: match?.status || 'accepted', elo_applied: !!match && rated(match), replayed: true };
    }
    const row = candidateMatch(state, scores);
    const event = row.fixture_id && findEvent(state, row.event_id);
    row.match_id = state.matches.reduce((last, match) => Math.max(last, Number(match.match_id) || 0), 0) + 1;
    if (rated(row)) verifyRatingHistory(state, row);
    if (event?.scorecard && !event.roster_locked) {
      event.participant_ids = competitionRoster(state, event).participant_ids;
      event.roster_locked = true;
    }
    state.matches.push(row);
    if (rated(row)) {
      replay(state);
      audit(state, null, event ? 'official_fixture_result' : 'public_rated_result',
        event ? 'Recorded on the public competition scorecard' : 'Recorded on the public match form', null, copy(row));
    }
    state.requests[key] = { signature, matchId: row.match_id };
    persist(state);
    return { success: true, match_id: row.match_id, matchId: row.match_id, status: row.status,
      elo_applied: rated(row), replayed: false };
  }

  function login(state, data) {
    if (clock.adminConfigured === false) {
      reject('Admin sign-in needs a password configured on the preview server.', 'admin_unconfigured');
    }
    const now = clock.now();
    if (now < state.auth.retryAfter) reject('Too many attempts. Try again shortly.', 'rate_limited');
    if (state.auth.retryAfter) { state.auth.failures = 0; state.auth.retryAfter = 0; }
    if (typeof data.password !== 'string' || data.password.length > 256 || !clock.verifyPassword(data.password)) {
      state.auth.failures++;
      if (state.auth.failures >= 5) state.auth.retryAfter = now + 5 * 60000;
      persist(state, false);
      reject('Admin sign-in failed.', 'unauthorised');
    }
    for (const [key, entry] of Object.entries(state.auth.sessions)) {
      if (entry.expires <= now) delete state.auth.sessions[key];
    }
    const session = clock.token();
    const expires = now + 8 * 60 * 60000;
    state.auth.sessions[clock.hash(session)] = { id: clock.token(), expires };
    state.auth.failures = 0;
    state.auth.retryAfter = 0;
    persist(state, false);
    return { success: true, session, expires_at: expires };
  }

  function authenticate(state, token) {
    if (typeof token !== 'string' || token.length < 32 || token.length > 200) reject('Sign in again as an admin.', 'unauthorised');
    const key = clock.hash(token);
    const session = state.auth.sessions[key];
    if (!session || session.expires <= clock.now()) reject('Sign in again as an admin.', 'unauthorised');
    return { key, id: session.id };
  }

  function audit(state, identity, action, reason, before, after) {
    state.audit.push({ timestamp: new Date(clock.now()).toISOString(), date: clock.today(),
      session: identity?.id ?? null, action, reason, before, after });
  }

  function setMatchStage(state, identity, data) {
    const row = state.matches.find(match => Number(match.match_id) === Number(data.match_id));
    if (!row) reject('Match not found.', 'not_found');
    const event = findEvent(state, row.event_id || row.competition_name);
    if (!matchStageEditable(row, event)) reject('This result does not support manual stage tags.');
    if (historicalStages(state).has(Number(row.match_id))) {
      reject('Change this stage in the historical bracket editor.', 'historical_bracket_conflict');
    }
    if (typeof data.stage !== 'string') reject('Choose or clear the tournament stage.');
    const stage = cleanText(data.stage, 'tournament stage', 20);
    if (stage && !TOURNAMENT_STAGES.includes(stage)) reject('Choose a tournament stage.');
    const previousStage = row.stage ?? '';
    const receipt = { success: true, match_id: row.match_id, stage };
    if (stage === previousStage) return { ...receipt, unchanged: true };
    if (stage) row.stage = stage;
    else delete row.stage;
    audit(state, identity, 'admin_set_match_stage', 'Updated the stage of an existing competition result',
      { match_id: row.match_id, stage: previousStage }, { match_id: row.match_id, stage });
    persist(state);
    return receipt;
  }

  function saveHistoricalBracket(state, identity, data) {
    const reference = cleanText(data.competition, 'competition', 120, true);
    const event = findCompetition(state, reference);
    const brackets = state.historical_brackets || [];
    const index = brackets.findIndex(config => config.competition === (event?.id || reference));
    const previous = brackets[index] || null;
    const action = 'admin_save_historical_bracket';
    if (data.clear === true) {
      if (!previous) return { success: true, historical_bracket: null, unchanged: true };
      brackets.splice(index, 1);
      audit(state, identity, action, 'Unpublished the historical competition bracket', previous, null);
      persist(state);
      return { success: true, historical_bracket: null };
    }
    if (!event || !historicalMatches(state, event).length) reject('Choose a past competition with recorded results.');
    if (owns(data, 'world_championship') && typeof data.world_championship !== 'boolean') {
      reject('Choose whether this was a world championship.');
    }
    if (!Array.isArray(data.semifinal_ids) || data.semifinal_ids.length !== 2) {
      reject('Choose two semi-finals and a final.');
    }
    const selected = [...data.semifinal_ids, data.final_id];
    if (data.third_place_id != null && data.third_place_id !== '') selected.push(data.third_place_id);
    const ids = selected.map(value => typeof value === 'number' ||
      (typeof value === 'string' && /^\d+$/.test(value)) ? Number(value) : NaN);
    if (ids.some(id => !Number.isSafeInteger(id) || id < 1) || new Set(ids).size !== ids.length) {
      reject('Choose a different recorded result for each selected knockout round.');
    }
    const [first, second, final, third] = ids;
    const config = { competition: event.id, semifinal_ids: [first, second], final_id: final,
      third_place_id: third ?? null, world_championship: data.world_championship === true };
    const bracket = buildHistoricalBracket(state, event, config);
    const receipt = { success: true, historical_bracket: bracket };
    if (JSON.stringify(previous) === JSON.stringify(config)) return { ...receipt, unchanged: true };
    if (previous) brackets[index] = config;
    else brackets.push(config);
    state.historical_brackets = brackets;
    audit(state, identity, action, 'Published the historical competition bracket', previous, config);
    persist(state);
    return receipt;
  }

  function checkCompetitionName(state, name, event) {
    if (!namedCompetition(name)) reject('Enter a valid competition name.');
    const other = findCompetition(state, name);
    if (other && other.id !== event?.id) reject('That competition name is already in use. Use Merge to combine the competitions.',
      'competition_name_in_use');
  }

  function competitionAliases(event, name, additions = []) {
    return [...new Set([...(event.aliases || []), event.name, ...additions])].filter(alias => alias !== name);
  }

  function renameCompetition(state, identity, data) {
    const reference = cleanText(data.competition, 'competition', 120, true);
    const event = findCompetition(state, reference);
    if (!event) reject('Competition not found.', 'not_found');
    const name = cleanText(data.name, 'competition name', 120, true);
    checkCompetitionName(state, name, event);
    if (event.name === name) return { success: true, unchanged: true, competition_id: event.id,
      competition: competitionOption(state, event) };
    const previous = copy(event);
    const updated = { ...event, name, aliases: competitionAliases(event, name) };
    const index = state.events.findIndex(item => item.id === event.id);
    if (index < 0) state.events.push(updated);
    else state.events[index] = updated;
    audit(state, identity, 'admin_rename_competition', 'Renamed the competition', previous, updated);
    persist(state);
    return { success: true, competition_id: event.id, competition: competitionOption(state, updated) };
  }

  function mergeCompetitions(state, identity, data, commit) {
    const source = findCompetition(state, cleanText(data.source, 'source competition', 120, true));
    const target = findCompetition(state, cleanText(data.target, 'destination competition', 120, true));
    if (!source || !target) reject('Choose two existing competitions.', 'not_found');
    const revision = clock.hash(JSON.stringify([state.revision, source.id, target.id]));
    if (commit && revision !== data.revision) reject('The competitions changed. Preview the merge again before confirming.', 'stale_preview');
    if (source.id === target.id) reject('Choose two different competitions.');
    if (source.format && target.format) reject('Both competitions have a fixture schedule. Their independent schedules cannot be combined.',
      'competition_merge_conflict');
    const brackets = state.historical_brackets || [];
    const sourceBracket = brackets.find(config => config.competition === source.id);
    const targetBracket = brackets.find(config => config.competition === target.id);
    if ((sourceBracket && targetBracket) || ((sourceBracket || targetBracket) && (source.format || target.format))) {
      reject('These competitions have incompatible bracket or fixture settings.',
        'competition_merge_conflict');
    }

    const keepSource = !!source.format || (!target.format && target.history_only && !source.history_only);
    const settings = keepSource ? source : target;
    if ((sourceBracket || targetBracket) && settings.date > clock.today()) {
      reject('A published historical bracket cannot be combined with an upcoming competition.', 'competition_merge_conflict');
    }
    const matchesMoved = competitionRows(state, source).length;
    const combinedCount = matchesMoved + competitionRows(state, target).length;
    const sourceIds = new Set([source.id, ...(source.alias_ids || [])]);
    const applications = state.applications.filter(application => sourceIds.has(application.event_id));
    const preview = { success: true, revision, source: { id: source.id, name: source.name, managed: !!source.format },
      target: { id: target.id, name: target.name, managed: !!target.format },
      matches_moved: matchesMoved, combined_match_count: combinedCount, applications_moved: applications.length,
      resulting_date: settings.date, retained_schedule: settings.format ? (keepSource ? 'source' : 'target') : null,
      retained_historical_bracket: sourceBracket ? 'source' : targetBracket ? 'target' : null };
    const merged = { ...settings, id: target.id, name: target.name,
      aliases: competitionAliases(target, target.name, [source.name, ...(source.aliases || [])]),
      alias_ids: [...new Set([...(target.alias_ids || []), ...sourceIds])].filter(id => id !== target.id) };

    state.events = state.events.filter(event => event.id !== source.id && event.id !== target.id);
    state.events.push(merged);
    for (const application of applications) application.event_id = merged.id;
    if (sourceBracket) sourceBracket.competition = merged.id;
    guardSchedule(state, merged);
    if (!commit) return preview;
    audit(state, identity, 'admin_merge_competitions', 'Combined competitions',
      { source, target }, { competition: merged, applications: applications.map(item => item.id),
        historical_bracket: sourceBracket || targetBracket || null });
    persist(state);
    return { ...preview, competition_id: merged.id, competition: competitionOption(state, merged) };
  }

  function playerMergeConflicts(state, rows, source, target) {
    const conflicts = [];
    const groups = new Map();
    const canonicalId = id => id === source.id ? target.id : id;
    for (const entry of rows) {
      if (entry.row.status === 'void' || !entry.sides.some(id => id === source.id || id === target.id)) continue;
      const ids = entry.sides.map(canonicalId);
      if (entry.sides.includes(source.id) && ids[0] && ids[0] === ids[1]) {
        conflicts.push({ id: `self:${entry.row.match_id}`, type: 'self_match',
          message: 'These profiles played each other. Merging them would turn this result into a self-match.',
          matches: [matchView(state, entry.row, true)], options: [{ value: 'void', label: 'Void this result' }] });
        continue;
      }
      if (!ids[0] || !ids[1] || !entry.winner) continue;
      const reverse = ids[0] > ids[1];
      const side = reverse ? 2 : 1;
      const scores = ['games', 'slaps'].flatMap(field => [side, 3 - side].map(index => {
        const value = entry.row[`player${index}_${field}`];
        return value == null || value === '' ? null : Number(value);
      }));
      const event = findCompetition(state, entry.row.event_id || entry.row.competition_name);
      entry.competition = event?.id || competitionKey(entry.row.competition_name);
      const key = JSON.stringify([historicalMatchDay(entry.row), ...ids.slice().sort(), canonicalId(entry.winner), ...scores]);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(entry);
    }
    for (const entries of groups.values()) {
      const sources = entries.filter(entry => entry.sides.includes(source.id));
      const targets = entries.filter(entry => entry.sides.includes(target.id));
      const comparable = (a, b) => !a.row.fixture_id || !b.row.fixture_id ||
        (a.competition === b.competition && a.row.fixture_id === b.row.fixture_id);
      const implicated = [...sources.filter(a => targets.some(b => comparable(a, b))),
        ...targets.filter(b => sources.some(a => comparable(a, b)))];
      if (implicated.length < 2) continue;
      implicated.sort((a, b) => Number(a.row.match_id) - Number(b.row.match_id));
      const matches = implicated.map(entry => matchView(state, entry.row, true));
      const options = matches.map(row => ({ value: `keep:${row.match_id}`, label: `Keep only match ${row.match_id}` }));
      if (matches.length > 2) options.push(...matches.map(row => ({ value: `void:${row.match_id}`,
        label: `Void only match ${row.match_id} and keep the others` })));
      options.push({ value: 'keep_all', label: 'Keep all as separate matches' });
      conflicts.push({ id: `duplicate:${matches.map(row => row.match_id).join(':')}`, type: 'duplicate',
        message: 'These results have the same date, players, winner and scores after merging.', matches, options });
    }
    return conflicts;
  }

  function checkPlayerMergeBaseline(state, source, target, affectedRows) {
    const through = state.baseline?.through;
    if (!through && Object.keys(state.baseline?.ratings || {}).length) {
      reject('The starting ratings have no verified date.', 'unverified_history');
    }
    if (through && state.baseline.ratings[source.id]) {
      reject(`The checkpoint on ${through} already includes ${source.name}. An earlier verified rating history is needed to combine the two profiles.`,
        'unverified_history');
    }
    if (through && affectedRows.some(row => rated(row) && historicalMatchDay(row) <= through)) {
      reject(`An affected rated result is on or before the ${through} checkpoint. An earlier verified rating history is needed.`,
        'unverified_history');
    }
    if (through && !state.baseline.ratings[target.id] && state.matches.some(row => rated(row) &&
        historicalMatchDay(row) <= through && [1, 2].some(side => playerForSide(state, row, side)?.id === target.id))) {
      reject(`${target.name} played rated matches before ${through} but has no rating in that checkpoint.`, 'unverified_history');
    }
    verifyRatingHistory(state);
  }

  function applyPlayerMerge(state, source, target, moving, applications, voids, replacements) {
    const canonicalId = id => id === source.id ? target.id : id;
    const rosterKeys = ['participant_ids', 'withdrawn_ids', 'late_withdrawn_ids'];
    const affectedEvents = state.events.filter(event => event.format &&
      (competitionRoster(state, event).participant_ids.includes(source.id) ||
        rosterKeys.some(key => event[key]?.includes(source.id)) || event.group_members?.some(group => group.includes(source.id)) ||
        competitionRows(state, event).some(row => row.fixture_id && voids.has(Number(row.match_id)))));
    const published = publishedHistoricalBrackets(state);
    const cancelled = new Map();
    for (const event of affectedEvents) {
      if (event.cancelled_fixture_ids?.length) {
        cancelled.set(event.id, structure(event, state).fixtures.filter(row => event.cancelled_fixture_ids.includes(row.id)));
      }
      const roster = competitionRoster(state, event).participant_ids;
      const knownTarget = roster.includes(target.id);
      for (const key of rosterKeys) {
        if (!event[key]) continue;
        const keepTarget = key === 'participant_ids' ? event[key].includes(target.id) : knownTarget;
        event[key] = [...new Set(event[key].filter(id => !keepTarget || id !== source.id).map(canonicalId))];
      }
      if (event.group_members) {
        const targetSeated = event.group_members.some(group => group.includes(target.id));
        event.group_members = event.group_members.map(group => targetSeated ?
          group.filter(id => id !== source.id) : group.map(canonicalId));
      }
      if (event.tie_resolutions) {
        event.tie_resolutions = event.tie_resolutions.map(item => ({ ...item, player_ids: item.player_ids.map(canonicalId) }))
          .filter(item => new Set(item.player_ids).size === item.player_ids.length);
      }
    }

    for (const application of applications) application.player_id = target.id;
    const checkpoint = state.baseline.ratings[target.id];
    const through = state.baseline.through;
    for (const entry of moving) {
      const { row } = entry;
      if (voids.has(Number(row.match_id))) continue;
      entry.sides.forEach((id, index) => { if (id === source.id) row[`player${index + 1}_id`] = target.id; });
      if (entry.winner === source.id) row.winner_id = target.id;
      const day = historicalMatchDay(row);
      if (checkpoint && through && accepted(row) && /^\d{4}-\d{2}-\d{2}$/.test(day) && day <= through &&
          day > (checkpoint.last_played || '')) checkpoint.last_played = day;
    }
    for (const row of state.matches) if (voids.has(Number(row.match_id))) row.status = 'void';
    target.aliases = [...new Set([...(target.aliases || []), source.name, ...(source.aliases || [])])]
      .filter(name => name !== target.name);
    target.alias_ids = [...new Set([...(target.alias_ids || []), source.id, ...(source.alias_ids || [])])]
      .filter(id => id !== target.id);
    if (!target.nationality && source.nationality) target.nationality = source.nationality;
    state.players = state.players.filter(player => player.id !== source.id);

    for (const event of affectedEvents) {
      const projection = structure(event, state);
      const fixtures = new Map(projection.fixtures.map(row => [row.id, row]));
      const movedCancellation = (cancelled.get(event.id) || []).some(row => {
        const next = fixtures.get(row.id);
        return !next || next.player1_id !== canonicalId(row.player1_id) || next.player2_id !== canonicalId(row.player2_id);
      });
      if (projection.conflicts.length || movedCancellation || (event.roster_locked && projection.participants.length < 2)) {
        reject(`Reconcile the recorded fixtures for ${event.name} before merging these profiles.`, 'fixture_conflict');
      }
    }
    for (const { event } of published) {
      const config = state.historical_brackets.find(item => item.competition === event.id);
      const replacement = id => replacements.get(id) || id;
      config.semifinal_ids = config.semifinal_ids.map(replacement);
      config.final_id = replacement(config.final_id);
      config.third_place_id = replacement(config.third_place_id);
      if (!historicalBracket(state, event, config)) {
        reject(`The merge would invalidate the published bracket for ${event.name}. Reconcile that bracket first.`,
          'historical_bracket_conflict');
      }
    }
  }

  function mergePlayers(state, identity, data, commit) {
    const source = findPlayer(state, cleanText(data.source, 'source player', 80, true));
    const target = findPlayer(state, cleanText(data.target, 'player to keep', 80, true));
    if (!source || !target) reject('Choose two existing player profiles.', 'not_found');
    const decisions = data.resolutions === undefined ? {} : data.resolutions;
    if (!decisions || typeof decisions !== 'object' || Array.isArray(decisions)) reject('Choose a resolution for each conflict.');
    const revision = clock.hash(JSON.stringify([state.revision, source.id, target.id, canonical(decisions)]));
    if (commit && revision !== data.revision) reject('The ledger or your conflict choices changed. Preview the merge again.', 'stale_preview');
    if (source.id === target.id) reject('Choose two different player profiles.');

    const rows = state.matches.map(row => ({ row, sides: [1, 2].map(side => playerForSide(state, row, side)?.id),
      winner: findPlayer(state, row.winner_id || row.winner)?.id }));
    const moving = rows.filter(entry => entry.row.status !== 'void' &&
      (entry.sides.includes(source.id) || entry.winner === source.id));
    const movedIds = new Set(moving.map(entry => Number(entry.row.match_id)));
    const conflicts = playerMergeConflicts(state, rows, source, target);
    const selected = new Map();
    for (const [id, choice] of Object.entries(decisions)) {
      const conflict = conflicts.find(item => item.id === id);
      if (!conflict?.options.some(option => option.value === choice)) reject('A conflict choice no longer applies. Reopen the merge preview.');
      selected.set(id, choice);
    }
    const voids = new Set();
    const replacements = new Map();
    const direct = new Set(movedIds);
    for (const conflict of conflicts) {
      const ids = conflict.matches.map(row => Number(row.match_id));
      ids.forEach(id => direct.add(id));
      const choice = selected.get(conflict.id);
      if (choice === 'void') voids.add(ids[0]);
      else if (choice?.startsWith('void:')) voids.add(Number(choice.slice(5)));
      else if (choice?.startsWith('keep:')) {
        const keep = Number(choice.slice(5));
        for (const id of ids.filter(id => id !== keep)) {
          voids.add(id);
          replacements.set(id, keep);
        }
      }
    }

    const applications = state.applications.filter(item => findPlayer(state, item.player_id || item.name)?.id === source.id);
    const reports = new Map(rows.map(({ row }) => [Number(row.match_id), matchView(state, row, true)]));
    const changed = new Set();
    const ratingBefore = copy(state.ratings);
    const targetBefore = copy(target);
    const playerInfo = (player, ratings) => ({ id: player.id, name: player.name, archived: !!player.archived,
      elo: ratings[player.id]?.elo ?? null, games_played: ratings[player.id]?.games_played || 0 });
    const preview = { success: true, revision, source: playerInfo(source, ratingBefore), target: playerInfo(target, ratingBefore),
      matches_moved: moving.length, applications_moved: applications.length, conflicts, blockers: [],
      can_commit: false, ratings: [], merged_player: null };
    const receipt = () => ({ ...preview, affected_match_count: direct.size,
      affected_matches: [...direct].map(id => ({ ...reports.get(id), merge_voided: voids.has(id), elo_changed: changed.has(id) }))
        .sort((a, b) => historicalMatchDay(a).localeCompare(historicalMatchDay(b)) || Number(a.match_id) - Number(b.match_id)) });
    try {
      checkPlayerMergeBaseline(state, source, target, rows.filter(({ row }) =>
        voids.has(Number(row.match_id)) || movedIds.has(Number(row.match_id))).map(entry => entry.row));
      if (selected.size < conflicts.length) {
        if (commit) reject('Resolve every conflicting result before saving.', 'player_merge_conflict');
        return receipt();
      }
      applyPlayerMerge(state, source, target, moving, applications, voids, replacements);
      replay(state);
    } catch (error) {
      if (!['unverified_history', 'fixture_conflict', 'historical_bracket_conflict'].includes(error.slapsCode) || commit) throw error;
      preview.blockers.push(error.message);
      return receipt();
    }

    for (const row of state.matches) {
      const id = Number(row.match_id);
      const before = reports.get(id);
      if (voids.has(id) || SNAPSHOTS.some(field => (row[field] ?? '') !== before[field])) {
        changed.add(id);
        direct.add(id);
      }
    }
    for (const id of new Set([...Object.keys(ratingBefore), ...Object.keys(state.ratings)])) {
      const before = ratingBefore[id], after = state.ratings[id];
      if (before?.elo === after?.elo && before?.games_played === after?.games_played) continue;
      preview.ratings.push({ player_id: id, name: id === source.id ? source.name : findPlayer(state, id)?.name || id,
        before: before?.elo ?? null, after: after?.elo ?? null, games_before: before?.games_played ?? 0,
        games_after: after?.games_played ?? 0 });
    }
    preview.can_commit = true;
    preview.merged_player = playerInfo(target, state.ratings);
    if (commit) {
      audit(state, identity, 'admin_merge_players', 'Merged duplicate player profiles', { source, target: targetBefore },
        { player: copy(target), affected_match_ids: [...direct], voided_match_ids: [...voids],
          resolutions: decisions, ratings: preview.ratings });
      persist(state);
    }
    return { ...receipt(), ...(commit ? { player_id: target.id } : {}) };
  }

  function correction(state, data) {
    const index = state.matches.findIndex(row => Number(row.match_id) === Number(data.match_id));
    if (index < 0) reject('Match not found.', 'not_found');
    const removing = data.remove === true;
    const reason = cleanText(data.reason, removing ? 'reason for deletion' : 'reason for correction', 240, true);
    const existing = state.matches[index];
    if (existing.status === 'void') reject('This result was voided. Record the current fixture instead.', 'fixture_unavailable');
    const edits = data.changes || {};
    if (typeof edits !== 'object' || Array.isArray(edits)) reject('Expected a correction object.');
    if (removing && Object.keys(edits).length) reject('Preview the deletion on its own.');
    if (removing && rated(existing) && state.baseline.through && existing.date <= state.baseline.through) {
      reject(`This result is included in the ${state.baseline.through} Elo checkpoint. An earlier verified checkpoint is needed to delete it and recalculate Elo.`,
        'unverified_history');
    }
    const original = copy(state);
    const before = matchView(state, existing, true);
    const previouslyPublished = publishedHistoricalBrackets(state)
      .filter(({ bracket }) => bracket.excluded_match_ids.includes(Number(existing.match_id)));
    const next = removing ? { ...existing, status: 'void' } : candidateMatch(state, edits, existing);
    next.match_id = existing.match_id;
    let affectsRating = rated(existing) !== rated(next) || (rated(existing) &&
      ['date', 'player1_id', 'player2_id', 'winner_id'].some(key => before[key] !== next[key]));
    const previousRatings = copy(state.ratings);
    const previousMatches = new Map(state.matches.map(row => [row.match_id, copy(row)]));
    if (!affectsRating && rated(next)) for (const field of SNAPSHOTS) next[field] = existing[field];
    state.matches[index] = next;
    const event = next.fixture_id && findEvent(state, next.event_id);
    const conflicts = [];
    const voided = [];
    if (event) {
      for (let affected = structure(event, state).conflicts; affected.length; affected = structure(event, state).conflicts) {
        conflicts.push(...affected);
        if (data.resolve_conflicts !== true) break;
        for (const conflict of affected) {
          const row = state.matches.find(item => item.match_id === conflict.match_id && item.status !== 'void');
          if (!row || row.match_id === existing.match_id)
            reject('Review the fixture pairing before correcting this result.', 'fixture_conflict');
          if (rated(row)) {
            if (state.baseline.through && row.date <= state.baseline.through)
              reject('A conflicting result crosses the verified historical baseline.', 'unverified_history');
            affectsRating = true;
          }
          voided.push(copy(row));
          row.status = 'void';
        }
      }
    }
    const needsResolution = conflicts.length > 0 && data.resolve_conflicts !== true;
    if (affectsRating && !needsResolution) {
      verifyRatingHistory(original, existing, next);
      replay(state);
    }
    const historical_brackets_affected = previouslyPublished.filter(({ event }) => !historicalBracket(state, event,
      state.historical_brackets.find(config => config.competition === event.id)))
      .map(({ event }) => ({ id: event.id, name: event.name }));

    const snapshotChanges = state.matches.filter(row => {
      const previous = previousMatches.get(row.match_id);
      return (row.status !== previous.status && row.status === 'void') ||
        SNAPSHOTS.some(field => row[field] !== previous[field]);
    }).map(row => ({ row, previous: previousMatches.get(row.match_id) }));
    const changes = snapshotChanges.map(({ row, previous }) => ({
      match_id: row.match_id, date: row.date, player1: row.player1, player2: row.player2,
      previous: [previous.p1_elo_delta ?? null, previous.p2_elo_delta ?? null],
      next: row.status === 'void' ? [null, null] : [row.p1_elo_delta ?? null, row.p2_elo_delta ?? null]
    }));
    const snapshot = row => Object.fromEntries(SNAPSHOTS.map(key => [key, row[key] ?? null]));
    const snapshots = snapshotChanges.map(({ row, previous }) => ({
      match_id: row.match_id, previous: snapshot(previous), next: snapshot(row)
    }));
    const ratings = [];
    for (const id of new Set([...Object.keys(state.ratings), ...Object.keys(previousRatings)])) {
      const previous = previousRatings[id]?.elo ?? null;
      const nextRating = state.ratings[id]?.elo ?? null;
      if (previous !== nextRating) ratings.push({ id, name: findPlayer(state, id)?.name || id, previous, next: nextRating });
    }
    const match = matchView(state, next, true);
    const revision = state.revision + ':' + clock.hash(JSON.stringify({ match, reason, voided: voided.map(row => row.match_id),
      historical_brackets_affected }));
    return { existing, match, reason, revision, changes, ratings, snapshots, conflicts, voided, needsResolution,
      removing, historical_brackets_affected };
  }

  function tournamentSettings(state, data, event) {
    const value = key => data[key] ?? event?.[key];
    const format = value('format');
    const location = cleanText(value('location'), 'location', 120);
    if (!format) return { location };
    if (!['round_robin', 'groups_knockout', 'knockout'].includes(format)) reject('Choose a valid competition format.');
    const startingSchedule = !event?.format;
    const scorecard = (value('scorecard') ?? startingSchedule) === true;
    const eloEligible = (value('elo_eligible') ?? startingSchedule) === true;
    if (owns(data, 'world_championship') && typeof data.world_championship !== 'boolean') {
      reject('Choose whether this is a world championship.');
    }
    const include_approved = scorecard && value('include_approved') === true;
    const canAddEntrants = include_approved && !event?.roster_locked;
    const meetings_per_pair = format === 'knockout' ? 1 : Number(value('meetings_per_pair') ?? 1);
    if (![1, 2, 3].includes(meetings_per_pair)) reject('Choose one, two or three meetings per pair.');
    if (!Array.isArray(value('participant_ids'))) reject('Select the competition players.');
    const participant_ids = value('participant_ids').map(String);
    if ((!canAddEntrants && participant_ids.length < 2) || new Set(participant_ids).size !== participant_ids.length ||
        participant_ids.some(id => !state.players.some(player => player.id === id &&
          (!player.archived || event?.participant_ids?.includes(id))))) reject('Select at least two distinct players.');
    const group_count = format === 'groups_knockout' ? Number(value('group_count') || 1) : 1;
    const qualify_per_group = format === 'groups_knockout' ? Number(value('qualify_per_group')) : 0;
    if (!Number.isSafeInteger(group_count) || group_count < 1 || (!canAddEntrants && group_count > participant_ids.length) ||
        (format === 'groups_knockout' && (!Number.isInteger(qualify_per_group) ||
          qualify_per_group < 1 || (!canAddEntrants && qualify_per_group > Math.ceil(participant_ids.length / group_count)) ||
          qualify_per_group * group_count < 2))) reject('Choose a valid number of groups and qualifiers.');
    if (group_count * Math.max(1, qualify_per_group) > 128)
      reject('Use at most 128 configured group or qualifying places.');
    const seed_pairs = format === 'round_robin' ? [] : (value('seed_pairs') ?? []);
    const slots = format === 'knockout' && canAddEntrants && seed_pairs.length ?
      seed_pairs.length * 2 : bracketSlots(format, participant_ids.length, group_count, qualify_per_group);
    if (!Array.isArray(seed_pairs) || (seed_pairs.length && (!Number.isInteger(Math.log2(slots)) ||
        !validOpeningPairs(seed_pairs, slots)))) reject('Use each seed exactly once in the opening knockout pairings.');
    const win_points = Number(value('win_points') ?? 1), loss_points = Number(value('loss_points') ?? 0);
    if (![win_points, loss_points].every(Number.isSafeInteger) || win_points < loss_points || loss_points < 0)
      reject('Choose non-negative whole-number match points.');
    const tiebreak = value('tiebreak') || ['differential'];
    if (!Array.isArray(tiebreak) || new Set(tiebreak).size !== tiebreak.length ||
        tiebreak.some(rule => !['differential', 'rounds', 'slaps', 'head_to_head'].includes(rule)))
      reject('Choose valid, distinct tiebreaks.');
    return { format, location, group_count, qualify_per_group, participant_ids, win_points, loss_points,
      scorecard, include_approved, meetings_per_pair, seed_pairs,
      tiebreak, match_rules: cleanText(value('match_rules'), 'match rules', 320),
      elo_eligible: eloEligible, third_place: value('third_place') === true, world_championship: value('world_championship') === true,
      withdrawn_ids: (event?.withdrawn_ids || []).filter(id => participant_ids.includes(id)),
      late_withdrawn_ids: (event?.late_withdrawn_ids || []).filter(id => participant_ids.includes(id)),
      cancelled_fixture_ids: event?.cancelled_fixture_ids || [] };
  }

  function guardSchedule(state, event) {
    if (event.format && structure(event, state).conflicts.length)
      reject('This change conflicts with saved fixture results. Review the result corrections first.', 'fixture_conflict');
  }

  function admin(state, action, data) {
    const identity = authenticate(state, data.session);
    if (action === 'admin_logout') {
      delete state.auth.sessions[identity.key];
      persist(state, false);
      return { success: true };
    }
    if (action === 'admin_state') {
      const stages = historicalStages(state);
      return { success: true, revision: state.revision, players: directory(state, true),
        events: state.events, applications: state.applications, historical_brackets: state.historical_brackets || [],
        matches: state.matches.slice().sort((a, b) => b.match_id - a.match_id)
          .map(row => matchView(state, row, true, stages.get(Number(row.match_id)))) };
    }
    if (action === 'admin_set_match_stage') return setMatchStage(state, identity, data);
    if (action === 'admin_save_historical_bracket') return saveHistoricalBracket(state, identity, data);
    if (action === 'admin_rename_competition') return renameCompetition(state, identity, data);
    if (action === 'admin_preview_competition_merge' || action === 'admin_merge_competitions') {
      return mergeCompetitions(state, identity, data, action === 'admin_merge_competitions');
    }
    if (action === 'admin_preview_player_merge' || action === 'admin_merge_players') {
      return mergePlayers(state, identity, data, action === 'admin_merge_players');
    }
    if (action === 'admin_preview_match' || action === 'admin_commit_match') {
      const { existing, match, reason, revision, changes, ratings, snapshots, conflicts, voided, needsResolution,
        removing, historical_brackets_affected } = correction(state, data);
      if (action === 'admin_commit_match') {
        if (needsResolution) reject('Review the conflicting results before applying this correction.', 'fixture_conflict');
        if (revision !== data.revision) reject('The ledger or correction changed. Preview it again before saving.', 'stale_preview');
        if (!removing && historical_brackets_affected.length && data.resolve_historical_brackets !== true) {
          reject('Confirm that this change will unpublish the affected historical bracket.', 'historical_bracket_conflict');
        }
        audit(state, identity, removing ? 'admin_delete_result' : action, reason, existing,
          { match, snapshots, ratings, voided, ...(historical_brackets_affected.length ? { historical_brackets_affected } : {}) });
        persist(state);
      }
      return { success: true, match, revision, changes, ratings, competition_conflicts: conflicts,
        ...(removing ? { removing } : {}), historical_brackets_affected };
    }

    const reason = cleanText(data.reason, 'reason for change', 240, true);
    let before = null;
    let after;
    if (action === 'admin_update_player' || action === 'admin_archive_player') {
      const player = state.players.find(entry => entry.id === String(data.player_id));
      if (!player) reject('Player not found.', 'not_found');
      before = copy(player);
      if (action === 'admin_archive_player') {
        if (typeof data.archived !== 'boolean') reject('Choose whether to archive or restore the player.');
        player.archived = data.archived;
      } else {
        const name = cleanText(data.name, 'player name', 80, true);
        const other = findPlayer(state, name);
        if (other && other.id !== player.id) reject('Another player already uses that name.');
        if (!player.aliases) player.aliases = [];
        if (player.name !== name && !player.aliases.includes(player.name)) player.aliases.push(player.name);
        player.name = name;
        player.nationality = nationality(data.nationality);
      }
      after = player;
    } else if (action === 'admin_save_event') {
      const name = cleanText(data.name, 'event name', 120, true);
      const day = date(data.date);
      const event = data.event_id && findEvent(state, data.event_id);
      if (data.event_id && !event) reject('Event not found.', 'not_found');
      checkCompetitionName(state, name, event);
      const settings = tournamentSettings(state, data, event);
      if (event) {
        before = copy(event);
        if (event.roster_locked) {
          const locked = ['format', 'scorecard', 'participant_ids', 'include_approved',
            'group_count', 'qualify_per_group', 'meetings_per_pair', 'seed_pairs', 'third_place'];
          if (locked.some(key => JSON.stringify(event[key]) !== JSON.stringify(settings[key]))) {
            reject('The roster and fixture format are locked after the first result.', 'roster_locked');
          }
          if (competitionRows(state, event).some(row => row.fixture_id && accepted(row) && row.date < day))
            reject('The competition date cannot move after a recorded fixture.', 'fixture_conflict');
        }
        event.aliases = competitionAliases(event, name);
        if (event.format && event.elo_eligible !== settings.elo_eligible &&
            competitionRows(state, event).some(row => row.fixture_id && row.status !== 'void'))
          reject('Correct the existing results before changing competition Elo eligibility.');
        Object.assign(event, { name, date: day, ...settings });
        if (event.format) event.history_only = false;
        after = event;
      } else {
        after = { id: newId(state.events, 'event'), name, date: day, aliases: [], ...settings };
        state.events.push(after);
      }
      guardSchedule(state, after);
    } else if (action === 'admin_resolve_group_tie') {
      const event = findEvent(state, data.event_id);
      if (!event?.format || event.format === 'knockout') reject('Choose a competition with a league.', 'not_found');
      const group = structure(event, state).groups.find(item => item.name === data.group);
      const order = Array.isArray(data.player_ids) ? data.player_ids : [];
      const cohort = group?.seeding_ties?.find(tie => tie.player_ids.length === order.length &&
        tie.player_ids.every(id => order.includes(id)));
      if (!cohort || order.length < 2 || new Set(order).size !== order.length) {
        reject('Choose an order for every player in an unresolved tie.', 'fixture_conflict');
      }
      before = copy(event);
      const prior = event.tie_resolutions || [];
      event.tie_resolutions = prior.filter(item => item.group !== group.name || item.player_ids.length !== order.length ||
        !item.player_ids.every(id => order.includes(id)));
      event.tie_resolutions.push({ group: group.name, player_ids: [...order] });
      guardSchedule(state, event);
      after = event;
    } else if (action === 'admin_manage_fixture' || action === 'admin_withdraw_player') {
      const event = findEvent(state, data.event_id);
      if (!event?.format) reject('Choose a scheduled competition.', 'not_found');
      const projected = structure(event, state);
      before = copy(event);
      if (action === 'admin_manage_fixture') {
        const game = projected.fixtures.find(item => item.id === data.fixture_id);
        if (!game || typeof data.cancelled !== 'boolean') reject('Choose a valid fixture action.');
        if (data.cancelled && game.status === 'complete') reject('This fixture already has an accepted result.');
        if (data.cancelled && game.result?.status === 'pending') {
          before.pending_result = copy(game.result);
          game.result.status = 'void';
        }
        event.cancelled_fixture_ids = (event.cancelled_fixture_ids || []).filter(id => id !== game.id);
        if (data.cancelled) event.cancelled_fixture_ids.push(game.id);
      } else {
        if (!competitionRoster(state, event).participant_ids.includes(data.player_id) || typeof data.withdrawn !== 'boolean')
          reject('Choose a valid participant action.');
        const inKnockout = projected.fixtures.some(game => game.phase !== 'group' && game.result);
        event.withdrawn_ids = (event.withdrawn_ids || []).filter(id => id !== data.player_id);
        event.late_withdrawn_ids = (event.late_withdrawn_ids || []).filter(id => id !== data.player_id);
        if (data.withdrawn) (inKnockout ? event.late_withdrawn_ids : event.withdrawn_ids).push(data.player_id);
      }
      guardSchedule(state, event);
      after = event;
    } else if (action === 'admin_review_application') {
      const application = state.applications.find(item => item.id === String(data.application_id));
      if (!application) reject('Application not found.', 'not_found');
      if (!['approved', 'denied'].includes(data.status)) reject('Choose approve or deny.');
      before = copy(application);
      const event = findEvent(state, application.event_id);
      if (event?.scorecard && event.include_approved && event.roster_locked && application.status !== data.status)
        reject('This roster is locked. Manage player withdrawals from the competition instead.', 'roster_locked');
      if (event?.scorecard && event.include_approved && data.status === 'approved' && !event.roster_locked) {
        const player = findPlayer(state, application.player_id || application.name) ||
          addPlayer(state, { name: application.name });
        if (player.archived) reject('Restore this player before approving their entry.');
        application.player_id = player.id;
      }
      application.status = data.status;
      after = application;
    } else {
      reject('Unknown admin action.', 'unknown_action');
    }
    audit(state, identity, action, reason, before, after);
    persist(state);
    return { success: true };
  }

  function post(action, data = {}) {
    try {
      if (typeof action !== 'string') reject('Choose a write action.', 'unknown_action');
      if (typeof data !== 'object' || data === null || Array.isArray(data)) reject('Expected a request object.');
      const state = copy(store.read());
      if (action === 'admin_login') return login(state, data);
      if (action.startsWith('admin_')) return admin(state, action, data);
      if (action === 'submit_match') return submitMatch(state, data);
      if (action === 'create_player') {
        authenticate(state, data.session);
        const player = addPlayer(state, data);
        persist(state);
        return { success: true, player: { id: player.id, name: player.name, nationality: player.nationality } };
      }
      if (action === 'tournament_apply') {
        const event = findEvent(state, data.event_id);
        if (!registrationOpen(state, event)) reject('This event is not open for applications.');
        const name = cleanText(data.name, 'applicant name', 80, true);
        const player = findPlayer(state, name);
        if (player?.archived) reject('This player is archived. Contact the event organiser.');
        if (state.applications.some(item => item.event_id === event.id &&
          (normalizedName(item.name) === normalizedName(name) || (player && item.player_id === player.id)))) {
          return { success: true, status: 'pending' };
        }
        state.applications.push({ id: newId(state.applications, 'application'), event_id: event.id,
          name: player?.name || name, player_id: player?.id || '', status: 'pending' });
        persist(state);
        return { success: true, status: 'pending' };
      }
      reject('Unknown write action.', 'unknown_action');
    } catch (error) {
      if (error.slapsCode) return { success: false, error: error.message, code: error.slapsCode };
      throw error;
    }
  }

  return { get, post };
}
