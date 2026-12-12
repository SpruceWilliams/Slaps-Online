const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const test = require('node:test');
const { rehearsalLedger } = require('./rehearsal-ledger.cjs');

global.window = {};
require('../js/legacy-read.js');
require('../js/legacy-write.js');

function makeLedger(snapshot) {
  const ledger = rehearsalLedger(snapshot);
  return { ledger, reader: () => window.createSlapsLegacyReads(async (action, params) => ledger.get(action, params)) };
}

function send(ledger, payload, { dropResponse = false, status } = {}) {
  const defaults = Object.fromEntries([1, 2].flatMap(side => ['games', 'slaps', 'yellow', 'red']
    .map(metric => [`player${side}_${metric}`, 0])));
  return window.submitSlapsLegacyMatch('https://rehearsal.invalid/exec', {
    ...defaults, slaps_result_api: 1, slaps_player_ids: 1, slaps_match_logger: true,
    date: '2025-09-12', match_type: 'friendly', winner_side: 1, player1_games: 1, ...payload
  }, { resolvePlayer: value => value, resolveCompetition: value => value,
    request: async (_, { body }) => {
      const response = ledger.submit(Object.fromEntries(body));
      if (!response.success) throw Object.assign(new Error(response.error), { code: response.code, details: response });
      if (dropResponse) throw new Error('Simulated timeout after the Sheets batch committed.');
      return { ...response, ...(status ? { status } : {}) };
    } });
}

test('live friendly, explicit winner, identical names, saved receipt retry, and deliberate rematch', async () => {
  const { ledger, reader } = makeLedger();
  ledger.migrate(true);
  assert.equal(ledger.get('match_recording').match_logger, true);
  const first = (await reader().get('player_directory')).find(player => player.name === 'Alex Rivera');
  const match = { submission_id: randomUUID(), player1_id: first.id, new_player2: { name: 'Alex Rivera' },
    player1_games: 3, player2_games: 1, winner_side: 2, duration_seconds: 86 };
  await assert.rejects(send(ledger, match, { dropResponse: true }), { code: 'legacy_save_unconfirmed' });
  const commits = ledger.commits;
  const receipt = await send(ledger, match);
  assert.equal(receipt.replayed, true);
  assert.equal(ledger.commits, commits);
  assert.equal(ledger.rows('matches').length, 1);
  assert.equal(ledger.rows('ratings').length, 0);
  assert.equal(ledger.rows('slaps_submission_receipts').length, 1);
  const stored = ledger.rows('matches')[0];
  assert.equal(stored.duration_seconds, 86);
  assert.equal(stored.competition_name, '');
  assert.notEqual(stored.player2_id, stored.player1_id);
  assert.equal(stored.winner_id, stored.player2_id);
  await assert.rejects(send(ledger, { ...match, player2_games: 2 }), { code: 'submission_conflict' });
  await assert.rejects(send(ledger, { ...match, submission_id: randomUUID(), player2_id: first.id, new_player2: undefined }),
    { code: 'legacy_invalid_form' });
  const rematch = await send(ledger, { ...match, submission_id: randomUUID(), player2_id: stored.player2_id, new_player2: undefined });
  assert.notEqual(rematch.matchId, receipt.matchId);
  const directory = await reader().get('player_directory');
  const sameNames = directory.filter(player => player.name === 'Alex Rivera');
  assert.equal(sameNames.length, 2);
  assert.notEqual(sameNames[0].label, sameNames[1].label);
  assert.equal(sameNames.find(player => player.id === stored.player2_id).nationality, '');
  assert.equal((await reader().get('player_profile', { player: 'Alex R.' })).id, first.id);
  const history = await reader().get('matches', { player: stored.player2_id });
  assert.equal(history.length, 2);
  assert.equal(history[0].player1, history[0].player2);
  assert.notEqual(history[0].player1_label, history[0].player2_label);
  const { createSlapsPredictor } = await import('../js/predictor-model.js');
  const predictor = createSlapsPredictor(history, { players: directory, today: '2025-10-01' });
  const forecast = predictor.forecast(first.id, stored.player2_id);
  assert.equal(predictor.friendlyCount, 2);
  assert.equal(forecast.headToHead.wins2, 2);
  assert.equal(forecast.players[0].elo, undefined);
});

test('past one-off match, ordered Elo replay, preserved original form, and admin correction', async () => {
  const { ledger, reader } = makeLedger();
  ledger.migrate(true);
  const players = await reader().get('player_directory');
  const [first, second] = ['Alex Rivera', 'Jo Silva'].map(name => players.find(player => player.name === name));
  const rated = { player1_id: first.id, player2_id: second.id, match_type: 'headtohead', referee: 'Rehearsal ref',
    event_id: 'Rehearsal Open', submission_id: randomUUID() };
  const later = await send(ledger, { ...rated, date: '2025-09-12' });
  const earlier = await send(ledger, { ...rated, date: '2025-09-10', winner_side: 2, submission_id: randomUUID() });
  const matches = ledger.rows('matches');
  const laterMatch = matches.find(row => row.match_id === later.matchId);
  const earlierMatch = matches.find(row => row.match_id === earlier.matchId);
  assert.equal(earlierMatch.duration_seconds, '');
  assert.equal(earlierMatch.competition_id, 'Rehearsal Open');
  assert.equal(laterMatch.p1_elo_before, earlierMatch.p1_elo_after);
  assert.equal(laterMatch.p2_elo_before, earlierMatch.p2_elo_after);
  assert.equal(earlierMatch.p1_elo_after, 984);
  assert.equal(earlierMatch.p2_elo_after, 1016);
  assert.equal((await reader().get('player_profile', { player: first.id })).rank_status, 'unranked');
  const token = ledger.admin({ action: 'admin_login', password: 'test-only' }).token;
  const correction = { token, match_id: later.matchId, changes: { winner: laterMatch.player2, player1_games: 4 } };
  const preview = ledger.admin({ action: 'admin_preview', ...correction });
  assert.equal(preview.ok, true, preview.error);
  const corrected = ledger.admin({ action: 'admin_apply', ...correction, confirmation: preview.confirmation });
  assert.equal(corrected.ok, true, corrected.error);
  assert.equal(ledger.rows('matches').find(row => row.match_id === later.matchId).winner_id, second.id);
  assert.ok(ledger.rows('ratings').find(row => row.player_id === second.id).elo > 1016);
  const old = await send(ledger, { slaps_player_ids: undefined, slaps_match_logger: false,
    player1_id: 'Alex Rivera', player2_id: 'Jo Silva', submission_id: randomUUID() });
  assert.equal(ledger.rows('matches').find(row => row.match_id === old.matchId).player1_id, first.id);
  const pending = await send(ledger, { player1_id: first.id, player2_id: second.id, submission_id: randomUUID() },
    { status: 'awaiting_referee_verification' });
  assert.equal(pending.status, 'pending');
});

test('scheduled tournament fixture updates the bracket, rejects a second result, and accepts a score correction', async () => {
  const { ledger } = makeLedger();
  ledger.migrate(true);
  const token = ledger.admin({ action: 'admin_login', password: 'test-only' }).token;
  const event = ledger.admin({ action: 'admin_tournament_save', token, reason: 'Run fixture rehearsal',
    name: 'Fixture Test', date: '2025-09-10', format: 'knockout', roster: ['Alex Rivera', 'Jo Silva', 'Kai Singh', 'Test Entrant'],
    win_points: 1, loss_points: 0, tiebreak: ['differential'], seed_pairs: [], elo_eligible: true });
  assert.equal(event.ok, true, event.error);
  const getEvent = () => ledger.get('managed_competition', { competition: event.event_id }).competition;
  const existing = getEvent();
  const game = existing.fixtures.find(row => row.status === 'ready');
  assert.equal(game.stage, 'semi_final');
  const fixture = { submission_id: randomUUID(), event_id: existing.id, fixture_id: game.id, match_type: 'tournament',
    player1_name: game.player1, player2_name: game.player2, competition_name: existing.name };
  for (const side of [1, 2]) {
    const profile = game[`player${side}_profile_id`];
    if (profile?.startsWith('p-')) fixture[`player${side}_id`] = profile;
  }
  await assert.rejects(send(ledger, fixture), { code: 'invalid_request' });
  const rated = { ...fixture, referee: 'Tournament ref' };
  await assert.rejects(send(ledger, rated, { dropResponse: true }), { code: 'legacy_save_unconfirmed' });
  const committed = ledger.commits;
  const receipt = await send(ledger, rated);
  assert.equal(receipt.replayed, true);
  assert.equal(ledger.commits, committed);
  assert.equal(ledger.rows('ratings').length, 2);
  assert.ok(ledger.rows('ratings').every(row => row.games_played === 1));
  const saved = ledger.rows('matches').find(row => row.match_id === receipt.matchId);
  const updated = getEvent();
  assert.equal(saved.stage, 'semi_final');
  assert.equal(saved.competition_id, existing.id);
  assert.equal(saved.elo_applied, true);
  assert.equal(updated.fixtures.find(row => row.id === game.id).status, 'complete');
  assert.equal(updated.fixtures.find(row => row.stage === 'final').player1, game.player1);
  await assert.rejects(send(ledger, { ...fixture, referee: 'Tournament ref', submission_id: randomUUID() }), { code: 'fixture_conflict' });
  const correction = { token, match_id: receipt.matchId, changes: { player1_games: 3 } };
  const preview = ledger.admin({ action: 'admin_preview', ...correction });
  assert.equal(preview.ok, true, preview.error);
  const corrected = ledger.admin({ action: 'admin_apply', ...correction, confirmation: preview.confirmation });
  assert.equal(corrected.ok, true, corrected.error);
  assert.equal(getEvent().fixtures.find(row => row.id === game.id).result.player1_games, 3);
});

test('unrated league uses the configured referee requirement and updates both positions', async () => {
  const { ledger } = makeLedger();
  ledger.migrate(true);
  const token = ledger.admin({ action: 'admin_login', password: 'test-only' }).token;
  const scheduled = ledger.admin({ action: 'admin_tournament_save', token, reason: 'Run league rehearsal',
    name: 'League Test', date: '2025-09-10', format: 'round_robin', roster: ['Alex Rivera', 'Jo Silva'],
    win_points: 3, loss_points: 1, meetings_per_pair: 1, tiebreak: ['differential'], seed_pairs: [], referee_required: true });
  assert.equal(scheduled.ok, true, scheduled.error);
  const view = () => ledger.get('managed_competition', { competition: scheduled.event_id }).competition;
  const [game] = view().fixtures;
  const result = { submission_id: randomUUID(), match_type: 'tournament', competition_name: 'League Test',
    event_id: scheduled.event_id, fixture_id: game.id, player1_id: game.player1_profile_id, player2_id: game.player2_profile_id,
    player1_name: game.player1, player2_name: game.player2 };
  await assert.rejects(send(ledger, result), { code: 'invalid_request' });
  const receipt = await send(ledger, { ...result, referee: 'League ref' });
  assert.equal(receipt.elo_applied, false);
  assert.equal(ledger.rows('ratings').length, 0);
  assert.deepEqual(view().groups[0].standings.map(row => row.points), [3, 1]);
});

test('backfill of the public history snapshot preserves the original cells and can be repeated', {
  skip: !process.env.SLAPS_REHEARSAL_SNAPSHOT
}, async () => {
  const { ledger, reader } = makeLedger(process.env.SLAPS_REHEARSAL_SNAPSHOT);
  const matches = ledger.rows('matches');
  const ratings = ledger.rows('ratings');
  const dryRun = ledger.migrate(false);
  assert.equal(dryRun.matches, matches.length);
  assert.equal(ledger.commits, 0);
  const migrated = ledger.migrate(true);
  assert.equal(migrated.matches, matches.length);
  for (const [tab, original] of [['matches', matches], ['ratings', ratings]]) {
    for (const [i, row] of ledger.rows(tab).entries()) {
      assert.deepEqual(Object.fromEntries(Object.keys(original[i]).map(key => [key, row[key]])), original[i]);
    }
  }
  assert.equal(ledger.migrate(false).new_ids, 0);
  assert.equal(ledger.migrate(false).matches_to_update, 0);
  const publicMatches = await reader().get('matches');
  const profiles = await reader().get('player_directory');
  assert.equal(publicMatches.length, matches.length);
  assert.ok(profiles.some(player => player.inactive));
  assert.ok(profiles.some(player => player.rank_status === 'unrated'));
  assert.ok(publicMatches.every(row => row.identity_review || /^p-/.test(row.winner_id)));
  console.log(`Rehearsed ${matches.length} public matches and ${ratings.length} saved ratings. ${migrated.review.length} match identities flagged.`);
});
