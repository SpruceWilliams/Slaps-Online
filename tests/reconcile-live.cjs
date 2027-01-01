// Read-only integration check. Use the public app's exact two read paths.
const assert = require('node:assert/strict');
global.window = {};
require('../js/config.js');
require('../js/legacy-read.js');

async function main() {
  const { readSlapsLegacySheet } = await import('../js/legacy-sheet.js');
  const read = async action => {
    const response = await fetch(window.API.BASE + '?action=' + action, { signal: AbortSignal.timeout(45000) });
    assert.ok(response.ok, action);
    return response.json();
  };
  const readSheet = action => readSlapsLegacySheet(action, { sheetId: window.API.SHEET_ID,
    usePlayedDate: true, signal: AbortSignal.timeout(30000) });
  const h = await read('world_history');
  assert.ok(h.events && h.profiles, 'Expected the world_history deployment');
  const request = async action => action === 'world_history' ? h : read(action);
  const profiles = new Map(h.profiles.map(p => [p.id, p]));
  const last = new Map();
  const ids = new Set();
  for (const event of h.events) {
    if (event.cause.startsWith('match:')) {
      const id = Number(event.cause.split(':')[1]);
      assert.ok(!ids.has(id), 'Duplicated update ' + id);
      ids.add(id);
    }
    for (const c of event.changes) {
      assert.equal(c[2], last.get(c[0])?.[1] ?? null, 'Broken rank chain');
      last.set(c[0], c);
    }
    const ranks = [...last.values()].map(c => c[1]).filter(Boolean).sort((a, b) => a - b);
    assert.deepEqual(ranks, Array.from({ length: event.total }, (_, i) => i + 1));
  }
  const inactive = [...last.values()].filter(c => c[5] === 'inactive').map(c => profiles.get(c[0]).name).sort();
  for (const sheet of [true, false]) {
    const reader = window.createSlapsLegacyReads(request, { readSheet: sheet ? readSheet : undefined });
    const [live, other, table, matches] = await Promise.all([reader.get('ratings'), reader.get('inactive_rankings'),
      reader.get('world_rankings_at', { date: h.as_of }), reader.get('matches')]);
    assert.deepEqual(table.rows.map(row => [row.player_name, row.elo, row.rank]),
      live.map((row, i) => [row.player_name, row.elo, i + 1]));
    assert.deepEqual(h.current.map(r => [profiles.get(r.id).name, r.elo, r.rank]),
      live.map((row, i) => [row.player_name, row.elo, i + 1]));
    assert.deepEqual(inactive, other.map(row => row.player_name).sort());
    assert.equal(table.provisional, false);
    assert.deepEqual(new Set(matches.filter(m => m.elo_applied && m.date <= h.as_of &&
      !/^(void(ed)?|invalid(ated)?|cancelled|deleted|unofficial|forfeit|training)$/i.test(m.status || ''))
      .map(m => Number(m.match_id))), ids);
    for (const p of h.profiles) {
      const history = await reader.get('player_history', { player: p.name });
      assert.deepEqual(history.best_rank, p.best, p.name);
      assert.equal(history.best_status, p.status, p.name);
    }
    console.log(sheet ? 'Sheet projection' : 'Apps Script', h.as_of, {
      matches: matches.length, rated: ids.size, active: live.length, inactive: other.length,
      profiles: profiles.size, verified: h.profiles.filter(p => p.best).length,
      exactDates: h.profiles.filter(p => p.best?.firstCertain).length,
      incomplete: h.profiles.filter(p => p.status === 'incomplete').length,
      never: h.profiles.filter(p => p.status === 'never').length
    });
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
