const SLAPS_LEGACY_ADMIN_ARCHIVE = 'slaps_admin_history';
const SLAPS_LEGACY_ADMIN_MATCH_ID = 'SLAPS_LAST_ASSIGNED_MATCH_ID';
const SLAPS_LEGACY_ADMIN_TEXT = ['player1', 'player2', 'winner', 'referee', 'competition_name', 'stage'];
const SLAPS_LEGACY_ADMIN_STATS = ['player1_games', 'player2_games', 'player1_slaps', 'player2_slaps',
  'player1_yellow', 'player2_yellow', 'player1_red', 'player2_red'];
const SLAPS_LEGACY_ADMIN_FIELDS = ['date', ...SLAPS_LEGACY_ADMIN_TEXT, ...SLAPS_LEGACY_ADMIN_STATS];

function slapsLegacyLastAssignedMatchId() {
  return Number(PropertiesService.getScriptProperties().getProperty(SLAPS_LEGACY_ADMIN_MATCH_ID)) || 0;
}

function slapsLegacyAdminJson_(value) {
  return ContentService.createTextOutput(JSON.stringify(value)).setMimeType(ContentService.MimeType.JSON);
}

function slapsLegacyAdminStatus() {
  return slapsLegacyAdminJson_({ ok: true, admin_configured: slapsLegacyAdminConfigured(), manage_details: true,
    archive_players: true });
}

// Called only for admin_payload requests. Public match submissions stay in the original handler.
function slapsLegacyAdminPost(e, openWorkbook) {
  try {
    const payload = e.parameter.admin_payload;
    if (typeof payload !== 'string' || payload.length > 12000) {
      slapsLegacyAdminFail_('Invalid admin request.', 'invalid_request');
    }
    let request;
    try { request = JSON.parse(payload); }
    catch { slapsLegacyAdminFail_('Invalid admin request.', 'invalid_request'); }
    if (request?.action === 'admin_login') {
      return slapsLegacyAdminJson_({ ok: true, ...slapsLegacyAdminLogin(request.password) });
    }
    if (request?.action === 'admin_logout') {
      slapsLegacyAdminLogout(request.token);
      return slapsLegacyAdminJson_({ ok: true });
    }
    slapsLegacyAdminRequire(request?.token);
    const managed = typeof request.action === 'string' && request.action.startsWith('admin_tournament_') &&
      typeof slapsManagedTournamentAdmin_ === 'function';
    if (!managed && !['admin_state', 'admin_preview', 'admin_apply', 'admin_manage_preview', 'admin_manage_apply'].includes(request.action)) {
      slapsLegacyAdminFail_('Invalid admin action.', 'invalid_request');
    }
    const result = slapsLegacyAdminLocked_(() => {
      slapsLegacyAdminRequire(request.token);
      const workbook = openWorkbook();
      if (managed) {
        const managedResult = slapsManagedTournamentAdmin_(workbook, request.action.slice(6), request);
        if (!managedResult) slapsLegacyAdminFail_('Invalid tournament admin action.', 'invalid_request');
        return managedResult;
      }
      const matches = slapsLegacyAdminTable_(workbook, 'matches', 'match_id');
      const ratings = slapsLegacyAdminTable_(workbook, 'ratings', 'player_name');
      const timezone = workbook.getSpreadsheetTimeZone();
      const matchRows = matches.rows.map(row => ({ ...row, date: row.played_date || slapsLegacyAdminDate_(row.date, timezone) }));
      if (request.action === 'admin_state') {
        const visible = ['match_id', 'match_type', 'elo_applied', ...SLAPS_LEGACY_ADMIN_FIELDS];
        const lists = slapsLegacyAdminLists_(matchRows, ratings.rows, slapsLegacyCatalogue_(workbook));
        return { ...lists, archive_players: true, managed_tournaments: typeof slapsManagedTournamentEnabled_ === 'function' &&
          slapsManagedTournamentEnabled_(workbook),
          matches: matchRows.map(row => Object.fromEntries(visible.map(name => [name, row[name]]))) };
      }
      if (request.action.startsWith('admin_manage_')) {
        const catalogue = slapsLegacyCatalogue_(workbook);
        const plan = slapsLegacyAdminManagePlan_(request.change, matchRows, ratings.rows, catalogue);
        if (!plan.canCommit) {
          if (request.action === 'admin_manage_apply') {
            slapsLegacyAdminFail_(plan.message, 'stale_preview');
          }
          return { message: plan.message, blocked: plan.blocked, conflicts: plan.conflicts, matchCount: plan.matchCount,
            affectedMatches: plan.affectedMatches, canPreserveElo: plan.canPreserveElo, preservedElo: plan.preservedElo };
        }
        if (typeof slapsManagedTournamentEnabled_ === 'function' && slapsManagedTournamentEnabled_(workbook)) {
          const stored = slapsManagedRead_(workbook);
          const change = request.change;
          if (change.kind.startsWith('competition_') &&
              [change.source, change.target, ...(Array.isArray(change.sources) ? change.sources : [])]
                .some(value => slapsManagedFind_(stored, value))) {
            slapsLegacyAdminFail_('Manage this competition using its tournament controls.', 'fixture_conflict');
          }
          for (const { match_id, changes } of plan.matchUpdates) {
            if (!Object.keys(changes).some(field => SLAPS_LEGACY_ADMIN_FIELDS.includes(field))) continue;
            const row = matchRows.find(item => Number(item.match_id) === match_id);
            slapsManagedTournamentCorrection_(workbook, matchRows, match_id, { ...row, ...changes });
          }
          for (const id of plan.removedMatchIds) slapsManagedTournamentCorrection_(workbook, matchRows, id, null);
        }
        const confirmation = slapsLegacyAdminDigest(JSON.stringify([request.token, request.change, matches.rows,
          ratings.rows, [...catalogue.entries.values()]]));
        const matchCount = plan.matchCount ?? (plan.matchUpdates.length + plan.removedMatchIds.length);
        if (request.action === 'admin_manage_preview') {
          return { confirmation, message: plan.message, matchCount, ratingsChanged: plan.ratingsChanged,
            removedMatchIds: plan.removedMatchIds, ratingChanges: plan.ratingChanges, affectedMatches: plan.affectedMatches,
            preservedElo: plan.preservedElo };
        }
        slapsLegacyAdminConfirm_(request.confirmation, confirmation);
        slapsLegacyAdminCommit_(workbook, matches, ratings, plan, catalogue);
        return { matchCount, ratingsChanged: plan.ratingsChanged };
      }
      const matchId = Number(request.match_id);
      const original = matchRows.find(row => Number(row.match_id) === matchId);
      if (!Number.isSafeInteger(matchId) || matchId < 1 || !original) {
        slapsLegacyAdminFail_('This result could not be found.', 'not_found');
      }
      const patch = request.remove === true ? null : slapsLegacyAdminPatch_(request.changes, original);
      if (patch?.date) patch.played_date = patch.date;
      const catalogue = slapsLegacyCatalogue_(workbook);
      if (patch && slapsMatchIdentitiesEnabled_(workbook) && ['player1', 'player2', 'winner'].some(field => field in patch)) {
        const changed = { ...original, ...patch };
        for (const field of ['player1', 'player2', 'winner']) if (field in patch) changed[field + '_id'] = '';
        const identities = slapsIdentityMatchFields_(changed, slapsIdentityIndex_(catalogue));
        if (identities.identity_review) slapsLegacyAdminFail_('Use existing player profiles to correct the result.', 'invalid_request');
        Object.assign(patch, identities);
      }
      if (patch?.competition_name !== undefined && original.competition_id && !original.competition_id.startsWith('event-')) {
        patch.competition_id = patch.competition_name;
      }
      if (typeof slapsManagedTournamentCorrection_ === 'function') {
        slapsManagedTournamentCorrection_(workbook, matchRows, matchId, patch ? { ...original, ...patch } : null);
      }
      const plan = slapsPlanIdentityElo_({ matches: matchRows, ratings: ratings.rows, matchId,
        replacement: patch ? { ...original, ...patch } : null,
        playedOrder: true });
      const confirmation = slapsLegacyAdminDigest(JSON.stringify([request.token, matchId, patch, matches.rows, ratings.rows]));
      const preview = { confirmation, ratingsChanged: plan.ratings.length, ratingChanges: plan.ratings,
        affectedMatches: plan.matchUpdates.map(row => slapsLegacyMatchForPreview_(matchRows.find(match => Number(match.match_id) === row.match_id))),
        message: plan.changesElo ? 'This correction was verified against the saved Elo history.' : 'This change keeps the saved Elo.' };
      if (request.action === 'admin_preview') return preview;
      slapsLegacyAdminConfirm_(request.confirmation, confirmation);
      slapsLegacyAdminSaveResult_(workbook, matches, ratings, matchId, patch, plan, catalogue);
      return { match_id: matchId };
    });
    return slapsLegacyAdminJson_({ ok: true, ...result });
  } catch (error) {
    const code = error.slapsCode;
    if (!code) console.error('Admin request failed', error);
    return slapsLegacyAdminJson_({ ok: false, code: code === 'unauthorised' ? 'unauthorized' : code || 'unavailable',
      error: code ? error.message : 'The Slaps results service could not complete the request.' });
  }
}

function slapsLegacyAdminConfirm_(submitted, expected) {
  if (submitted !== expected) {
    slapsLegacyAdminFail_('The results changed since the preview. Preview the change again.', 'stale_preview');
  }
}

function slapsLegacyAdminTable_(workbook, title, key, includeLegacyRequests = false) {
  const sheet = workbook.getSheetByName(title);
  if (!sheet) throw new Error('Missing sheet: ' + title);
  const [headers, ...values] = sheet.getDataRange().getValues();
  const columns = new Map(headers.flatMap((name, index) => name ? [[String(name).trim(), index]] : []));
  if (!columns.has(key)) throw new Error('Missing column: ' + key);
  const rows = [];
  const locations = new Map();
  const requestIds = new Map();
  const requestColumn = includeLegacyRequests
    ? columns.get('request_id') ?? (headers.length > 23 && !headers[23] ? 23 : -1) : -1;
  for (const [index, cells] of values.entries()) {
    const id = cells[columns.get(key)];
    if (id === '') continue;
    const row = Object.fromEntries(Array.from(columns, ([name, column]) => [name, cells[column]]));
    const lookup = key === 'match_id' ? Number(id) : slapsLegacyEloKey(id);
    locations.set(lookup, { index: index + 1, row });
    rows.push(row);
    const requestId = cells[requestColumn];
    if (typeof requestId === 'string' && requestId) {
      requestIds.set(requestId, requestIds.has(requestId) ? null : row);
    }
  }
  return { sheet, columns, locations, rows, requestIds };
}

function slapsLegacyAdminDate_(value, timezone) {
  return value instanceof Date ? Utilities.formatDate(value, timezone, 'yyyy-MM-dd') : value;
}

function slapsLegacyAdminPatch_(changes, original) {
  if (!changes || typeof changes !== 'object' || Array.isArray(changes)) {
    slapsLegacyAdminFail_('Enter a match correction.', 'invalid_request');
  }
  const patch = {};
  for (const name of SLAPS_LEGACY_ADMIN_FIELDS) {
    if (!Object.prototype.hasOwnProperty.call(changes, name)) continue;
    const value = changes[name];
    if (name === 'date') {
      const time = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? Date.parse(value) : NaN;
      if (!Number.isFinite(time) || new Date(time).toISOString().slice(0, 10) !== value) {
        slapsLegacyAdminFail_('Enter a valid played date.', 'invalid_request');
      }
      patch[name] = value;
    } else if (name === 'stage') {
      if (value !== '' && !SLAPS_LEGACY_MATCH_STAGES.includes(value)) {
        slapsLegacyAdminFail_('Choose a valid tournament stage.', 'invalid_request');
      }
      patch[name] = value;
    } else if (SLAPS_LEGACY_ADMIN_STATS.includes(name)) {
      if (value !== '' && (!Number.isSafeInteger(value) || value < 0 || value > 10000)) {
        slapsLegacyAdminFail_('Enter whole numbers from 0 to 10000 for match statistics.', 'invalid_request');
      }
      patch[name] = value;
    } else {
      if (typeof value !== 'string' || value.length > 180 || /[\u0000-\u001f\u007f]/.test(value)) {
        slapsLegacyAdminFail_('Enter valid match text.', 'invalid_request');
      }
      patch[name] = value.trim();
    }
    if (patch[name] === original[name] || (patch[name] === '' && original[name] == null)) delete patch[name];
  }
  if (!Object.keys(patch).length) slapsLegacyAdminFail_('Change at least one match field.', 'invalid_request');

  if (['player1', 'player2', 'winner'].some(name => name in patch)) {
    const row = { ...original, ...patch };
    const [first, second, winner] = [row.player1, row.player2, row.winner].map(slapsLegacyEloKey);
    if (!first || !second || first === second || ![first, second].includes(winner)) {
      slapsLegacyAdminFail_('Use two different players and select the winner.', 'invalid_request');
    }
  }
  return patch;
}

function slapsLegacyAdminCell_(value) {
  if (value === '' || value == null) return {};
  const type = typeof value;
  if (type === 'boolean') return { userEnteredValue: { boolValue: value } };
  if (type === 'number') return { userEnteredValue: { numberValue: value } };
  return { userEnteredValue: { stringValue: String(value) } };
}

function slapsLegacyAdminSaveResult_(workbook, matches, ratings, matchId, patch, plan, catalogue) {
  const matchUpdates = [...plan.matchUpdates];
  if (patch) {
    const original = matches.locations.get(matchId).row;
    const updated = Object.fromEntries(Object.keys(patch).map(name => [name, plan.match[name]]));
    for (const [name, value] of Object.entries(plan.match)) {
      if (/^p[12]_elo_/.test(name) && value !== original[name]) updated[name] = value;
    }
    matchUpdates.unshift({ match_id: matchId, changes: updated });
  }
  slapsLegacyAdminCommit_(workbook, matches, ratings, { operation: patch ? 'edit' : 'delete', matchUpdates,
    ratingUpdates: plan.ratings, removedMatchIds: patch ? [] : [matchId] }, catalogue);
}

function slapsLegacyAdminCommit_(workbook, matches, ratings, plan, catalogue) {
  if (typeof Sheets === 'undefined') slapsLegacyAdminFail_('The Sheets write service has not been enabled.', 'unavailable');
  const requests = [];
  const matchSheetId = matches.sheet.getSheetId();
  const ratingSheetId = ratings.sheet.getSheetId();
  const archive = workbook.getSheetByName(SLAPS_LEGACY_ADMIN_ARCHIVE);
  const existingIds = new Set(workbook.getSheets().map(sheet => sheet.getSheetId()));
  function ensureSheet(sheet, title) {
    if (sheet) return sheet.getSheetId();
    let id = 1;
    while (existingIds.has(id)) id++;
    existingIds.add(id);
    requests.push({ addSheet: { properties: { sheetId: id, title, hidden: true } } });
    return id;
  }
  const archiveId = plan.receipt ? null : ensureSheet(archive, SLAPS_LEGACY_ADMIN_ARCHIVE);
  const recordId = Utilities.getUuid();
  const recordedAt = new Date().toISOString();
  const snapshotRows = archive ? [] : [['change_id', 'recorded_at', 'operation', 'record', 'id', 'previous_values']];
  const audit = (record, id, values) => {
    if (archiveId !== null) snapshotRows.push([recordId, recordedAt, plan.operation, record, String(id), JSON.stringify(values)]);
  };
  const matchSnapshot = row => Object.fromEntries(Object.entries(row).filter(([name]) =>
    ['match_id', 'match_type', 'elo_applied', 'played_date', ...SLAPS_LEGACY_ADMIN_FIELDS,
      ...SLAPS_MATCH_IDENTITY_COLUMNS].includes(name) || /^p[12]_elo_/.test(name)));
  const writeCell = (sheetId, rowIndex, columnIndex, value, fields = 'userEnteredValue') => {
    requests.push({ updateCells: { start: { sheetId, rowIndex, columnIndex }, rows: [{ values: [value] }], fields } });
  };
  const append = (sheetId, rows) => {
    if (rows.length) requests.push({ appendCells: { sheetId,
      rows: rows.map(values => ({ values: values.map(slapsLegacyAdminCell_) })), fields: 'userEnteredValue' } });
  };
  const removeRows = (sheetId, indices) => {
    for (const rowIndex of indices.sort((a, b) => b - a)) {
      requests.push({ deleteDimension: { range: { sheetId, dimension: 'ROWS', startIndex: rowIndex, endIndex: rowIndex + 1 } } });
    }
  };
  let matchWidth = matches.sheet.getMaxColumns();
  function matchColumn(name) {
    if (!matches.columns.has(name)) {
      const index = { stage: 24, played_date: 25,
        ...Object.fromEntries(SLAPS_MATCH_IDENTITY_COLUMNS.map((field, i) => [field, 26 + i])) }[name];
      if (index === undefined || [...matches.columns.values()].includes(index)) throw new Error('Missing match column: ' + name);
      if (index >= matchWidth) {
        requests.push({ appendDimension: { sheetId: matchSheetId, dimension: 'COLUMNS', length: index + 1 - matchWidth } });
        matchWidth = index + 1;
      }
      writeCell(matchSheetId, 0, index, slapsLegacyAdminCell_(name));
      matches.columns.set(name, index);
    }
    return matches.columns.get(name);
  }
  const matchCell = (name, value) => name === 'date'
    ? { ...slapsLegacyAdminCell_((Date.parse(value) - Date.UTC(1899, 11, 30)) / 86400000),
      userEnteredFormat: { numberFormat: { type: 'DATE', pattern: 'yyyy-mm-dd' } } }
    : slapsLegacyAdminCell_(value);
  function writeMatch(location, fields) {
    for (const [name, value] of Object.entries(fields)) {
      writeCell(matchSheetId, location.index, matchColumn(name), matchCell(name, value),
        name === 'date' ? 'userEnteredValue,userEnteredFormat.numberFormat' : 'userEnteredValue');
    }
  }
  const activeIdentities = slapsMatchIdentitiesEnabled_(workbook);
  let identities;
  if (activeIdentities && catalogue && !plan.identitySchema) {
    const entries = new Map(catalogue.entries);
    for (const change of plan.catalogueChanges || []) {
      if (change.row) entries.set(change.key, { row: change.row });
      else entries.delete(change.key);
    }
    identities = slapsIdentityIndex_({ entries });
  }
  function ratingColumn(name) {
    if (!ratings.columns.has(name)) {
      if (name !== 'player_id') throw new Error('Missing rating column: ' + name);
      const index = ratings.sheet.getLastColumn();
      if (index >= ratings.sheet.getMaxColumns()) {
        requests.push({ appendDimension: { sheetId: ratingSheetId, dimension: 'COLUMNS', length: 1 } });
      }
      writeCell(ratingSheetId, 0, index, slapsLegacyAdminCell_(name));
      ratings.columns.set(name, index);
    }
    return ratings.columns.get(name);
  }
  if (plan.identitySchema) {
    for (const name of SLAPS_MATCH_IDENTITY_COLUMNS) matchColumn(name);
    ratingColumn('player_id');
  }
  if (plan.matchInsert) {
    const values = Array(matches.sheet.getLastColumn()).fill({});
    for (const [name, value] of Object.entries(plan.matchInsert)) values[matchColumn(name)] = matchCell(name, value);
    requests.push({ appendCells: { sheetId: matchSheetId, rows: [{ values: Array.from(values, cell => cell || {}) }],
      fields: 'userEnteredValue,userEnteredFormat.numberFormat' } });
  }
  for (const update of plan.matchUpdates) {
    const location = matches.locations.get(Number(update.match_id));
    audit('match', update.match_id, matchSnapshot(location.row));
    const fields = { ...update.changes };
    if (identities && !('winner_id' in fields) && ['player1', 'player2', 'winner'].some(field => field in fields)) {
      const row = { ...location.row, ...fields };
      for (const field of ['player1', 'player2', 'winner']) if (field in fields) row[field + '_id'] = '';
      Object.assign(fields, slapsIdentityMatchFields_(row, identities));
    }
    writeMatch(location, fields);
  }
  const newRatings = [];
  const deletedRatings = [];
  for (const update of plan.ratingUpdates) {
    const location = ratings.locations.get(slapsLegacyEloKey(update.player_name));
    audit('rating', update.player_name, location ? Object.fromEntries(['player_name', 'elo', 'games_played', 'flag', 'player_id']
      .map(name => [name, location.row[name]])) : null);
    if (!update.after) {
      if (!location) throw new Error('No rating row to remove.');
      deletedRatings.push(location.index);
    } else {
      const player = identities?.byName(update.after.player_name || update.player_name);
      const id = update.player_id || player?.player_id;
      const after = { ...update.after, ...(id ? { player_id: id } : {}) };
      for (const name of Object.keys(after)) ratingColumn(name);
      if (location) {
        for (const [name, value] of Object.entries(after)) {
          writeCell(ratingSheetId, location.index, ratingColumn(name), slapsLegacyAdminCell_(value));
        }
        continue;
      }
      const row = { player_name: update.player_name, flag: activeIdentities ? '' : '🇬🇧', ...after };
      const values = Array(ratings.sheet.getLastColumn()).fill('');
      for (const [name, column] of ratings.columns) values[column] = row[name];
      newRatings.push(values);
    }
  }
  removeRows(ratingSheetId, deletedRatings);
  append(ratingSheetId, newRatings);
  if (plan.catalogueChanges?.length) {
    const directoryId = ensureSheet(catalogue.sheet, SLAPS_LEGACY_CATALOGUE);
    const inserted = catalogue.sheet ? [] : [SLAPS_LEGACY_CATALOGUE_COLUMNS];
    const removed = [];
    for (const change of plan.catalogueChanges) {
      const previous = catalogue.entries.get(change.key);
      audit('directory', change.key, previous?.row || null);
      if (!change.row) removed.push(previous.index);
      else {
        const { kind, name, nationality, aliases } = change.row;
        const settings = kind === 'player' ? slapsLegacyPlayerSettings_(change.row) : slapsLegacyCompetitionSettings_(change.row);
        const values = [kind, name, nationality, JSON.stringify(Object.keys(settings).length ? { aliases, ...settings } : aliases)];
        if (previous) values.forEach((value, column) => writeCell(directoryId, previous.index, column, slapsLegacyAdminCell_(value)));
        else inserted.push(values);
      }
    }
    removeRows(directoryId, removed);
    append(directoryId, inserted);
  }
  if (plan.removedMatchIds.length) {
    const removed = [];
    for (const matchId of plan.removedMatchIds) {
      const location = matches.locations.get(Number(matchId));
      audit('match', matchId, matchSnapshot(location.row));
      removed.push(location.index);
    }
    removeRows(matchSheetId, removed);
    // Reserve deleted IDs so old links can never point to a different result.
    const properties = PropertiesService.getScriptProperties();
    const highestRemoved = Math.max(...plan.removedMatchIds);
    if (highestRemoved > slapsLegacyLastAssignedMatchId()) properties.setProperty(SLAPS_LEGACY_ADMIN_MATCH_ID, String(highestRemoved));
  }
  if (archiveId !== null) append(archiveId, snapshotRows);
  if (plan.receipt) {
    const journalId = ensureSheet(plan.receipt.sheet, SLAPS_LEGACY_SUBMISSION_SHEET);
    append(journalId, [...(plan.receipt.sheet ? [] : [SLAPS_LEGACY_SUBMISSION_HEADERS]), plan.receipt.values]);
  }
  if (Array.isArray(plan.fixtureRequests)) requests.push(...plan.fixtureRequests);
  Sheets.Spreadsheets.batchUpdate({ requests }, workbook.getId());
}
