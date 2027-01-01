const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

global.window = {};
require('../js/legacy-read.js');
const { build, pack, unpack, save, sourceFromSheets } = vm.runInThisContext(
  ['LegacyElo', 'WorldHistory', 'RankStorage'].map(name =>
    fs.readFileSync(path.join(__dirname, '../backend/' + name + '.gs'), 'utf8')).join('\n') +
  '\n;({build:slapsBuildRankHistory_,pack:slapsRankPack_,unpack:slapsRankUnpack_,' +
  'save:slapsRankSave_,sourceFromSheets:slapsRankSource_})');

function sample() {
  const source = { today: '2025-01-01', matches: [], ratings: [], directory: [], controls: [] };
  const rating = name => {
    let row = source.ratings.find(r => r.player_name === name);
    if (!row) {
      row = { player_name: name, elo: 1000, games_played: 0 };
      source.ratings.push(row);
    }
    return row;
  };
  function play(date, a, b, change, fields = {}) {
    const row = { date, match_id: source.matches.length + 1, player1: a, player2: b,
      winner: change < 0 ? b : a, elo_applied: true, ...fields };
    source.matches.push(row);
    for (const [j, name] of [a, b].entries()) {
      const standing = rating(name);
      const delta = j ? -change : change;
      const prefix = 'p' + (j + 1) + '_elo_';
      row[prefix + 'before'] = standing.elo;
      if (row.elo_applied && !row.status) {
        standing.elo += delta;
        standing.games_played++;
      }
      row[prefix + 'after'] = standing.elo;
      row[prefix + 'delta'] = delta;
    }
    return row;
  }
  function qualify(a, b, step, date = '2024-01-01') {
    for (let n = 0; n < 5; n++) play(date, a, b, step);
  }
  return { source, play, qualify, rating };
}
const person = (h, name) => h.profiles.find(p => p.name === name);
const best = (h, name) => person(h, name).best;
function client(data, matches = []) {
  const calls = [];
  const reader = window.createSlapsLegacyReads(async action => {
    calls.push(action);
    if (action === 'world_history') {
      if (!data) throw Error('offline');
      return data;
    }
    if (action === 'matches') return matches;
    return [];
  });
  return { get: reader.get, calls };
}

test('a player can peak while idle and keep the first day after returning to that rank', async () => {
  const { source, play, qualify } = sample();
  source.today = '2024-02-16';
  qualify('A', 'B', 20);
  qualify('C', 'D', 10, '2024-01-03');
  play('2024-02-01', 'A', 'B', -60);
  play('2024-02-02', 'A', 'B', 70);
  play('2024-02-03', 'A', 'B', -80);
  play('2024-02-04', 'A', 'B', 100);
  play('2024-02-05', 'C', 'D', 20);
  const h = build(source);
  assert.deepEqual(best(h, 'C'), { rank: 1, date: '2024-02-01', firstCertain: true });
  const c = person(h, 'C');
  assert.equal(h.current.find(r => r.id === c.id).rank, 2);
  const event = h.events.find(e => e.date === '2024-02-01');
  assert.deepEqual(event.changes.find(cg => cg[0] === c.id).slice(1, 4), [1, 2, 1050]);
  const { get, calls } = client(h, source.matches);
  assert.equal((await get('world_rankings_at', { date: '2024-01-02' })).rows.length, 2);
  assert.equal((await get('world_rankings_at', { date: '2024-02-01' })).rows[0].player_name, 'C');
  const profile = await get('player_history', { player: 'C' });
  assert.deepEqual(profile.best_rank, c.best);
  assert.equal(profile.days.at(-1).elo, 1070);
  assert.equal(calls.filter(a => a === 'world_history').length, 1);
});

test('debut requires five rated games, including flagged friendlies but excluding invalid and predictor-only games', () => {
  const { source, play, rating } = sample();
  rating('Registered');
  for (let i = 0; i < 4; i++) play('2022-07-17', 'A', 'B', 5);
  play('2023-01-01', 'A', 'B', 200, { elo_applied: false, match_type: 'friendly' });
  for (const status of ['void', 'invalidated', 'training', 'unofficial']) play('2023-02-01', 'A', 'B', 200, { status });
  assert.equal(person(build(source), 'A').status, 'never');
  play('2024-08-28', 'A', 'B', -1, { match_type: 'friendly', elo_applied: true });
  play('2024-09-01', 'C', 'D', 500, { elo_applied: false });
  const h = build(source);
  assert.equal(h.events.length, 5);
  assert.equal(best(h, 'A').date, '2024-08-28');
  for (const n of ['Registered', 'C', 'D']) assert.equal(person(h, n).status, 'never');
});

test('exact 270-day inactivity, 16-game exemption, activity and reactivation keep previous peaks', () => {
  const { source, qualify, play } = sample();
  qualify('A', 'B', 4);
  for (let i = 0; i < 16; i++) play('2024-01-02', 'C', 'D', 2);
  play('2024-10-01', 'B', 'E', 800, { match_type: 'friendly', elo_applied: false });
  play('2024-10-02', 'A', 'F', -6);
  const h = build(source);
  assert.deepEqual(h.events.filter(e => e.cause === 'inactivity').map(e => [e.date, e.total]), [['2024-09-27', 2]]);
  assert.equal(h.events.find(e => e.cause === 'activity').total, 3);
  assert.equal(best(h, 'A').date, '2024-01-01');
  assert.equal(h.current.length, 4);
});

test('an intraday peak survives when upload order contradicts the saved Elo chain', async () => {
  const { source, qualify, play } = sample();
  source.today = '2024-08-28';
  qualify('A', 'B', 10, '2024-08-27');
  play('2024-08-28', 'A', 'B', -70, { match_id: 88, stage: 'semi_final', competition_name: 'Cup' });
  play('2024-08-28', 'A', 'B', 60, { match_id: 35, stage: 'final', competition_name: 'Cup' });
  source.matches.reverse();
  const h = build(source);
  assert.deepEqual(h.events.slice(-2).map(e => e.cause), ['match:88', 'match:35']);
  assert.equal(best(h, 'B').rank, 1);
  assert.equal((await client(h).get('world_rankings_at', { date: source.today })).rows[0].player_name, 'A');
});

test('same-day independent matches use all coherent orders, official sequence or timestamps resolve the ambiguity', () => {
  const { source, qualify } = sample();
  source.today = '2024-02-01';
  qualify('A', 'B', 10);
  qualify('C', 'D', 5);
  const h = build(source);
  assert.equal(best(h, 'A').rank, 1);
  assert.equal(person(h, 'C').status, 'incomplete');
  assert.ok(h.problems.some(x => x.kind === 'order'));
  assert.ok(h.events.at(-1).final);
  source.matches.forEach((m, i) => { m.sequence = i + 1; });
  assert.equal(best(build(source), 'C').rank, 2);
  source.matches.forEach((m, i) => { m.played_at = '2024-01-01T' + String(10 - i + (i < 5 ? 10 : 0) + 2 * (i % 5)).padStart(2, '0') + ':00:00Z'; });
  assert.equal(best(build(source), 'C').rank, 1);
});

test('historical ties require evidence, observed ties use ratings row order, without equal positions', () => {
  const { source, qualify } = sample();
  source.today = '2024-01-01';
  qualify('Z', 'A', 0);
  source.matches.forEach((m, i) => m.sequence = i);
  const h = build(source);
  assert.equal(best(h, 'Z').rank, 1);
  assert.equal(best(h, 'A').rank, 2);
  source.today = '2024-01-02';
  assert.equal(person(build(source), 'A').status, 'incomplete');
  assert.equal(best(build(source, h), 'A').rank, 2);
});

test('renames preserve IDs, dated exclusions and reinstatement move nonparticipants', () => {
  const { source, qualify, rating } = sample();
  source.today = '2024-03-30';
  qualify('A', 'B', 10);
  qualify('C', 'D', 5, '2024-01-02');
  const h = build(source);
  const id = person(h, 'A').id;
  rating('A').player_name = 'New A';
  source.directory = [{ name: 'New A', aliases: ['A'] }];
  source.controls = [{ type: 'exclude', player: 'A', date: '2024-02-01' },
    { type: 'restore', player: 'New A', date: '2024-02-05' }];
  const after = build(source, h);
  assert.equal(person(after, 'New A').id, id);
  assert.equal(best(after, 'C').date, '2024-02-01');
  assert.equal(after.current[0].id, id);
  assert.equal(after.problems.length, 0);
});

test('insertion, date edits, voiding, deletion and rating changes replace downstream records without changing inputs', () => {
  const { source, qualify, play, rating } = sample();
  source.today = '2024-04-01';
  qualify('A', 'B', 10);
  qualify('C', 'D', 5, '2024-01-02');
  const h = build(source);
  const newMatch = play('2024-02-16', 'A', 'B', -34);
  assert.equal(best(build(source, h), 'C').rank, 1);
  newMatch.date = '2024-02-01';
  const edited = build(source, h);
  assert.equal(best(edited, 'C').date, '2024-02-01');
  assert.deepEqual(build(source, edited), edited);
  newMatch.elo_applied = false;
  rating('A').games_played--;
  rating('B').games_played--;
  rating('A').elo = 1050;
  rating('B').elo = 950;
  assert.equal(best(build(source, edited), 'C').rank, 2);
  source.matches.pop();
  const copy = structuredClone(source);
  const restored = build(source, edited);
  assert.deepEqual(restored.events, h.events);
  assert.deepEqual(source, copy);
  source.controls.push({ date: '2024-03-01', type: 'adjust', player: 'A', elo: 1020 });
  rating('A').elo = 1020;
  assert.equal(best(build(source, restored), 'C').date, '2024-03-01');
});

test('a missing or contradictory snapshot is not silently repaired, and retrieval failures are distinct', async () => {
  const { source, qualify, rating } = sample();
  source.today = '2024-03-30';
  qualify('A', 'B', 10);
  rating('A').elo = 1080;
  const h = build(source);
  assert.equal(person(h, 'A').status, 'incomplete');
  assert.ok(h.problems.find(e => e.kind === 'reconciliation'));
  assert.equal(rating('A').elo, 1080);
  assert.equal((await client(null, source.matches).get('player_history', { player: 'A' })).best_status, 'error');
});

test('storage round-trips, is idempotent and only writes new tabs, refusing an unexpected schema', () => {
  const { source, qualify } = sample();
  qualify('A', 'B', 6);
  const h = build(source);
  const rows = pack(h, 'revision');
  assert.deepEqual(unpack(rows), h);
  assert.throws(() => unpack([['unrelated data']]));
  const writes = [];
  global.Sheets = { Spreadsheets: { batchUpdate: request => writes.push(request) } };
  const book = { getId: () => 'copy' };
  const tabs = new Map([['matches', { getSheetId: () => 1 }], ['ratings', { getSheetId: () => 2 }]]);
  save(book, tabs, undefined, rows);
  const added = writes[0].requests.filter(r => r.addSheet).map(r => r.addSheet.properties);
  assert.deepEqual(added.map(r => r.title), ['slaps_rank_events', 'slaps_rank_history']);
  for (const t of added) tabs.set(t.title, { getSheetId: () => t.sheetId, getMaxRows: () => 1000 });
  save(book, tabs, rows, rows);
  assert.equal(writes.length, 1);
  save(book, tabs, rows, rows.slice(0, 4));
  assert.equal(writes[1].requests[0].repeatCell.range.startRowIndex, 4);
});

test('legacy dates, explicit played dates and admin archive records use their recorded days', () => {
  const source = sourceFromSheets({
    matches: [['match_id', 'date', 'played_date'], [4, 45658], [8, 45658, '2025-01-01']],
    ratings: [['player_name']], slaps_directory: [['kind']],
    slaps_admin_history: [['2025-02-01T09:55:00Z', 'player_archive', 'directory', 'player:a', 'null'],
      ['2025-02-03T10:00:00Z', 'player_archive', 'directory', 'player:a', '{"archived":true,"name":"A"}']]
  }, '2025-03-01');
  assert.deepEqual(source.matches.map(r => r.date), ['2024-12-31', '2025-01-01']);
  assert.deepEqual(source.controls.map(e => e.type), ['exclude', 'restore']);
});

test('a conflicting played date stays provisional until both saved chains converge', async () => {
  const { source, qualify, play } = sample();
  source.today = '2024-06-20';
  qualify('A', 'B', 7, '2024-06-01');
  play('2024-06-12', 'A', 'B', 24);
  const late = play('2024-06-11', 'A', 'B', 10);
  const h = build(source);
  assert.ok(h.problems.find(p => p.kind === 'date-conflict' && p.id === late.match_id));
  const { get } = client(h);
  assert.equal((await get('world_rankings_at', { date: '2024-06-11' })).provisional, true);
  assert.equal((await get('world_rankings_at', { date: '2024-06-12' })).provisional, false);
  assert.equal(h.current[0].elo, 1069);
  source.controls.push({ type: 'match', date: '2024-06-12', match_id: late.match_id });
  assert.equal(build(source, h).problems.length, 0);
});

test('a linked account retains separate snapshots until the dated link', async () => {
  const { source, qualify } = sample();
  source.today = '2024-03-14';
  qualify('Former', 'B', 10);
  qualify('Kept', 'C', 4, '2024-02-01');
  source.directory = [{ name: 'Kept', aliases: ['Former'] }];
  source.controls.push({ type: 'exclude', date: '2024-03-11', player: 'Former' });
  const h = build(source);
  assert.equal(h.current.length, 3);
  const { get } = client(h);
  assert.equal((await get('world_rankings_at', { date: '2024-03-10' })).rows[0].player_name, 'Former');
  assert.equal((await get('world_rankings_at', { date: '2024-03-12' })).rows[0].player_name, 'Kept');
  assert.equal(best(h, 'Kept').date, '2024-03-11');
});

test('a repeated rebuild from stored state equals a cold replay after an official correction', () => {
  const { source, qualify, play } = sample();
  source.today = '2024-06-20';
  qualify('A', 'B', 5, '2024-05-15');
  qualify('X', 'Y', 3, '2024-05-18');
  const changed = play('2024-05-20', 'A', 'B', 5);
  play('2024-05-23', 'X', 'Y', 11);
  const h = unpack(pack(build(source), 'original'));
  changed.winner = 'B';
  changed.p1_elo_after = 1005;
  changed.p2_elo_after = 995;
  changed.p1_elo_delta = -20;
  changed.p2_elo_delta = 20;
  source.ratings[0].elo = 1005;
  source.ratings[1].elo = 995;
  const fixed = build(source, h);
  assert.deepEqual(fixed.events, build(source).events);
  assert.equal(best(fixed, 'X').date, '2024-05-20');
  assert.equal(best(h, 'X').rank, 2);
});

test('ordinal suffixes use the British English teen exceptions', () => {
  const script = fs.readFileSync(path.join(__dirname, '../js/player.js'), 'utf8');
  const ordinal = vm.runInNewContext(script.slice(script.indexOf('const suffix ='), script.indexOf('const axisDateFormat =')) + 'ordinal');
  assert.deepEqual([1, 2, 3, 4, 11, 12, 13, 21, 22, 23, 111, 112, 113].map(ordinal),
    ['1st', '2nd', '3rd', '4th', '11th', '12th', '13th', '21st', '22nd', '23rd', '111th', '112th', '113th']);
});
