// Convert a trusted legacy Sheet snapshot to the Core state format. Preserve
// its rating checkpoint or replay the validated ledger from the start.
function slapsImportLegacy(input, options) {
  if (!input || !options || typeof options.hash !== 'function') throw new Error('Legacy import needs Sheet rows and a hash function.');

  const stats = ['player1_games', 'player2_games', 'player1_slaps', 'player2_slaps',
    'player1_yellow', 'player2_yellow', 'player1_red', 'player2_red'];
  const snapshots = ['p1_elo_before', 'p2_elo_before', 'p1_elo_after', 'p2_elo_after', 'p1_elo_delta', 'p2_elo_delta'];
  const stages = ['league', 'knockout', 'quarter_final', 'semi_final', 'final', 'third_place'];
  const normalized = value => String(value ?? '').trim().normalize('NFC').toLowerCase().replace(/\s+/g, ' ');
  const headerKey = value => normalized(value).replace(/[^a-z0-9]/g, '');
  const empty = value => value == null || (typeof value === 'string' && !value.trim());
  const error = (at, detail) => { throw new Error(`${at}: ${detail}`); };
  const eloMode = empty(input.elo_mode) ? 'checkpoint' : normalized(input.elo_mode);
  if (!['checkpoint', 'replay'].includes(eloMode)) error('Elo import mode', 'choose checkpoint or replay.');
  const replaying = eloMode === 'replay';
  const warnings = [];

  function table(values, name, required, optional, aliases = {}, allowAbsent = false) {
    if (allowAbsent && (values == null || (Array.isArray(values) && !values.length))) return [];
    if (!Array.isArray(values) || !Array.isArray(values[0])) error(name, 'expected a header row and Sheet values.');
    const fields = new Map([...required, ...optional].map(key => [headerKey(key), key]));
    for (const [key, field] of Object.entries(aliases)) fields.set(headerKey(key), field);
    const columns = new Map();
    values[0].forEach((header, index) => {
      const key = fields.get(headerKey(header));
      if (!key) return;
      if (columns.has(key)) error(name, `multiple columns match ${key}.`);
      columns.set(key, index);
    });
    const missing = required.filter(key => !columns.has(key));
    if (missing.length) error(name, `missing required columns ${missing.join(', ')}.`);
    return values.slice(1).flatMap((cells, index) => {
      const at = `${name} row ${index + 2}`;
      if (!Array.isArray(cells)) error(at, 'expected Sheet values.');
      if (cells.every(empty)) return [];
      const row = Object.fromEntries([...columns].map(([key, column]) => [key, cells[column]]));
      return [{ row, at }];
    });
  }

  function text(value, at, max, required = false) {
    if (empty(value) && !required) return '';
    const compact = typeof value === 'string' ? value.trim().normalize('NFC') : '';
    if (!compact || compact.length > max || /[\u0000-\u001f\u007f]/.test(value)) error(at, 'expected valid text.');
    return value;
  }

  function number(value, at, integer = false, minimum = -Infinity) {
    const parsed = typeof value === 'number' ? value :
      (typeof value === 'string' && /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(value.trim()) ? Number(value) : NaN);
    if (!Number.isFinite(parsed) || parsed < minimum || (integer && !Number.isSafeInteger(parsed))) {
      error(at, integer ? 'expected a valid whole number.' : 'expected a valid number.');
    }
    return parsed;
  }

  function day(value, at) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) error(at, 'expected a YYYY-MM-DD date.');
    const millis = Date.parse(value + 'T00:00:00Z');
    if (!Number.isFinite(millis) || new Date(millis).toISOString().slice(0, 10) !== value) error(at, 'expected a real calendar date.');
    return value;
  }

  function flag(value, at) {
    const key = normalized(value);
    if (key === 'true' || key === 'yes' || key === '1') return true;
    if (key === 'false' || key === 'no' || key === '0') return false;
    error(at, 'expected an explicit TRUE or FALSE value.');
  }

  function country(value, at) {
    if (empty(value)) return '';
    const code = text(value, at, 8).trim().toUpperCase();
    if (/^[A-Z]{2}$/.test(code)) return code;
    const points = [...code].map(character => character.codePointAt(0));
    if (points.length === 2 && points.every(point => point >= 0x1f1e6 && point <= 0x1f1ff)) {
      return String.fromCharCode(...points.map(point => 65 + point - 0x1f1e6));
    }
    error(at, 'expected a two-letter country code or a country flag.');
  }

  function keyFor(prefix, value) {
    const digest = options.hash(value);
    if (typeof digest !== 'string' || !/^[a-f0-9]{24,}$/i.test(digest)) error('Legacy import', 'invalid hash result.');
    return prefix + digest.slice(0, 24).toLowerCase();
  }

  const aliases = { player: 'player_name', name: 'player_name', full_name: 'player_name', player_names: 'player_name',
    nationality: 'flag', country: 'flag', country_code: 'flag' };
  const matches = table(input.matches, 'Matches', ['match_id', 'date', 'player1', 'player2', 'winner', 'match_type', 'elo_applied'],
    [...stats, ...snapshots, 'referee', 'competition_name', 'stage'],
    { id: 'match_id', date_played: 'date', played_date: 'date', winner_name: 'winner', ref_name: 'referee',
      type: 'match_type', competition: 'competition_name', rated: 'elo_applied', tournament_stage: 'stage' });
  const ratings = replaying ? [] : table(input.ratings, 'Ratings', ['player_name', 'elo', 'games_played'],
    ['flag', 'form5', 'last_played'],
    { ...aliases, rating: 'elo', matches_played: 'games_played', games: 'games_played', form: 'form5', last_match: 'last_played' });
  const registered = table(input.players, 'Players', ['player_name'], ['flag', 'archived', 'aliases'], aliases, true);
  const events = table(input.events, 'Events', ['name', 'date'], ['location', 'history_only'],
    { event_name: 'name', tournament_name: 'name', competition_name: 'name', event_date: 'date', start_date: 'date',
      venue: 'location', archived: 'history_only' }, true);
  if (!matches.length) error('Legacy import', 'expected a populated Matches tab.');
  if (!replaying && !ratings.length) error('Legacy import', 'expected a populated Ratings tab in checkpoint mode.');

  const state = createSlapsState();
  const identities = new Map();
  const formerNames = new Map();
  const playerIds = new Set();
  function player(value, at) {
    const name = text(value, at, 80, true).trim().normalize('NFC');
    const key = normalized(name);
    const existing = identities.get(key);
    if (existing) {
      if (existing.name !== name) error(at, `“${name}” conflicts with “${existing.name}”. Resolve the names in the source copy.`);
      return existing;
    }
    const former = formerNames.get(key);
    if (former) return former;
    const id = keyFor('import-player-', name);
    if (playerIds.has(id)) error(at, 'player ID collision.');
    const entry = { id, name, nationality: '', archived: false, aliases: [] };
    identities.set(key, entry);
    playerIds.add(id);
    state.players.push(entry);
    return entry;
  }

  let latest = '';
  for (const { row, at } of ratings) {
    const entry = player(row.player_name, `${at} player name`);
    if (state.ratings[entry.id]) error(at, `duplicate rating for “${entry.name}”.`);
    entry.nationality = country(row.flag, `${at} nationality`);
    const last = empty(row.last_played) ? '' : day(row.last_played, `${at} last played`);
    if (last > latest) latest = last;
    const form = text(row.form5, `${at} form`, 5).trim().toUpperCase();
    if (!/^[WL]{0,5}$/.test(form)) error(`${at} form`, 'expected up to five W or L values.');
    state.ratings[entry.id] = { elo: number(row.elo, `${at} Elo`),
      games_played: number(row.games_played, `${at} rated match count`, true, 0), form5: form, last_played: last };
  }

  const registeredIds = new Set();
  for (const { row, at } of registered) {
    const entry = player(row.player_name, `${at} player name`);
    if (registeredIds.has(entry.id)) error(at, `duplicate registration for “${entry.name}”.`);
    registeredIds.add(entry.id);
    const nationality = country(row.flag, `${at} nationality`);
    if (entry.nationality && nationality && nationality !== entry.nationality) {
      warnings.push(`${entry.name}: player and ratings nationalities differ. The ratings nationality was retained.`);
    }
    if (!entry.nationality) entry.nationality = nationality;
    if (!empty(row.archived)) entry.archived = flag(row.archived, `${at} archived`);
  }
  for (const { row, at } of registered) {
    if (empty(row.aliases)) continue;
    if (typeof row.aliases !== 'string') error(`${at} aliases`, 'expected former names separated by new lines.');
    const entry = player(row.player_name, `${at} player name`);
    for (const value of row.aliases.split(/\r?\n/)) {
      if (empty(value)) continue;
      const name = text(value, `${at} alias`, 80, true).trim().normalize('NFC');
      const key = normalized(name);
      if (key === normalized(entry.name)) continue;
      const conflict = identities.get(key) || formerNames.get(key);
      if (conflict && conflict !== entry) error(`${at} alias`, `“${name}” is already used by “${conflict.name}”.`);
      if (conflict) continue;
      formerNames.set(key, entry);
      entry.aliases.push(name);
      if (!entry.alias_ids) entry.alias_ids = [];
      entry.alias_ids.push(keyFor('import-player-', name));
    }
  }

  const matchIds = new Set();
  const recorded = new Map();
  let ratedMatches = 0;
  let incompleteSnapshots = 0;
  let inconsistentSnapshots = 0;
  for (const { row, at } of matches) {
    const matchId = number(row.match_id, `${at} match ID`, true, 1);
    if (matchIds.has(matchId)) error(at, `duplicate match ID ${matchId}.`);
    matchIds.add(matchId);
    const date = day(row.date, `${at} played date`);
    if (date > latest) latest = date;
    const first = player(row.player1, `${at} first player`);
    const second = player(row.player2, `${at} second player`);
    const winner = player(row.winner, `${at} winner`);
    if (first.id === second.id) error(at, 'the same player is on both sides.');
    if (winner.id !== first.id && winner.id !== second.id) error(at, 'winner must be one of the two recorded players.');
    const matchType = headerKey(row.match_type);
    if (!['friendly', 'headtohead', 'tournament'].includes(matchType)) error(`${at} match type`, 'expected Friendly, Head-to-head or Tournament.');
    const eloApplied = flag(row.elo_applied, `${at} Elo applied`);
    const stage = text(row.stage, `${at} stage`, 20).trim().toLowerCase();
    if (stage && !stages.includes(stage)) error(`${at} stage`, 'unrecognised tournament stage.');
    const match = { match_id: matchId, date, player1: row.player1, player2: row.player2, winner: row.winner,
      player1_id: first.id, player2_id: second.id, winner_id: winner.id,
      match_type: matchType, referee: text(row.referee, `${at} referee`, 80),
      competition_name: text(row.competition_name, `${at} competition`, 120), elo_applied: eloApplied };
    if (stage) match.stage = stage;
    for (const key of stats) {
      match[key] = empty(row[key]) ? '' : number(row[key], `${at} ${key}`, true);
      if (match[key] < 0) warnings.push(`Match ${matchId}: ${key} is negative in the source and was retained.`);
    }
    for (const key of snapshots) match[key] = replaying || empty(row[key]) ? '' : number(row[key], `${at} ${key}`);
    if (eloApplied) {
      ratedMatches++;
      if (!replaying) {
        if (snapshots.some(key => match[key] === '')) incompleteSnapshots++;
        else if ([1, 2].some(side => match[`p${side}_elo_after`] - match[`p${side}_elo_before`] !== match[`p${side}_elo_delta`])) {
          inconsistentSnapshots++;
        }
      }
    }
    for (const entry of [first, second]) {
      if (eloApplied) recorded.set(entry.id, (recorded.get(entry.id) || 0) + 1);
      const rating = state.ratings[entry.id];
      if (rating && date > rating.last_played) rating.last_played = date;
    }
    state.matches.push(match);
  }

  if (!replaying) {
    const missing = state.players.filter(entry => recorded.has(entry.id) && !state.ratings[entry.id]).map(entry => entry.name);
    if (missing.length) error('Ratings', `missing authoritative Elo and rated match count for ${missing.join(', ')}. ` +
      'Supply the complete ratings tab to avoid resetting a player to the starting Elo.');
  }
  const through = replaying || empty(input.checkpoint_date) ? latest : day(input.checkpoint_date, 'Checkpoint date');
  if (through < latest) error('Checkpoint date', `cannot predate the latest recorded match or activity on ${latest}.`);
  if (!empty(options.today) && through > day(options.today, 'Current source calendar date')) {
    error(replaying ? 'Latest match date' : 'Checkpoint date', 'cannot be in the future.');
  }
  if (incompleteSnapshots) warnings.push(`${incompleteSnapshots} rated matches have missing Elo snapshots. Missing values were left blank.`);
  if (inconsistentSnapshots) warnings.push(`${inconsistentSnapshots} rated matches have inconsistent Elo snapshots. Original values were retained.`);
  for (const entry of state.players) {
    const rating = state.ratings[entry.id];
    if (!rating) continue;
    const count = recorded.get(entry.id) || 0;
    if (rating.games_played !== count) warnings.push(`${entry.name}: ${rating.games_played} rated matches in Ratings, ${count} in Matches. ` +
      'The authoritative Ratings count was retained.');
    if (!rating.last_played) warnings.push(`${entry.name}: no source activity date was available.`);
  }

  const eventIds = new Set();
  for (const { row, at } of events) {
    const name = text(row.name, `${at} event name`, 120, true).trim().normalize('NFC');
    const key = normalized(name).replace(/[\p{P}\p{S}]/gu, '').replace(/\s+/g, ' ').trim();
    if (!key || ['na', 'none', 'not applicable', 'unknown'].includes(key)) error(at, 'expected a named event.');
    const id = keyFor('legacy-', key);
    if (eventIds.has(id)) error(at, `duplicate event identity “${name}”.`);
    eventIds.add(id);
    const date = day(row.date, `${at} start date`);
    state.events.push({ id, name, date, location: text(row.location, `${at} location`, 120), aliases: [],
      history_only: empty(row.history_only) ? date <= through : flag(row.history_only, `${at} history only`) });
  }

  if (replaying) slapsReplayRatings(state);
  else state.baseline = { verified: true, through, ratings: Object.fromEntries(Object.entries(state.ratings)
    .map(([id, rating]) => [id, { ...rating }])) };
  state.release_import = { elo_mode: eloMode, through };
  return { state, summary: { elo_mode: eloMode, through, checkpoint_date: state.baseline.through,
    matches: state.matches.length, rated_matches: ratedMatches,
    players: state.players.length, registered_players: registeredIds.size, ratings: Object.keys(state.ratings).length,
    events: state.events.length, highest_match_id: state.matches.reduce((id, row) => Math.max(id, row.match_id), 0), warnings } };
}
