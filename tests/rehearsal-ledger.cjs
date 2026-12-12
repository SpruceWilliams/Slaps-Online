const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const vm = require('node:vm');

const matchColumns = ('match_id date player1 player2 winner player1_games player2_games player1_slaps player2_slaps ' +
  'player1_yellow player1_red player2_yellow player2_red referee match_type competition_name elo_applied ' +
  'p1_elo_before p2_elo_before p1_elo_after p2_elo_after p1_elo_delta p2_elo_delta').split(' ').concat('', 'stage', 'played_date');
const sha = value => crypto.createHash('sha256').update(value).digest('hex');
const dash = value => value == null ? '' : value;
const values = ({ table }) => [table.cols.map(column => column.label), ...table.rows.map(row => row.c.map(cell => dash(cell?.v)))];
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const gviz = file => {
  const wrapped = fs.readFileSync(file, 'utf8');
  return JSON.parse(wrapped.slice(wrapped.indexOf('setResponse(') + 12, wrapped.lastIndexOf(')')));
};

function rehearsalLedger(snapshotDir) {
  const initial = snapshotDir ? {
    matches: [matchColumns, ...read(path.join(snapshotDir, 'matches.json')).map(row => matchColumns.map(field => dash(row[field])))],
    ratings: values(gviz(path.join(snapshotDir, 'ratings.gviz'))),
    slaps_directory: values(gviz(path.join(snapshotDir, 'slaps_directory.gviz')))
  } : {
    matches: [matchColumns],
    ratings: [['player_name', 'elo', 'games_played', 'flag']],
    slaps_directory: [['kind', 'name', 'nationality', 'aliases'],
      ['player', 'Alex Rivera', 'GB', '["Alex R."]'], ['player', 'Jo Silva', 'PT', '[]'], ['player', 'Kai Singh', 'IN', '[]'],
      ['competition', 'Rehearsal Open', '', '["Practice Open"]']]
  };
  let tables = new Map(Object.entries(initial).map(([title, rows], i) => [i + 1, { title, rows, columns: 26 }]));
  let commits = 0;
  const id = 'slaps-rehearsal-workbook';
  const settings = new Map([['SLAPS_MATCH_IDENTITIES_BOOK', id], ['SLAPS_MANAGED_TOURNAMENTS', 'true'],
    ['SLAPS_MANAGED_TOURNAMENT_BOOK', id], ['SLAPS_ADMIN_VERIFIER', `${'0'.repeat(32)}:${sha('0'.repeat(32) + ':test-only')}`]]);
  const properties = { getProperty: name => settings.get(name), setProperty: (name, value) => settings.set(name, value),
    getProperties: () => Object.fromEntries(settings) };

  function sheet(sheetId) {
    const table = () => tables.get(sheetId);
    const grid = () => structuredClone(table().rows);
    return { getSheetId: () => sheetId, getDataRange: () => ({ getValues: grid }),
      getRange: (row, column, height, width) => ({ getValues: () => grid().slice(row - 1, row - 1 + height)
        .map(value => value.slice(column - 1, column - 1 + width)) }),
      getLastColumn: () => Math.max(...table().rows.map(row => row.length)), getMaxColumns: () => table().columns };
  }
  const workbook = { getId: () => id, getSheets: () => [...tables.keys()].map(sheet),
    getSheetByName: title => [...tables].find(([, table]) => table.title === title)?.[0] &&
      sheet([...tables].find(([, table]) => table.title === title)[0]), getSpreadsheetTimeZone: () => 'UTC' };
  workbook.insertSheet = title => {
    const sheetId = Math.max(...tables.keys()) + 1;
    tables.set(sheetId, { title, rows: [], columns: 26 });
    return { ...sheet(sheetId), hideSheet() {}, getRange: () => ({ setValues: rows => { tables.get(sheetId).rows = rows; } }) };
  };

  function cells(row, useSerial) {
    return Array.from(row.values, cell => {
      const value = cell?.userEnteredValue;
      if (!value) return '';
      if (useSerial && cell.userEnteredFormat?.numberFormat?.type === 'DATE') {
        return new Date(Date.UTC(1899, 11, 30) + value.numberValue * 86400000);
      }
      return value.stringValue ?? value.numberValue ?? value.boolValue;
    });
  }

  function batchUpdate({ requests }, bookId) {
    if (bookId !== id) throw new Error('Unexpected rehearsal workbook.');
    const next = structuredClone(tables);
    for (const request of requests) {
      if (request.addSheet) {
        const { sheetId, title } = request.addSheet.properties;
        if (next.has(sheetId)) throw new Error('Duplicate sheet ID.');
        next.set(sheetId, { title, columns: 26, rows: [] });
      } else if (request.appendDimension) {
        const { sheetId, length } = request.appendDimension;
        next.get(sheetId).columns += length;
      } else if (request.updateCells) {
        const { start, rows } = request.updateCells;
        const table = next.get(start.sheetId);
        for (const [offset, row] of rows.entries()) {
          const target = table.rows[start.rowIndex + offset] ??= [];
          for (const [index, value] of cells(row, true).entries()) {
            if (start.columnIndex + index >= table.columns) throw new Error('Cell write outside sheet dimensions.');
            target[start.columnIndex + index] = value;
          }
        }
      } else if (request.appendCells) {
        const { sheetId, rows } = request.appendCells;
        next.get(sheetId).rows.push(...rows.map(row => cells(row, true)));
      } else if (request.deleteDimension) {
        const { sheetId, startIndex, endIndex } = request.deleteDimension.range;
        next.get(sheetId).rows.splice(startIndex, endIndex - startIndex);
      } else throw new Error('Unexpected Sheets write: ' + Object.keys(request));
    }
    tables = next;
    commits++;
  }

  let locked = false;
  const context = vm.createContext({ console, Date, PropertiesService: { getScriptProperties: () => properties },
    LockService: { getScriptLock: () => ({ tryLock: () => locked ? false : (locked = true), releaseLock: () => { locked = false; } }) },
    ContentService: { MimeType: { JSON: 'application/json' }, createTextOutput: value => ({
      setMimeType() { return this; }, value
    }) },
    Utilities: { getUuid: crypto.randomUUID, formatDate: date => date.toISOString().slice(0, 10),
      DigestAlgorithm: { SHA_256: 'sha256' }, Charset: { UTF_8: 'utf8' },
      computeDigest: (algorithm, input) => [...crypto.createHash(algorithm).update(input).digest()] },
    Sheets: { Spreadsheets: { batchUpdate, Values: { get: (bookId, range) => ({
      values: workbook.getSheetByName(range.split("'")[1]).getDataRange().getValues()
    }) } } },
    SpreadsheetApp: { openById: () => workbook, flush() {} }
  });
  const backend = path.join(__dirname, '..', 'backend');
  for (const file of fs.readdirSync(backend).filter(file => file.endsWith('.gs'))) {
    vm.runInContext(fs.readFileSync(path.join(backend, file), 'utf8'), context, { filename: file });
  }

  function rows(tab) {
    const grid = workbook.getSheetByName(tab)?.getDataRange().getValues() || [[]];
    return grid.slice(1).map(row => Object.fromEntries(grid[0].flatMap((field, i) => field ? [[field, dash(row[i])]] : [])));
  }
  const unpack = output => JSON.parse(output.value);
  const admin = request => unpack(context.slapsLegacyAdminPost({ parameter: { admin_payload: JSON.stringify(request) } }, () => workbook));
  const submit = parameter => unpack(context.slapsLegacySubmit({ parameter }, () => workbook));
  function get(action, params = {}) {
    if (action === 'match_recording') return unpack(context.slapsLegacyMatchRecording(workbook));
    if (action === 'managed_events' || action === 'managed_competition') {
      return unpack(context.slapsManagedTournamentGet(action, workbook, params));
    }
    if (action === 'player_details') return unpack(context.slapsLegacyPublicPlayers(workbook));
    if (action === 'competition_aliases') return unpack(context.slapsLegacyPublicCompetitionAliases(workbook));
    if (action === 'players') return rows('ratings').map(row => row.player_name);
    if (action === 'ratings') return rows('ratings').filter(row => row.games_played >= 5).sort((a, b) => b.elo - a.elo);
    if (action === 'matches') return rows('matches');
    throw new Error('Unsupported rehearsal action: ' + action);
  }
  return { workbook, rows, admin, submit, get, settings, migrate: apply => context.slapsIdentityMigration_(workbook, apply),
    get commits() { return commits; } };
}

module.exports = { rehearsalLedger };
