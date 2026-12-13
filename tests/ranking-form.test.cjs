const assert = require('node:assert/strict');
const test = require('node:test');
global.window = {};
require('../js/legacy-read.js');

const ratings = [
  { player_name: 'Alex', games_played: 20, elo: 1200 },
  { player_name: 'Bea', games_played: 8, elo: 1100 }
];
const people = [{ player_name: 'Charlie', aliases: ['Former Charlie'] }];
const matches = [
  { match_id: 6, date: '2020-02-03', player1: 'Alex', player2: 'Bea', winner: 'Bea',
    player1_games: 4, player2_games: 2, elo_applied: true },
  { match_id: 5, date: '2020-02-01', player1: 'Charlie', player2: 'Alex', winner: 'Alex',
    player1_games: '', player2_games: null, p1_elo_after: 970, elo_applied: true },
  { match_id: 4, date: '2020-02-02', player1: 'Alex', player2: 'Charlie', winner: 'Charlie',
    player1_games: 0, player2_games: 3, elo_applied: false },
  { match_id: 3, date: '2020-02-01', player1: 'Former Charlie', player2: 'Alex', winner: 'Alex',
    player1_games: 0, player2_games: 2, elo_applied: true },
  { match_id: 2, date: '2020-02-01', player1: 'Charlie', player2: 'Bea', winner: 'Charlie',
    player1_games: 3, player2_games: 1, p1_elo_after: 990, elo_applied: true }
];

for (const fromSheet of [true, false]) {
  test('active, inactive and rookie badges from ' + (fromSheet ? 'Sheets' : 'the Apps Script fallback'), async () => {
    const endpoint = { matches, ratings, player_details: people };
    const sheet = { rating_rows: ratings, rating_activity: matches, matches, directory_rows: people.map(row => ({
      ...row, kind: 'player', name: row.player_name
    })) };
    const reader = window.createSlapsLegacyReads(async action => {
      assert.ok(Object.hasOwn(endpoint, action), action);
      return endpoint[action];
    }, { readSheet: async action => {
      if (!fromSheet) throw new Error('Sheet unavailable');
      assert.ok(Object.hasOwn(sheet, action), action);
      return sheet[action];
    } });
    const [active, inactive, rookie] = await Promise.all(
      ['ratings', 'inactive_rankings', 'rookie_rankings'].map(action => reader.get(action))
    );
    assert.equal(active[0].form5, 'WWL--');
    assert.deepEqual(active[0].form_results, [
      { outcome: 'W', opponent: 'Charlie', rounds_for: 2, rounds_against: 0 },
      { outcome: 'W', opponent: 'Charlie', rounds_for: null, rounds_against: null },
      { outcome: 'L', opponent: 'Bea', rounds_for: 4, rounds_against: 2 }
    ]);
    assert.equal(inactive[0].form5, 'LW---');
    assert.deepEqual(inactive[0].form_results, [
      { outcome: 'L', opponent: 'Charlie', rounds_for: 1, rounds_against: 3 },
      { outcome: 'W', opponent: 'Alex', rounds_for: 2, rounds_against: 4 }
    ]);
    const charlie = rookie.find(player => player.name === 'Charlie');
    assert.equal(charlie.form5, 'LW');
    assert.deepEqual(charlie.form_results, [
      { outcome: 'L', opponent: 'Alex', rounds_for: null, rounds_against: null },
      { outcome: 'W', opponent: 'Bea', rounds_for: 3, rounds_against: 1 }
    ]);
  });
}

test('an incomplete match snapshot preserves the official sequence and omits unverified details', async () => {
  const endpoint = { matches, player_details: people, ratings: [{ ...ratings[0], form5: 'LLWLW' }] };
  const reader = window.createSlapsLegacyReads(async action => endpoint[action]);
  const [player] = await reader.get('ratings');
  assert.equal(player.form5, 'LLWLW');
  assert.deepEqual(player.form_results, []);
});

test('the public activity query reads both round columns, including zero and blank scores', async t => {
  const { readSlapsLegacySheet } = await import('../js/legacy-sheet.js');
  const columns = [
    ['A', 'match_id', 'number', 17], ['B', 'date', 'date', 'Date(2025,0,2)'],
    ['C', 'player1', 'string', 'Alex'], ['D', 'player2', 'string', 'Bea'], ['E', 'winner', 'string', 'Bea'],
    ['F', 'player1_games', 'number', 0], ['G', 'player2_games', 'number', null],
    ['Q', 'elo_applied', 'boolean', true], ['Z', 'played_date', 'string', '2025-01-02']
  ];
  t.mock.method(global, 'fetch', async url => {
    assert.equal(url.searchParams.get('tq'), 'select A,B,C,D,E,F,G,Q,Z');
    const data = { status: 'ok', table: { cols: columns.map(([id, label, type]) => ({ id, label, type })),
      rows: [{ c: columns.map(([, , , v]) => ({ v })) }] } };
    return { ok: true, text: async () => 'google.visualization.Query.setResponse(' + JSON.stringify(data) + ');' };
  });
  const [row] = await readSlapsLegacySheet('rating_activity', { sheetId: 'sample', usePlayedDate: true });
  assert.equal(row.date, '2025-01-02');
  assert.equal(row.player1_games, 0);
  assert.equal(row.player2_games, '');
});
