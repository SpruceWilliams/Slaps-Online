const SLAPS_IDENTITY_BOOK = 'SLAPS_MATCH_IDENTITIES_BOOK';
const SLAPS_MATCH_IDENTITY_COLUMNS = ['player1_id', 'player2_id', 'winner_id', 'duration_seconds', 'competition_id', 'identity_review'];

function slapsMatchIdentitiesEnabled_(workbook) {
  return PropertiesService.getScriptProperties().getProperty(SLAPS_IDENTITY_BOOK) === workbook.getId();
}

function slapsLegacyIdentitySettings_(row) {
  if (!/^p-[a-f0-9-]{36}$/.test(row?.player_id || '') || !/^[A-F0-9]{8}$/.test(row.player_code || '') ||
      typeof row.display_name !== 'string' || !row.display_name.trim()) return {};
  return { player_id: row.player_id, player_code: row.player_code, display_name: row.display_name,
    ...(row.nickname ? { nickname: row.nickname } : {}),
    ...(Array.isArray(row.previous_ids) && row.previous_ids.length ? { previous_ids: row.previous_ids } : {}) };
}

function slapsIdentityIndex_(catalogue) {
  const names = new Map(), aliases = new Map(), ids = new Map(), codes = new Set();
  const key = slapsLegacyEloKey;
  function add(row) {
    for (const alias of row.aliases) {
      const name = key(alias);
      aliases.set(name, !aliases.has(name) || key(aliases.get(name)?.name) === key(row.name) ? row : null);
    }
    if (row.player_id) {
      if (ids.has(row.player_id) || codes.has(row.player_code)) throw new Error('Duplicate Slaps player ID or code.');
      ids.set(row.player_id, row);
      codes.add(row.player_code);
    }
    names.set(key(row.name), row);
  }
  for (const { row } of catalogue.entries.values()) if (row.kind === 'player') add(row);
  for (const row of [...ids.values()]) for (const previous of row.previous_ids || []) {
    if (!ids.has(previous)) ids.set(previous, row);
  }
  function create(name, nationality = '', distinct = false) {
    let uuid, code;
    do {
      uuid = Utilities.getUuid().toLowerCase();
      code = uuid.slice(0, 8).toUpperCase();
    } while (codes.has(code) || (distinct && names.has(key(name + ' [' + code + ']'))));
    const row = { kind: 'player', name: distinct ? name + ' [' + code + ']' : name, nationality, aliases: [],
      player_id: 'p-' + uuid, player_code: code, display_name: name };
    return row;
  }
  return { names, aliases, ids, add, create,
    byName: value => names.get(key(value)) || aliases.get(key(value)) };
}

function slapsIdentityMatchFields_(row, index) {
  const key = slapsLegacyEloKey;
  const fields = ['player1', 'player2', 'winner'];
  const names = fields.map(field => key(row[field]));
  // Honour recorded IDs. A historical name that matches several alias claims requires review.
  const people = fields.map((field, i) => index.ids.get(row[field + '_id']) || index.byName(names[i]));
  if (names.some(name => !name) || names[0] === names[1] || !names.slice(0, 2).includes(names[2]) ||
      !people.every(person => person?.player_id) || people[0].player_id === people[1].player_id ||
      !people.slice(0, 2).includes(people[2])) {
    return { player1_id: '', player2_id: '', winner_id: '', identity_review: 'Check the recorded players and winner.' };
  }
  return { ...Object.fromEntries(fields.map((field, i) => [field + '_id', people[i].player_id])), identity_review: '' };
}

function slapsLegacyIdentityChanges_(workbook, data, catalogue, ratings) {
  if (!slapsMatchIdentitiesEnabled_(workbook)) {
    if (data.identity_api) slapsLegacyAdminFail_('Player IDs are unavailable on the results service.', 'unavailable');
    return [];
  }
  const index = slapsIdentityIndex_(catalogue);
  const changes = [];
  for (const side of [1, 2]) {
    const field = 'player' + side;
    const selected = data[field + '_id'];
    const adding = data[field + '_new'];
    if (data.identity_api && !selected && !adding && !data.fixture_id) {
      slapsLegacyAdminFail_('Select each player or add a new profile.', 'invalid_request');
    }
    const named = selected ? index.ids.get(selected) : adding ? null : index.byName(data[field]);
    const known = named && (index.aliases.get(slapsLegacyEloKey(named.name)) || named);
    if ((selected && !known) || (known?.archived === true)) {
      slapsLegacyAdminFail_('This player profile is unavailable for new results.', 'invalid_request');
    }
    const name = known?.name || data[field];
    if (!name) slapsLegacyAdminFail_('Enter each player’s name.', 'invalid_request');
    const rating = ratings.rows.find(row => slapsLegacyEloKey(row.player_name) === slapsLegacyEloKey(name));
    let player = known;
    if (!player?.player_id) {
      // A fixture can include an approved entrant who has never logged a match.
      const nationality = data[field + 'nationality'] || known?.nationality || (adding ? '' : slapsLegacyNationality_(rating?.flag));
      const identity = index.create(name, nationality, Boolean(adding));
      player = { ...known, ...identity, aliases: known?.aliases || [] };
      index.add(player);
      changes.push({ key: slapsLegacyCatalogueKey_('player', player.name), row: player });
    }
    data[field] = player.name;
    data[field + '_id'] = player.player_id;
  }
  if (data.winner_side) data.winnername = data['player' + data.winner_side];
  return changes;
}

// Use player IDs in Elo replay and translate the calculated writes back to the existing ledger rows.
function slapsPlanIdentityElo_(options) {
  const { matches, ratings, replacement } = options;
  const names = new Map();
  const ratingIds = new Map();
  for (const row of ratings) if (row.player_id) {
    names.set(row.player_id, row.player_name);
    ratingIds.set(slapsLegacyEloKey(row.player_name), row.player_id);
  }
  function identify(row) {
    if (!row) return row;
    const result = { ...row };
    for (const field of ['player1', 'player2', 'winner']) {
      const id = row[field + '_id'] || ratingIds.get(slapsLegacyEloKey(row[field]));
      if (!id) continue;
      if (!names.has(id)) names.set(id, row[field]);
      result[field] = id;
    }
    return result;
  }
  const plan = slapsPlanLegacyEloChange({ ...options, matches: matches.map(identify), replacement: identify(replacement),
    ratings: ratings.map(row => ({ ...row, player_name: row.player_id || row.player_name })) });
  for (const change of plan.ratings) {
    const name = names.get(change.player_name);
    if (!name) continue;
    change.player_id = change.player_name;
    change.player_name = name;
  }
  if (plan.match) for (const field of ['player1', 'player2', 'winner']) {
    if (names.has(plan.match[field])) plan.match[field] = names.get(plan.match[field]);
  }
  return plan;
}

function slapsIdentityMigration_(workbook, apply) {
  const matches = slapsLegacyAdminTable_(workbook, 'matches', 'match_id');
  const ratings = slapsLegacyAdminTable_(workbook, 'ratings', 'player_name');
  const catalogue = slapsLegacyCatalogue_(workbook);
  const index = slapsIdentityIndex_(catalogue);
  const changes = [];
  const unratedNames = new Set();
  const repeatedRatings = new Set();
  for (const row of ratings.rows) {
    const name = slapsLegacyEloKey(row.player_name);
    if (unratedNames.has(name)) repeatedRatings.add(name);
    unratedNames.add(name);
  }
  const sources = [...ratings.rows.map(row => [row.player_name, slapsLegacyNationality_(row.flag)]),
    ...[...index.names.values()].map(row => [row.name, row.nationality]),
    ...matches.rows.flatMap(row => [[row.player1, ''], [row.player2, '']])];
  if (typeof slapsManagedRead_ === 'function') {
    for (const { event } of slapsManagedRead_(workbook).events) {
      sources.push(...event.roster.map(player => [player.name, '']));
    }
  }
  for (const [name, nationality] of sources) {
    const key = slapsLegacyEloKey(name);
    if (!key || repeatedRatings.has(key) || (index.aliases.has(key) && !index.aliases.get(key))) continue;
    // Keep a separate ledger identity when an alias still has an original Elo row or match history.
    const existing = index.names.get(key);
    if (existing?.player_id) continue;
    const row = { ...index.create(existing?.name || String(name).trim(), existing?.nationality ?? nationality),
      aliases: existing?.aliases || [], ...slapsLegacyPlayerSettings_(existing) };
    index.add(row);
    changes.push({ key: slapsLegacyCatalogueKey_('player', row.name), row });
  }
  const review = [];
  const matchUpdates = matches.rows.map(row => {
    const players = [row.player1, row.player2, row.winner].map(slapsLegacyEloKey);
    const patch = players.some(name => repeatedRatings.has(name) || (index.aliases.has(name) && !index.aliases.get(name))) ?
      { player1_id: '', player2_id: '', winner_id: '', identity_review: 'Multiple identities use a recorded name.' } :
      slapsIdentityMatchFields_(row, index);
    if (patch.identity_review) review.push({ match_id: row.match_id, reason: patch.identity_review });
    return { match_id: row.match_id, changes: patch };
  }).filter(({ match_id, changes }) => Object.entries(changes).some(([field, value]) =>
    (matches.locations.get(Number(match_id)).row[field] || '') !== value));
  const ratingUpdates = ratings.rows.flatMap(row => {
    const key = slapsLegacyEloKey(row.player_name);
    const id = index.names.get(key)?.player_id;
    return id && !repeatedRatings.has(key) && id !== row.player_id ?
      [{ player_name: row.player_name, after: { player_id: id } }] : [];
  });
  if (apply) {
    slapsLegacyAdminCommit_(workbook, matches, ratings, { operation: 'backfill_player_ids', matchUpdates, ratingUpdates,
      removedMatchIds: [], catalogueChanges: changes, identitySchema: true }, catalogue);
  }
  return { matches: matches.rows.length, ratings: ratings.rows.length, new_ids: changes.length,
    matches_to_update: matchUpdates.length, ratings_to_update: ratingUpdates.length, review };
}

// Run only from the Apps Script editor. The script property names the single workbook to migrate.
function slapsPreviewIdentityMigration() {
  const bookId = PropertiesService.getScriptProperties().getProperty(SLAPS_IDENTITY_BOOK);
  if (!bookId) throw new Error('Set SLAPS_MATCH_IDENTITIES_BOOK to the rehearsal or production workbook ID.');
  console.log(JSON.stringify(slapsLegacyAdminLocked_(() => slapsIdentityMigration_(SpreadsheetApp.openById(bookId), false))));
}

function slapsApplyIdentityMigration() {
  const bookId = PropertiesService.getScriptProperties().getProperty(SLAPS_IDENTITY_BOOK);
  if (!bookId) throw new Error('Set SLAPS_MATCH_IDENTITIES_BOOK to the rehearsal or production workbook ID.');
  console.log(JSON.stringify(slapsLegacyAdminLocked_(() => slapsIdentityMigration_(SpreadsheetApp.openById(bookId), true))));
}
