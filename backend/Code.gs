// Apps Script storage for staging and production, each with its own state sheet.
const SLAPS_STATE_LAYOUTS = {
  staging: { sheet: 'Slaps staging state', marker: 'slaps-staging-v1', property: 'SLAPS_STAGING_SPREADSHEET_ID' },
  production: { sheet: 'Slaps production state', marker: 'slaps-production-v1', property: 'SLAPS_PRODUCTION_SPREADSHEET_ID' }
};
const SLAPS_POST_ACTIONS_WHILE_PAUSED = new Set(['admin_login', 'admin_logout', 'admin_state',
  'admin_preview_match', 'admin_preview_competition_merge', 'admin_preview_player_merge']);

function slapsSettings_() {
  const properties = PropertiesService.getScriptProperties();
  const environment = properties.getProperty('SLAPS_ENV');
  if (environment !== 'staging' && environment !== 'production') {
    throw new Error('Set SLAPS_ENV to staging or production.');
  }
  const layout = SLAPS_STATE_LAYOUTS[environment];
  const id = (properties.getProperty(layout.property) || '').trim();
  if (!/^[A-Za-z0-9_-]+$/.test(id)) throw new Error('Set ' + layout.property + ' to the destination spreadsheet ID.');
  const legacyId = (properties.getProperty('SLAPS_LEGACY_SPREADSHEET_ID') || '').trim();
  const inLegacyBook = (properties.getProperty('SLAPS_PRODUCTION_IN_LEGACY_BOOK') || '').trim() === 'true';
  if (inLegacyBook && environment !== 'production') throw new Error('The legacy spreadsheet option requires production mode.');
  if (environment === 'production') {
    if (!/^[A-Za-z0-9_-]+$/.test(legacyId)) throw new Error('Set SLAPS_LEGACY_SPREADSHEET_ID to the legacy spreadsheet ID.');
    if (inLegacyBook) {
      if (id !== legacyId) throw new Error('Set both production and legacy spreadsheet IDs to the existing match spreadsheet.');
      if (id === (properties.getProperty(SLAPS_STATE_LAYOUTS.staging.property) || '').trim()) {
        throw new Error('Use a separate spreadsheet for staging.');
      }
    } else if (id === legacyId) throw new Error('Use different spreadsheets for the legacy source and production destination.');
  }
  return { environment, layout, id, legacyId, inLegacyBook, verifier: properties.getProperty('SLAPS_ADMIN_VERIFIER'),
    timezone: properties.getProperty('SLAPS_TIMEZONE') || Session.getScriptTimeZone() };
}

function slapsHash_(value) {
  return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, value, Utilities.Charset.UTF_8)
    .map(byte => ('0' + (byte & 255).toString(16)).slice(-2)).join('');
}

function slapsPasswordMatches_(password, verifier) {
  if (!verifier || !/^[a-f0-9]{32,128}:[a-f0-9]{64}$/.test(verifier)) return false;
  const [salt, expected] = verifier.split(':');
  const actual = slapsHash_(salt + ':' + password);
  let difference = 0;
  for (let index = 0; index < actual.length; index++) {
    difference |= actual.charCodeAt(index) ^ expected.charCodeAt(index);
  }
  return difference === 0;
}

function slapsSpreadsheet_(settings) {
  const spreadsheet = SpreadsheetApp.openById(settings.id);
  const legacyMatches = spreadsheet.getSheetByName('matches');
  if (settings.inLegacyBook) {
    if (!legacyMatches) throw new Error('The selected spreadsheet must contain the existing matches tab.');
  } else if (legacyMatches || spreadsheet.getSheetByName('ratings')) {
    throw new Error('Use a separate destination spreadsheet without legacy matches or ratings tabs.');
  }
  const other = settings.environment === 'production' ? SLAPS_STATE_LAYOUTS.staging : SLAPS_STATE_LAYOUTS.production;
  if (spreadsheet.getSheetByName(other.sheet)) throw new Error('Use a separate spreadsheet for each environment.');
  return spreadsheet;
}

function slapsStateRows_(state) {
  const encoded = JSON.stringify(state);
  const values = [];
  for (let start = 0; start < encoded.length;) {
    let end = Math.min(start + 35000, encoded.length);
    const previous = encoded.charCodeAt(end - 1);
    if (end < encoded.length && previous >= 0xd800 && previous <= 0xdbff) end--;
    values.push('J:' + encoded.slice(start, end));
    start = end;
  }
  return values;
}

function slapsUpdateRows_(sheetId, start, values, height = values.length) {
  return { updateCells: {
    range: { sheetId, startRowIndex: start, endRowIndex: start + height, startColumnIndex: 0, endColumnIndex: 1 },
    rows: values.map(value => ({ values: [{ userEnteredValue: { stringValue: value } }] })),
    fields: 'userEnteredValue'
  } };
}

function slapsStore_(settings, invalidate) {
  slapsSpreadsheet_(settings);
  const range = "'" + settings.layout.sheet.replace(/'/g, "''") + "'!A:A";
  let loaded;
  function load() {
    // Read cells and grid size together and use the same API as writes.
    const response = Sheets.Spreadsheets.get(settings.id, { ranges: [range],
      fields: 'sheets(properties(sheetId,title,gridProperties(rowCount)),data(rowData(values(effectiveValue))))' });
    const sheet = response.sheets?.find(tab => tab.properties?.title === settings.layout.sheet);
    const rowCount = sheet?.properties?.gridProperties?.rowCount;
    if (!rowCount) throw new Error('Initialise the ' + settings.environment + ' state first.');
    const rows = (sheet.data?.[0]?.rowData || []).map(row => {
      const cell = row?.values?.[0]?.effectiveValue;
      return cell?.stringValue ?? cell;
    });
    while (rows.length && !rows[rows.length - 1]) rows.pop();
    return { sheetId: sheet.properties.sheetId, rowCount, rows };
  }
  return {
    read() {
      loaded = load();
      const [header, ...rows] = loaded.rows;
      if (header !== settings.layout.marker || !rows.length) throw new Error('The state marker is missing.');
      return JSON.parse(rows.filter(Boolean).map(value => {
        if (typeof value !== 'string' || !value.startsWith('J:')) throw new Error('The state data is invalid.');
        return value.slice(2);
      }).join(''));
    },
    write(state, dataChanged = true) {
      const values = slapsStateRows_(state);
      const { sheetId, rowCount, rows } = loaded || load();
      const height = Math.max(values.length, rows.length - 1);
      const extraRows = height + 1 - rowCount;
      const requests = [];
      if (extraRows > 0) requests.push({ appendDimension: { sheetId, dimension: 'ROWS', length: extraRows } });
      requests.push(slapsUpdateRows_(sheetId, 1, values, height));
      if (dataChanged && invalidate) invalidate();
      // Atomic Google Sheets batch; one lock encloses the read, validation and
      // write. Explicit string values preserve data as text in the sheet.
      Sheets.Spreadsheets.batchUpdate({ requests }, settings.id);
      loaded = { sheetId, rowCount: rowCount + Math.max(0, extraRows), rows: [settings.layout.marker, ...values] };
    }
  };
}

function slapsClock_(settings) {
  return { now: () => Date.now(), today: () => Utilities.formatDate(new Date(), settings.timezone, 'yyyy-MM-dd'),
    token: () => Utilities.getUuid() + Utilities.getUuid(), hash: slapsHash_, ratePublicResults: true,
    adminConfigured: /^[a-f0-9]{32,128}:[a-f0-9]{64}$/.test(settings.verifier || ''),
    verifyPassword: password => slapsPasswordMatches_(password, settings.verifier) };
}

function slapsJson_(data) {
  return ContentService.createTextOutput(JSON.stringify(data)).setMimeType(ContentService.MimeType.JSON);
}

function slapsLocked_(run) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) return { success: false, error: 'Please retry shortly.', code: 'busy' };
  try {
    return run();
  } finally {
    lock.releaseLock();
  }
}

function slapsCache_(settings, today) {
  const prefix = 'slaps:' + slapsHash_(settings.id).slice(0, 20) + ':' + today + ':';
  const cache = CacheService.getScriptCache();
  const actions = ['ratings', 'rookie_rankings', 'events', 'recent_matches'];
  return { key: action => actions.includes(action) ? prefix + action : null, cache,
    invalidate: () => cache.removeAll(actions.map(action => prefix + action)) };
}

function slapsReleaseStatus_(settings, clock) {
  const status = { success: true, environment: settings.environment, state_ready: false,
    admin_configured: clock.adminConfigured, writes_paused: slapsWritesPaused_(settings),
    elo_mode: null, through: null, checkpoint: null, match_count: 0, rating_count: 0 };
  try {
    const state = slapsStore_(settings).read();
    if (!Array.isArray(state.matches) || !Array.isArray(state.players) || !state.ratings ||
        typeof state.ratings !== 'object' || Array.isArray(state.ratings)) return status;
    const dateOrNull = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : null;
    const eloMode = state.release_import?.elo_mode ?? 'checkpoint';
    const day = state.baseline?.through;
    const checkpoint = dateOrNull(day);
    const through = dateOrNull(state.release_import?.through ?? day);
    const matchCount = state.matches.filter(row => !row.status || row.status === 'accepted').length;
    const ratingCount = Object.keys(state.ratings).length;
    const validOrigin = eloMode === 'replay' ? day == null : eloMode === 'checkpoint' && through === checkpoint;
    const productionReady = state.baseline?.verified === true && validOrigin && Boolean(through) && matchCount > 0 && ratingCount > 0;
    return { ...status, state_ready: settings.environment === 'staging' || productionReady,
      elo_mode: ['checkpoint', 'replay'].includes(eloMode) ? eloMode : null,
      through, checkpoint, match_count: matchCount, rating_count: ratingCount };
  } catch {
    return status;
  }
}

function slapsWritesPaused_(settings) {
  return settings.environment === 'production' &&
    (PropertiesService.getScriptProperties().getProperty('SLAPS_PAUSE_WRITES') || '').trim() === 'true';
}

function doGet(request) {
  try {
    const query = request.parameter || {};
    const action = query.action || '';
    const settings = slapsSettings_();
    const clock = slapsClock_(settings);
    if (action === 'release_status') return slapsJson_(slapsLocked_(() => slapsReleaseStatus_(settings, clock)));
    const { key, cache } = slapsCache_(settings, clock.today());
    const cacheRecent = action !== 'recent_matches' || (!query.player && !query.competition && Number(query.limit || 10) <= 20);
    const cacheKey = !query.includeInactive && cacheRecent ? key(action) : null;
    let data;
    if (cacheKey) {
      const cached = cache.get(cacheKey);
      data = cached ? JSON.parse(cached) : slapsLocked_(() => {
        const refreshed = cache.get(cacheKey);
        if (refreshed) return JSON.parse(refreshed);
        const service = createSlapsService(slapsStore_(settings), clock);
        const result = service.get(action, action === 'recent_matches' ? { limit: 20 } : {});
        const encoded = JSON.stringify(result);
        if (encoded.length < 24000) cache.put(cacheKey, encoded, 120);
        return result;
      });
      if (Array.isArray(data)) {
        const limit = Number(query.limit);
        if (Number.isInteger(limit) && limit >= 1) data = data.slice(0, Math.min(500, limit));
        else if (action === 'recent_matches') data = data.slice(0, 10);
      }
    } else {
      data = createSlapsService(slapsStore_(settings), clock).get(action, query);
    }
    if (data && typeof data.csv === 'string') {
      return ContentService.createTextOutput(data.csv).setMimeType(ContentService.MimeType.CSV).downloadAsFile(data.filename);
    }
    return slapsJson_(data);
  } catch (error) {
    return slapsJson_({ success: false, error: 'The service could not load data.', code: 'unavailable' });
  }
}

function doPost(request) {
  try {
    const query = request.parameter || {};
    if (!query.action || !query.payload || query.payload.length > 16000) {
      return slapsJson_({ success: false, error: 'Invalid request.', code: 'invalid_request' });
    }
    let payload;
    try { payload = JSON.parse(query.payload); }
    catch (error) { return slapsJson_({ success: false, error: 'Invalid JSON.', code: 'invalid_request' }); }
    const settings = slapsSettings_();
    const clock = slapsClock_(settings);
    if (settings.environment === 'production' && !clock.adminConfigured) {
      return slapsJson_({ success: false, error: 'Production admin access has not been configured.', code: 'admin_unconfigured' });
    }
    const { invalidate } = slapsCache_(settings, clock.today());
    return slapsJson_(slapsLocked_(() => {
      if (slapsWritesPaused_(settings) && !SLAPS_POST_ACTIONS_WHILE_PAUSED.has(query.action)) {
        return { success: false, error: 'New results and admin changes are paused.', code: 'writes_paused' };
      }
      return createSlapsService(slapsStore_(settings, invalidate), clock).post(query.action, payload);
    }));
  } catch (error) {
    return slapsJson_({ success: false, error: 'Confirmation is unavailable. Retry the same request.', code: 'unavailable' });
  }
}

function initialiseSlapsStaging() {
  const settings = slapsSettings_();
  if (settings.environment !== 'staging') throw new Error('Use importSlapsProduction to initialise production.');
  return slapsLocked_(() => {
    const spreadsheet = slapsSpreadsheet_(settings);
    if (spreadsheet.getSheetByName(settings.layout.sheet)) throw new Error('Staging is already initialised.');
    const sheet = spreadsheet.insertSheet(settings.layout.sheet);
    sheet.getRange(1, 1, 2, 1).setValues([[settings.layout.marker], ['J:' + JSON.stringify(createSlapsState())]]);
    SpreadsheetApp.flush();
  });
}

function slapsLegacyTable_(spreadsheet, timezone, properties, kind, defaultTab = '') {
  const prefix = 'SLAPS_LEGACY_' + kind;
  const name = (properties.getProperty(prefix + '_TAB') || '').trim() || defaultTab;
  if (!name) return [];
  const sheet = spreadsheet.getSheetByName(name);
  if (!sheet) throw new Error('Legacy sheet tab "' + name + '" was not found. Check ' + prefix + '_TAB.');
  const header = Number(properties.getProperty(prefix + '_HEADER_ROW') || 1);
  const lastRow = sheet.getLastRow();
  const lastColumn = sheet.getLastColumn();
  if (!Number.isInteger(header) || header < 1 || header > lastRow || !lastColumn) {
    throw new Error('Set ' + prefix + '_HEADER_ROW to the row containing the headers.');
  }
  return sheet.getRange(header, 1, lastRow - header + 1, lastColumn).getValues().map(row => row.map(value =>
    value instanceof Date ? Utilities.formatDate(value, timezone, 'yyyy-MM-dd') : value));
}

function slapsProductionImportPlan_(settings, properties) {
  if (settings.environment !== 'production') throw new Error('Set SLAPS_ENV to production for the legacy import.');
  const eloMode = (properties.getProperty('SLAPS_IMPORT_ELO_MODE') || '').trim() || 'checkpoint';
  if (eloMode !== 'checkpoint' && eloMode !== 'replay') {
    throw new Error('Set SLAPS_IMPORT_ELO_MODE to checkpoint or replay.');
  }
  const destination = slapsSpreadsheet_(settings);
  if (destination.getSheetByName(settings.layout.sheet)) throw new Error('Production is already initialised.');
  const source = settings.inLegacyBook ? destination : SpreadsheetApp.openById(settings.legacyId);
  const timezone = source.getSpreadsheetTimeZone();
  const input = {
    elo_mode: eloMode,
    matches: slapsLegacyTable_(source, timezone, properties, 'MATCHES', 'matches'),
    ratings: eloMode === 'checkpoint' ? slapsLegacyTable_(source, timezone, properties, 'RATINGS', 'ratings') : [],
    players: slapsLegacyTable_(source, timezone, properties, 'PLAYERS'),
    events: slapsLegacyTable_(source, timezone, properties, 'EVENTS'),
    checkpoint_date: eloMode === 'checkpoint' ? (properties.getProperty('SLAPS_LEGACY_CHECKPOINT_DATE') || '').trim() : ''
  };
  const { state, summary } = slapsImportLegacy(input, {
    hash: slapsHash_, today: Utilities.formatDate(new Date(), timezone, 'yyyy-MM-dd')
  });
  const confirmation = slapsHash_(JSON.stringify([settings.legacyId, settings.id, input, state]));
  return { destination, state, summary, confirmation };
}

function previewSlapsProductionImport() {
  const settings = slapsSettings_();
  const properties = PropertiesService.getScriptProperties();
  const { summary, confirmation } = slapsProductionImportPlan_(settings, properties);
  const report = { success: true, summary, confirmation };
  console.log(JSON.stringify(report));
  return report;
}

function importSlapsProduction() {
  const settings = slapsSettings_();
  if (settings.environment !== 'production') throw new Error('Set SLAPS_ENV to production for the legacy import.');
  if (!slapsClock_(settings).adminConfigured) throw new Error('Set SLAPS_ADMIN_VERIFIER before importing production.');
  const properties = PropertiesService.getScriptProperties();
  const confirmation = (properties.getProperty('SLAPS_IMPORT_CONFIRMATION') || '').trim();
  if (!/^[a-f0-9]{64}$/.test(confirmation)) {
    throw new Error('Run previewSlapsProductionImport and copy its confirmation into SLAPS_IMPORT_CONFIRMATION.');
  }
  const result = slapsLocked_(() => {
    const plan = slapsProductionImportPlan_(settings, properties);
    if (confirmation !== plan.confirmation) {
      throw new Error('The import inputs changed since the preview. Preview the current snapshot and confirm it again.');
    }
    const existing = new Set(plan.destination.getSheets().map(sheet => sheet.getSheetId()));
    let sheetId = 0;
    while (existing.has(sheetId)) sheetId++;
    const rows = [settings.layout.marker, ...slapsStateRows_(plan.state)];
    // Create and populate the destination tab in a single atomic request.
    Sheets.Spreadsheets.batchUpdate({ requests: [
      { addSheet: { properties: { sheetId, title: settings.layout.sheet,
        gridProperties: { rowCount: Math.max(1000, rows.length), columnCount: 1 } } } },
      slapsUpdateRows_(sheetId, 0, rows)
    ] }, settings.id);
    return { success: true, summary: plan.summary };
  });
  console.log(JSON.stringify(result));
  return result;
}
