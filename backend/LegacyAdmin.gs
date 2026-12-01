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
  return slapsLegacyAdminJson_({ ok: true, admin_configured: slapsLegacyAdminConfigured(), manage_details: true });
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
    if (!['admin_state', 'admin_preview', 'admin_apply', 'admin_manage_preview', 'admin_manage_apply'].includes(request.action)) {
      slapsLegacyAdminFail_('Invalid admin action.', 'invalid_request');
    }
    const result = slapsLegacyAdminLocked_(() => {
      slapsLegacyAdminRequire(request.token);
      const workbook = openWorkbook();
      const matches = slapsLegacyAdminTable_(workbook, 'matches', 'match_id');
      const ratings = slapsLegacyAdminTable_(workbook, 'ratings', 'player_name');
      const timezone = workbook.getSpreadsheetTimeZone();
      const matchRows = matches.rows.map(row => ({ ...row, date: slapsLegacyAdminDate_(row.date, timezone) }));
      if (request.action === 'admin_state') {
        const visible = ['match_id', 'match_type', 'elo_applied', ...SLAPS_LEGACY_ADMIN_FIELDS];
        const lists = slapsLegacyAdminLists_(matchRows, ratings.rows, slapsLegacyCatalogue_(workbook));
        return { ...lists, matches: matchRows.map(row => Object.fromEntries(visible.map(name => [name, row[name]]))) };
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
      const plan = slapsPlanLegacyEloChange({ matches: matchRows, ratings: ratings.rows, matchId, replacement: patch });
      const confirmation = slapsLegacyAdminDigest(JSON.stringify([request.token, matchId, patch, matches.rows, ratings.rows]));
      const preview = { confirmation, ratingsChanged: plan.ratings.length,
        message: plan.changesElo ? 'This correction was verified against the saved Elo history.' : 'This change keeps the saved Elo.' };
      if (request.action === 'admin_preview') return preview;
      slapsLegacyAdminConfirm_(request.confirmation, confirmation);
      slapsLegacyAdminSaveResult_(workbook, matches, ratings, matchId, patch, plan);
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

function slapsLegacyAdminTable_(workbook, title, key) {
  const sheet = workbook.getSheetByName(title);
  if (!sheet) throw new Error('Missing sheet: ' + title);
  const [headers, ...values] = sheet.getDataRange().getValues();
  const columns = new Map(headers.flatMap((name, index) => name ? [[String(name).trim(), index]] : []));
  if (!columns.has(key)) throw new Error('Missing column: ' + key);
  const rows = [];
  const locations = new Map();
  for (const [index, cells] of values.entries()) {
    const id = cells[columns.get(key)];
    if (id === '') continue;
    const row = Object.fromEntries(Array.from(columns, ([name, column]) => [name, cells[column]]));
    const lookup = key === 'match_id' ? Number(id) : slapsLegacyEloKey(id);
    locations.set(lookup, { index: index + 1, row });
    rows.push(row);
  }
  return { sheet, columns, locations, rows };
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
    } else if (SLAPS_LEGACY_ADMIN_STATS.includes(name)) {
      if (value !== '' && (!Number.isSafeInteger(value) || value < 0 || value > 9999)) {
        slapsLegacyAdminFail_('Enter whole numbers from 0 to 9999 for match statistics.', 'invalid_request');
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

function slapsLegacyAdminSaveResult_(workbook, matches, ratings, matchId, patch, plan) {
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
    ratingUpdates: plan.ratings, removedMatchIds: patch ? [] : [matchId] });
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
  const archiveId = ensureSheet(archive, SLAPS_LEGACY_ADMIN_ARCHIVE);
  const recordId = Utilities.getUuid();
  const recordedAt = new Date().toISOString();
  const snapshotRows = archive ? [] : [['change_id', 'recorded_at', 'operation', 'record', 'id', 'previous_values']];
  const audit = (record, id, values) => snapshotRows.push([recordId, recordedAt, plan.operation,
    record, String(id), JSON.stringify(values)]);
  const matchSnapshot = row => Object.fromEntries(Object.entries(row).filter(([name]) =>
    ['match_id', 'match_type', 'elo_applied', ...SLAPS_LEGACY_ADMIN_FIELDS].includes(name) || /^p[12]_elo_/.test(name)));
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
  function writeMatch(location, fields) {
    for (const [name, value] of Object.entries(fields)) {
      if (!matches.columns.has(name)) {
        if (name !== 'stage') throw new Error('Missing match column: ' + name);
        const index = matches.sheet.getLastColumn();
        if (index >= matches.sheet.getMaxColumns()) {
          requests.push({ appendDimension: { sheetId: matchSheetId, dimension: 'COLUMNS', length: 1 } });
        }
        writeCell(matchSheetId, 0, index, slapsLegacyAdminCell_(name));
        matches.columns.set(name, index);
      }
      const column = matches.columns.get(name);
      if (name === 'date') {
        const serial = (Date.parse(value) - Date.UTC(1899, 11, 30)) / 86400000;
        writeCell(matchSheetId, location.index, column, { ...slapsLegacyAdminCell_(serial),
          userEnteredFormat: { numberFormat: { type: 'DATE', pattern: 'yyyy-mm-dd' } } },
        'userEnteredValue,userEnteredFormat.numberFormat');
      } else writeCell(matchSheetId, location.index, column, slapsLegacyAdminCell_(value));
    }
  }
  for (const update of plan.matchUpdates) {
    const location = matches.locations.get(Number(update.match_id));
    audit('match', update.match_id, matchSnapshot(location.row));
    writeMatch(location, update.changes);
  }
  const newRatings = [];
  const deletedRatings = [];
  for (const update of plan.ratingUpdates) {
    const location = ratings.locations.get(slapsLegacyEloKey(update.player_name));
    audit('rating', update.player_name, location ? Object.fromEntries(['player_name', 'elo', 'games_played', 'flag']
      .map(name => [name, location.row[name]])) : null);
    if (!update.after) {
      if (!location) throw new Error('No rating row to remove.');
      deletedRatings.push(location.index);
    } else if (!location) {
      const row = { player_name: update.player_name, flag: '🇬🇧', ...update.after };
      const values = Array(ratings.sheet.getLastColumn()).fill('');
      for (const [name, column] of ratings.columns) values[column] = row[name];
      newRatings.push(values);
    } else {
      for (const [name, value] of Object.entries(update.after)) {
        if (!ratings.columns.has(name)) throw new Error('Missing rating column: ' + name);
        writeCell(ratingSheetId, location.index, ratings.columns.get(name), slapsLegacyAdminCell_(value));
      }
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
        const settings = slapsLegacyCompetitionSettings_(change.row);
        const values = [kind, name, nationality, JSON.stringify(settings.format ? { aliases, ...settings } : aliases)];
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
  append(archiveId, snapshotRows);
  Sheets.Spreadsheets.batchUpdate({ requests }, workbook.getId());
}
