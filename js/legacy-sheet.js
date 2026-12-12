export const readSlapsLegacySheet = (function () {
  const matchNames = ('match_id date player1 player2 winner player1_games player2_games player1_slaps player2_slaps ' +
    'player1_yellow player1_red player2_yellow player2_red referee match_type competition_name elo_applied ' +
    'p1_elo_before p2_elo_before p1_elo_after p2_elo_after p1_elo_delta p2_elo_delta').split(' ');
  const matchText = new Set(['player1', 'player2', 'winner', 'referee', 'match_type', 'competition_name']);
  const matchColumns = matchNames.map(name => [name, name === 'date' ? 'date' :
    name === 'elo_applied' ? 'boolean' : matchText.has(name) ? 'string' : 'number']);
  const ratingColumns = [['player_name', 'string'], ['elo', 'number'], ['games_played', 'number'], ['flag', 'string']];
  const activityColumns = [0, 1, 2, 3, 4, 5, 6, 16].map(index =>
    [...matchColumns[index], String.fromCharCode(65 + index)]);
  const directoryColumns = [['kind', 'string'], ['name', 'string'], ['nationality', 'string'], ['aliases', 'string']];
  const stageColumn = ['stage', 'string', 'Y'];
  const playedDateColumn = ['played_date', 'string', 'Z'];
  const identityColumns = [matchColumns[0], ['player1_id', 'string', 'AA'], ['player2_id', 'string', 'AB'],
    ['winner_id', 'string', 'AC'], ['duration_seconds', 'number', 'AD'], ['competition_id', 'string', 'AE'],
    ['identity_review', 'string', 'AF']];
  const key = value => value.trim().toLowerCase().replace(/\s+/g, ' ');

  function requireValue(condition) {
    if (!condition) throw new Error('The original Slaps spreadsheet returned an unexpected public data format.');
  }

  async function query(sheetId, sheet, range, selection, signal) {
    const url = new URL('https://docs.google.com/spreadsheets/d/' + sheetId + '/gviz/tq');
    url.search = new URLSearchParams({ sheet, range, headers: '1', tqx: 'out:json', tq: selection });
    const response = await fetch(url, { credentials: 'omit', cache: 'no-store', signal });
    requireValue(response.ok);
    // The Visualization feed wraps JSON in a JavaScript callback. Parse its
    // contents as data without loading or running scripts from the spreadsheet.
    const text = (await response.text()).trim();
    const match = /^(?:\/\*O_o\*\/\s*)?google\.visualization\.Query\.setResponse\(([\s\S]+)\);?$/.exec(text);
    requireValue(match);
    return JSON.parse(match[1]);
  }

  function select(table, columns) {
    requireValue(table?.status === 'ok' && !table.warnings?.length &&
      Array.isArray(table.table?.cols) && Array.isArray(table.table?.rows));
    const { cols, rows } = table.table;
    requireValue(cols.length === columns.length);
    for (const [i, [name, type, id = String.fromCharCode(65 + i)]] of columns.entries()) {
      requireValue(cols[i]?.label === name && cols[i].type === type && cols[i].id === id);
    }
    return rows.map(row => {
      requireValue(Array.isArray(row?.c) && row.c.length <= columns.length);
      return Object.fromEntries(columns.map(([name, type], i) => {
        const value = row.c[i]?.v;
        requireValue(value == null || typeof value === (type === 'date' ? 'string' : type));
        return [name, value ?? ''];
      }));
    });
  }

  function legacyDay(value, explicitDay) {
    if (typeof explicitDay === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(explicitDay)) {
      const time = Date.parse(explicitDay);
      requireValue(Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === explicitDay);
      return explicitDay;
    }
    const parts = /^Date\((\d{4}),(\d{1,2}),(\d{1,2})\)$/.exec(value)?.slice(1).map(Number);
    requireValue(parts);
    const [year, month, day] = parts;
    const midnight = Date.UTC(year, month, day);
    const date = new Date(midnight);
    requireValue(date.getUTCFullYear() === year && date.getUTCMonth() === month && date.getUTCDate() === day);
    // The original Apps Script API serializes this workbook's local midnight
    // on the previous UTC date. Keep that existing public date for this feed.
    return new Date(midnight - 86400000).toISOString().slice(0, 10);
  }

  async function hasStage(read) {
    const header = await read('matches', 'Y1:Y1', 'select Y limit 0');
    if (header.status === 'error' && header.errors?.length === 1 &&
        header.errors[0].reason === 'invalid_range' && header.errors[0].message === 'INVALID_RANGE') return false;
    requireValue(header.status === 'ok' && header.table?.rows?.length === 0 && header.table?.cols?.length === 1);
    const column = header.table.cols[0];
    requireValue(column.id === 'Y' && column.type === 'string' && ['', 'stage'].includes(column.label));
    return column.label === 'stage';
  }

  async function selectMatches(read, range, columns, letters, usePlayedDate) {
    if (usePlayedDate) {
      const extended = await read('matches', 'A:Z', 'select ' + letters + ',Z');
      if (extended.table?.cols?.at(-1)?.label === 'played_date') return select(extended, [...columns, playedDateColumn]);
    }
    return select(await read('matches', range, 'select ' + letters), columns);
  }

  async function readMatches(read, usePlayedDate) {
    const letters = matchColumns.map((_, i) => String.fromCharCode(65 + i)).join(',');
    const [rows, stage, identities] = await Promise.all([selectMatches(read, 'A:W', matchColumns, letters, usePlayedDate),
      hasStage(read), readIdentityColumns(read)]);
    const ids = new Set();
    requireValue(rows.length > 0);
    for (const row of rows) {
      requireValue(Number.isSafeInteger(row.match_id) && row.match_id > 0 && !ids.has(row.match_id));
      ids.add(row.match_id);
      row.date = legacyDay(row.date, row.played_date);
      const first = key(row.player1), second = key(row.player2);
      requireValue(first && second && first !== second && [first, second].includes(key(row.winner)) &&
        row.match_type.trim() && typeof row.elo_applied === 'boolean');
      for (const [field, type] of matchColumns) {
        if (type === 'number' && row[field] !== '') requireValue(Number.isSafeInteger(row[field]));
      }
      if (row.elo_applied) for (const side of ['p1', 'p2']) {
        requireValue(['_elo_before', '_elo_after', '_elo_delta'].every(field => Number.isSafeInteger(row[side + field])));
      }
    }
    if (stage) {
      // Y is read only after its public header is verified. The projection
      // omits X, which holds internal request identifiers.
      const extra = select(await read('matches', 'A:Y', 'select A,Y'), [matchColumns[0], stageColumn]);
      const byId = new Map(extra.map(row => [row.match_id, row.stage]));
      requireValue(extra.length === rows.length && byId.size === rows.length && rows.every(row => byId.has(row.match_id)));
      for (const row of rows) row.stage = byId.get(row.match_id);
    }
    if (identities) {
      const byId = new Map(identities.map(row => [row.match_id, row]));
      requireValue(byId.size === rows.length && rows.every(row => byId.has(row.match_id)));
      for (const row of rows) Object.assign(row, byId.get(row.match_id));
    }
    return rows;
  }

  async function readIdentityColumns(read) {
    const data = await read('matches', 'A:AF', 'select A,AA,AB,AC,AD,AE,AF');
    if (data.table?.cols?.[1]?.label !== 'player1_id') return null;
    return select(data, identityColumns);
  }

  async function readRatings(read) {
    const rows = select(await read('ratings', 'A:D', 'select A,B,C,D'), ratingColumns);
    const names = new Set();
    requireValue(rows.length > 0);
    for (const row of rows) {
      const normalized = key(row.player_name);
      requireValue(normalized && !names.has(normalized) && Number.isSafeInteger(row.elo) &&
        Number.isSafeInteger(row.games_played) && row.games_played >= 0);
      names.add(normalized);
    }
    return rows;
  }

  async function readActivity(read, usePlayedDate) {
    const letters = activityColumns.map(([, , letter]) => letter).join(',');
    const identities = [identityColumns[1], identityColumns[2], identityColumns[3], identityColumns[6]];
    const columns = [...activityColumns, ...(usePlayedDate ? [playedDateColumn] : []), ...identities];
    const extended = await read('matches', 'A:AF', 'select ' + columns.map(([, , letter]) => letter).join(','));
    const rows = extended.table?.cols?.at(-1)?.label === 'identity_review' ? select(extended, columns) :
      await selectMatches(read, 'A:Q', activityColumns, letters, usePlayedDate);
    const ids = new Set();
    for (const row of rows) {
      const players = [row.player1_id || row.player1, row.player2_id || row.player2].map(key);
      requireValue(Number.isSafeInteger(row.match_id) && row.match_id > 0 && !ids.has(row.match_id) &&
        players[0] && players[1] && players[0] !== players[1] && players.includes(key(row.winner_id || row.winner)) &&
        typeof row.elo_applied === 'boolean');
      ids.add(row.match_id);
      row.date = legacyDay(row.date, row.played_date);
    }
    return rows;
  }

  async function readDirectory(read) {
    const rows = select(await read('slaps_directory', 'A:D', 'select A,B,C,D'), directoryColumns);
    const names = new Set();
    return rows.map(row => {
      const normalized = row.kind + ':' + key(row.name);
      const saved = row.aliases ? JSON.parse(row.aliases) : [];
      const aliases = Array.isArray(saved) ? saved : saved?.aliases;
      const playerId = /^p-[a-f0-9-]{36}$/.test(saved?.player_id || '') && /^[A-F0-9]{8}$/.test(saved?.player_code || '') &&
        typeof saved?.display_name === 'string';
      const settings = Array.isArray(saved) ? {} : row.kind === 'player' ? { archived: saved?.archived,
        ...(playerId ? { player_id: saved.player_id, player_code: saved.player_code, display_name: saved.display_name,
          nickname: saved.nickname, previous_ids: saved.previous_ids } : {}) } :
        { format: saved?.format, world_championship: saved?.world_championship };
      requireValue(['player', 'competition'].includes(row.kind) && key(row.name) && !names.has(normalized) &&
        (row.nationality === '' || /^[A-Z]{2}$/.test(row.nationality)) &&
        Array.isArray(aliases) && aliases.every(alias => typeof alias === 'string') && (Array.isArray(saved) ||
          (row.kind === 'player' && (settings.archived === true || playerId)) ||
          (row.kind === 'competition' && ['league', 'league_knockout'].includes(settings.format) &&
            typeof settings.world_championship === 'boolean' && (settings.format === 'league_knockout' || !settings.world_championship))));
      names.add(normalized);
      return { ...row, aliases, ...settings };
    });
  }

  return async function (action, { sheetId, signal = AbortSignal.timeout(3000), usePlayedDate = false } = {}) {
    requireValue(typeof sheetId === 'string' && /^[A-Za-z0-9_-]+$/.test(sheetId));
    const read = (sheet, range, selection) => query(sheetId, sheet, range, selection, signal);
    if (action === 'matches') return readMatches(read, usePlayedDate);
    if (action === 'rating_activity') return readActivity(read, usePlayedDate);
    if (action === 'rating_rows') return readRatings(read);
    if (action === 'directory_rows') return readDirectory(read);
    throw new Error('This action needs the original Slaps API.');
  };
})();
