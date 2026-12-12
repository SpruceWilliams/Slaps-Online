const assert = require('node:assert/strict');
const test = require('node:test');
global.window = {};
require('../js/legacy-read.js');

const people = [
  { player_name: 'Sam', display_name: 'Sam', player_id: 'p-one', player_code: 'A0000001', aliases: [] },
  { player_name: 'Sam [A0000002]', display_name: 'Sam', player_id: 'p-two', player_code: 'A0000002', aliases: [] },
  { player_name: 'Lee', display_name: 'Lee', player_id: 'p-three', player_code: 'A0000003', aliases: ['Former Lee'] }
];
const ratings = [
  { player_name: 'Sam', games_played: 20, elo: 1200 },
  { player_name: 'Sam [A0000002]', games_played: 8, elo: 1100 }
];
const matches = [
  { match_id: 3, date: '2020-02-03', player1: 'Sam', player2: 'Sam [A0000002]', winner: 'Sam [A0000002]',
    player1_id: 'p-one', player2_id: 'p-two', winner_id: 'p-two', player1_games: 4, player2_games: 2, elo_applied: true },
  { match_id: 2, date: '2020-02-01', player1: 'Lee', player2: 'Sam', winner: 'Sam', player1_games: '',
    player2_games: '', p1_elo_after: 970, p2_elo_after: 1200, elo_applied: true },
  { match_id: 4, date: '2020-02-02', player1: 'Sam', player2: 'Lee', winner: 'Lee', player1_games: 0,
    player2_games: 3, elo_applied: false },
  { match_id: 1, date: '2020-02-01', player1: 'Former Lee', player2: 'Sam', winner: 'Sam',
    player1_games: 0, player2_games: 2, elo_applied: true }
];

for (const fromSheet of [true, false]) {
  test('active, inactive and rookie form with ' + (fromSheet ? 'sheet projections' : 'a restricted workbook'), async () => {
    const endpoint = { players: people.map(row => row.player_name), matches, ratings, player_details: people };
    const sheet = { rating_rows: ratings, rating_activity: matches, matches, directory_rows: people.map(row => ({
      ...row, kind: 'player', name: row.player_name
    })) };
    const reader = window.createSlapsLegacyReads(async action => {
      assert.ok(Object.hasOwn(endpoint, action), action);
      return endpoint[action];
    }, { readSheet: async action => {
      if (!fromSheet) throw new Error('Restricted sheet');
      assert.ok(Object.hasOwn(sheet, action), action);
      return sheet[action];
    } });
    const [active, inactive, rookie] = await Promise.all(
      ['ratings', 'inactive_rankings', 'rookie_rankings'].map(action => reader.get(action))
    );
    assert.deepEqual(active[0].form_results, [
      { outcome: 'W', opponent: 'Lee', rounds_for: 2, rounds_against: 0 },
      { outcome: 'W', opponent: 'Lee', rounds_for: null, rounds_against: null },
      { outcome: 'L', opponent: 'Sam · A0000002', rounds_for: 4, rounds_against: 2 }
    ]);
    assert.equal(active[0].form5, 'WWL--');
    assert.deepEqual(inactive[0].form_results, [
      { outcome: 'W', opponent: 'Sam · A0000001', rounds_for: 2, rounds_against: 4 }
    ]);
    assert.deepEqual(rookie.find(row => row.player_id === 'p-three').form_results, [
      { outcome: 'L', opponent: 'Sam · A0000001', rounds_for: null, rounds_against: null }
    ]);
  });
}

test('an incomplete match snapshot keeps the official form without assigning unverified opponents', async () => {
  const endpoint = { matches, player_details: people, ratings: [{ ...ratings[0], form5: 'LLWLW' }] };
  const reader = window.createSlapsLegacyReads(async action => endpoint[action]);
  const [player] = await reader.get('ratings');
  assert.equal(player.form5, 'LLWLW');
  assert.deepEqual(player.form_results, []);
});

test('API fallback uses the explicit played date for active ranking eligibility', async () => {
  const endpoint = {
    ratings: [ratings[1]], player_details: people,
    matches: [{ ...matches[0], date: '2010-01-01', played_date: new Date().toISOString().slice(0, 10),
      player1_games: null, player2_games: null }]
  };
  const reader = window.createSlapsLegacyReads(async action => endpoint[action], {
    readSheet: async () => { throw new Error('Restricted sheet'); }
  });
  const [active] = await reader.get('ratings');
  assert.equal(active.player_id, 'p-two');
  assert.deepEqual(active.form_results, [
    { outcome: 'W', opponent: 'Sam · A0000001', rounds_for: null, rounds_against: null }
  ]);
  assert.deepEqual(await reader.get('inactive_rankings'), []);
});

for (const migrated of [false, true]) {
  test('sheet activity reads scores from a ' + (migrated ? 'migrated' : 'legacy') + ' workbook', async t => {
    const { readSlapsLegacySheet } = await import('../js/legacy-sheet.js');
    const fields = {
      A: ['match_id', 'number', 17], B: ['date', 'date', 'Date(2025,0,2)'],
      C: ['player1', 'string', 'Sam'], D: ['player2', 'string', migrated ? 'Sam' : 'Lee'],
      E: ['winner', 'string', 'Sam'], F: ['player1_games', 'number', 0], G: ['player2_games', 'number', 3],
      Q: ['elo_applied', 'boolean', true], Z: ['played_date', 'string', '2025-01-02'],
      AA: ['player1_id', 'string', 'p-one'], AB: ['player2_id', 'string', 'p-two'],
      AC: ['winner_id', 'string', 'p-two'], AF: ['identity_review', 'string', '']
    };
    t.mock.method(global, 'fetch', async url => {
      const letters = url.searchParams.get('tq').slice('select '.length).split(',');
      const data = !migrated && letters.includes('AA') ? { status: 'error' } : {
        status: 'ok', table: {
          cols: letters.map(id => ({ id, label: fields[id][0], type: fields[id][1] })),
          rows: [{ c: letters.map(id => ({ v: fields[id][2] })) }]
        }
      };
      return { ok: true, text: async () => 'google.visualization.Query.setResponse(' + JSON.stringify(data) + ');' };
    });
    const [row] = await readSlapsLegacySheet('rating_activity', { sheetId: 'demo', usePlayedDate: true });
    assert.equal(row.date, '2025-01-02');
    assert.equal(row.player1_games, 0);
    assert.equal(row.player2_games, 3);
    assert.equal(row.winner_id, migrated ? 'p-two' : undefined);
  });
}
