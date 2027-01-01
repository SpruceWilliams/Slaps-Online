// Bound Apps Script. Only these two new tabs may be created or written.
// The source tables and script properties stay unchanged.
const SLAPS_RANK_STORE = 'slaps_rank_history';
const SLAPS_RANK_INPUT = 'slaps_rank_events';
const SLAPS_RANK_SCHEMA = 1;
const SLAPS_RANK_HEADER = ['kind', 'day', 'event', 'data'];
const SLAPS_RANK_FIELDS = ['type', 'date', 'player', 'match_id', 'sequence', 'elo'];

function slapsRankSheetRows_(cells, field) {
  const [head, ...rows] = cells;
  if (!head?.includes(field)) throw Error('Missing ranking source column ' + field);
  return rows.filter(r => r[head.indexOf(field)] != null && r[head.indexOf(field)] !== '')
    .map(r => Object.fromEntries(head.map((h, i) => [String(h).trim(), r[i] ?? ''])));
}

function slapsRankDay_(value, legacy = false) {
  if (typeof value !== 'number') return String(value || '').slice(0, 10);
  // Workbook date-only serials without played_date use the same original
  // public day convention as legacy-sheet.js and the existing API.
  return new Date((Math.floor(value) - 25569 - Number(legacy)) * 86400000).toISOString().slice(0, 10);
}

function slapsRankSource_(data, today) {
  const matches = slapsRankSheetRows_(data.matches, 'match_id').map(row => ({
    match_id: row.match_id, player1: row.player1, player2: row.player2, winner: row.winner,
    date: row.played_date ? slapsRankDay_(row.played_date) : slapsRankDay_(row.date, true),
    elo_applied: row.elo_applied, stage: row.stage, competition_name: row.competition_name,
    status: row.status, played_at: row.played_at, sequence: row.sequence,
    p1_elo_before: row.p1_elo_before, p2_elo_before: row.p2_elo_before,
    p1_elo_after: row.p1_elo_after, p2_elo_after: row.p2_elo_after,
    p1_elo_delta: row.p1_elo_delta, p2_elo_delta: row.p2_elo_delta
  }));
  const ratings = slapsRankSheetRows_(data.ratings, 'player_name');
  const removed = data.removed ? slapsRankSheetRows_(data.removed, 'player_name') : [];
  const directory = slapsRankSheetRows_(data.slaps_directory, 'kind').filter(r => r.kind === 'player').map(r => {
    const info = JSON.parse(r.aliases || '[]');
    return { name: r.name, aliases: Array.isArray(info) ? info : info.aliases, archived: !!info.archived };
  });
  const controls = data[SLAPS_RANK_INPUT] ? slapsRankSheetRows_(data[SLAPS_RANK_INPUT], 'type').map(row =>
    ({ ...row, date: slapsRankDay_(row.date) })) : [];
  // Changes retain the old directory value. Walking backwards identifies
  // exactly which independent ratings were hidden by each profile link.
  const normalize = n => String(n).trim().toLowerCase().replace(/\s+/g, ' ');
  const standing = new Set(ratings.map(r => normalize(r.player_name)));
  const later = new Map(directory.map(p => [normalize(p.name), p.aliases]));
  const admin = [];
  for (const [when, op, record, id, prior] of (data.slaps_admin_history || []).slice().reverse()) {
    if (record !== 'directory' || !String(id).startsWith('player:')) continue;
    const old = JSON.parse(prior || 'null');
    const name = String(id).slice(7);
    if (op === 'player_archive') admin.push({ type: old?.archived ? 'restore' : 'exclude',
      date: slapsRankDay_(when), player: old?.name || name });
    if (op === 'player_link') for (const alias of later.get(name) || []) {
      if (standing.has(normalize(alias)) && !old?.aliases?.includes(alias)) {
        admin.push({ type: 'exclude', date: slapsRankDay_(when), player: alias });
      }
    }
    later.set(name, old?.aliases || []);
  }
  controls.push(...admin.reverse());
  return { today, matches, ratings, directory, controls, removed };
}

function slapsRankPack_(history, digest) {
  const { events, profiles, problems, ...meta } = history;
  const rows = [SLAPS_RANK_HEADER, ['version', history.as_of, digest, String(SLAPS_RANK_SCHEMA)]];
  function append(kind, day, cause, obj) {
    const json = JSON.stringify(obj);
    // Keep chunks below the Sheets cell size limit, including Unicode names.
    for (let offset = 0; offset < json.length; offset += 20000) {
      rows.push([offset ? 'continued' : kind, day, cause, json.slice(offset, offset + 20000)]);
    }
  }
  append('meta', history.as_of, '', meta);
  for (const p of profiles) append('player', p.best?.date || '', p.id, p);
  for (const e of events) append('update', e.date, e.cause, e);
  for (const p of problems) append('audit', p.date || '', p.kind, p);
  return rows;
}

function slapsRankUnpack_(rows) {
  if (!rows) return {};
  if (JSON.stringify(rows[0]) !== JSON.stringify(SLAPS_RANK_HEADER) || rows[1]?.[0] !== 'version') {
    throw Error('Unrecognised ranking history tab. No changes made.');
  }
  const history = { profiles: [], events: [], problems: [] };
  for (let i = 2; i < rows.length; i++) {
    const kind = rows[i][0];
    let json = rows[i][3];
    while (rows[i + 1]?.[0] === 'continued') json += rows[++i][3];
    const item = JSON.parse(json);
    if (kind === 'meta') Object.assign(history, item);
    else if (kind === 'player') history.profiles.push(item);
    else if (kind === 'update') history.events.push(item);
    else if (kind === 'audit') history.problems.push(item);
    else throw Error('Unrecognised ranking history record');
  }
  if (!history.registry || !history.orders) throw Error('Missing ranking history metadata');
  return history;
}

function slapsRankSave_(book, tabs, original, rows) {
  const requests = [];
  const ids = new Set([...tabs.values()].map(t => t.getSheetId()));
  function write(title, data, before = []) {
    const tab = tabs.get(title);
    let sheetId = tab?.getSheetId();
    if (!tab) {
      sheetId = 1;
      while (ids.has(sheetId)) sheetId++;
      ids.add(sheetId);
      requests.push({ addSheet: { properties: { sheetId, title, hidden: true,
        gridProperties: { rowCount: Math.max(1000, data.length), columnCount: data[0].length, frozenRowCount: 1 } } } });
    } else if (data.length > tab.getMaxRows()) {
      requests.push({ appendDimension: { sheetId, dimension: 'ROWS', length: data.length - tab.getMaxRows() } });
    }
    // Update only changed runs. A shorter rebuild clears the old suffix in
    // the same transaction, so a reader cannot see two versions combined.
    let start = -1;
    for (let i = 0; i <= data.length; i++) {
      const changed = i < data.length && JSON.stringify(data[i]) !== JSON.stringify(before[i]);
      if (changed && start === -1) start = i;
      if (!changed && start !== -1) {
        requests.push({ updateCells: { start: { sheetId, rowIndex: start, columnIndex: 0 },
          rows: data.slice(start, i).map(row => ({ values: row.map(value => ({
            userEnteredValue: { stringValue: String(value) }
          })) })), fields: 'userEnteredValue' } });
        start = -1;
      }
    }
    if (before.length > data.length) requests.push({ repeatCell: {
      range: { sheetId, startRowIndex: data.length, endRowIndex: before.length, endColumnIndex: data[0].length },
      cell: {}, fields: 'userEnteredValue'
    } });
  }
  if (!tabs.has(SLAPS_RANK_INPUT)) write(SLAPS_RANK_INPUT, [SLAPS_RANK_FIELDS]);
  write(SLAPS_RANK_STORE, rows, original);
  if (requests.length) Sheets.Spreadsheets.batchUpdate({ requests }, book.getId());
}

function slapsRankRefresh_(book, force = false) {
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const tabs = new Map(book.getSheets().map(s => [s.getName(), s]));
    const specs = { matches: '', ratings: 'A:D', removed: 'A:C', slaps_directory: 'A:D',
      slaps_admin_history: 'B:F', [SLAPS_RANK_INPUT]: 'A:F', [SLAPS_RANK_STORE]: 'A:D' };
    const titles = Object.keys(specs).filter(t => tabs.has(t));
    const response = Sheets.Spreadsheets.Values.batchGet(book.getId(), {
      ranges: titles.map(t => "'" + t + "'" + (specs[t] ? '!' + specs[t] : '')), valueRenderOption: 'UNFORMATTED_VALUE',
      dateTimeRenderOption: 'SERIAL_NUMBER'
    });
    const data = Object.fromEntries(titles.map((t, i) => [t, response.valueRanges[i].values || []]));
    if (data[SLAPS_RANK_INPUT] && JSON.stringify(data[SLAPS_RANK_INPUT][0]) !== JSON.stringify(SLAPS_RANK_FIELDS)) {
      throw Error('Unrecognised ranking events tab. No changes made.');
    }
    const previousRows = data[SLAPS_RANK_STORE];
    const previous = slapsRankUnpack_(previousRows);
    const today = Utilities.formatDate(new Date(), book.getSpreadsheetTimeZone(), 'yyyy-MM-dd');
    const source = slapsRankSource_(data, today);
    const digest = slapsLegacyAdminDigest(JSON.stringify([SLAPS_RANK_SCHEMA, source]));
    if (!force && previousRows?.[1]?.[2] === digest && tabs.has(SLAPS_RANK_INPUT)) return previous;
    source.digest = slapsLegacyAdminDigest;
    if (force || previousRows?.[1]?.[3] !== String(SLAPS_RANK_SCHEMA)) previous.proofs = [];
    const history = slapsBuildRankHistory_(source, previous);
    slapsRankSave_(book, tabs, previousRows, slapsRankPack_(history, digest));
    return history;
  } finally {
    lock.releaseLock();
  }
}

// Safe both as a clock trigger and as a manual refresh in the bound editor.
function refreshWorldRankings() {
  const history = slapsRankRefresh_(openWorkbook());
  console.log(JSON.stringify({ asOf: history.as_of, players: history.profiles.length,
    verified: history.profiles.filter(p => p.best).length, ranked: history.current.length,
    updates: history.events.length, discrepancies: history.problems.filter(p => p.kind === 'reconciliation').length }));
}

function slapsWorldHistoryResponse_(book) {
  const { as_of, profiles, events, current } = slapsRankRefresh_(book);
  return ContentService.createTextOutput(JSON.stringify({ as_of, profiles, events, current }))
    .setMimeType(ContentService.MimeType.JSON);
}
