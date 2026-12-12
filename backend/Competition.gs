// Competition tables and brackets are projections of the main match ledger.
// Submitted scores live in one match record, linked to a stable fixture.
function slapsCompetitionView(event, rows, players, today) {
  const roster = new Map(players.map(player => [player.id, player]));
  const participantIds = event.participant_ids || [];
  const participants = participantIds.map(id => {
    const player = roster.get(id);
    return { id, name: player?.name || 'Unavailable player', nationality: player?.nationality || '' };
  });
  const groupCount = Number(event.group_count) || 1;
  const qualifyCount = Number(event.qualify_per_group) || 1;
  const meetings = [1, 2, 3].includes(event.meetings_per_pair) ? event.meetings_per_pair : 1;
  const scorecard = event.scorecard === true;
  const hasEventDate = /^\d{4}-\d{2}-\d{2}$/.test(event.date);
  const upcoming = scorecard && hasEventDate && /^\d{4}-\d{2}-\d{2}$/.test(today) && today < event.date;
  const configuredPairs = Array.isArray(event.seed_pairs) ? event.seed_pairs : [];
  let firstRoundSeedPairs = [];
  const names = new Map(participants.map(player => [player.id, player.name]));
  const withdrawn = new Set(event.withdrawn_ids || []);
  const lateWithdrawn = new Set(event.late_withdrawn_ids || []);
  const cancelled = new Set(event.cancelled_fixture_ids || []);
  const results = new Map(rows.filter(row => row.fixture_id && row.status !== 'void').map(row => [row.fixture_id, row]));
  const fixtures = [];
  const groups = [];
  const conflicts = [];
  const issues = [];
  const complete = fixture => ['complete', 'bye', 'cancelled'].includes(fixture.status);
  const sideName = id => id ? names.get(id) || 'Unavailable player' : '';
  const supportedResult = (result, a, b) => result.player1_id === a && result.player2_id === b &&
    [a, b].includes(result.winner_id);

  function fixture(id, label, phase, round, group, a, b, withdrawnMatch = false, meeting = null,
    stage = phase === 'group' ? 'league' : phase) {
    const result = results.get(id) || null;
    const item = { id, label, phase, stage, round, group, meeting, player1_id: a || '', player2_id: b || '',
      player1: sideName(a), player2: sideName(b), result, status: upcoming ? 'scheduled' : 'waiting' };
    if (result) {
      const beforeStart = scorecard && hasEventDate && (upcoming ||
        (/^\d{4}-\d{2}-\d{2}$/.test(result.date) && result.date < event.date));
      if (beforeStart || cancelled.has(id) || !a || !b || !supportedResult(result, a, b)) {
        item.status = 'conflict';
        conflicts.push({ fixture_id: id, label, match_id: result.match_id,
          reason: beforeStart ? 'Results can only be recorded on or after the competition date.' :
            'The saved result belongs to a different fixture pairing or a cancelled fixture.' });
      } else {
        item.status = result.status === 'pending' ? 'pending' : 'complete';
        if (item.status === 'complete') {
          item.winner_id = result.winner_id;
          item.loser_id = result.winner_id === a ? b : a;
        }
      }
    } else if (withdrawnMatch || cancelled.has(id)) {
      item.status = 'cancelled';
    } else if (a !== undefined && b !== undefined) {
      if (a && b) item.status = upcoming ? 'scheduled' : 'ready';
      else {
        item.status = 'bye';
        item.winner_id = a || b || null;
        item.loser_id = null;
      }
    }
    fixtures.push(item);
    return item;
  }

  function leagueTable(ids, groupFixtures, groupName, settled) {
    const standings = ids.map(id => ({ id, name: names.get(id), played: 0, wins: 0, losses: 0,
      points: 0, rounds_for: 0, rounds_against: 0, slaps_for: 0, slaps_against: 0,
      withdrawn: withdrawn.has(id) || lateWithdrawn.has(id), qualified: false }));
    const positions = new Map(standings.map(row => [row.id, row]));
    const scored = groupFixtures.filter(game => game.status === 'complete');
    for (const game of scored) {
      for (const side of [1, 2]) {
        const row = positions.get(game['player' + side + '_id']);
        const opposite = 3 - side;
        const won = game.winner_id === row.id;
        row.played++;
        row.wins += Number(won);
        row.losses += Number(!won);
        row.points += won ? event.win_points : event.loss_points;
        row.rounds_for += Number(game.result['player' + side + '_games'] || 0);
        row.rounds_against += Number(game.result['player' + opposite + '_games'] || 0);
        row.slaps_for += Number(game.result['player' + side + '_slaps'] || 0);
        row.slaps_against += Number(game.result['player' + opposite + '_slaps'] || 0);
      }
    }
    for (const row of standings) {
      row.rounds = row.rounds_for - row.rounds_against;
      row.slaps = row.slaps_for - row.slaps_against;
      row.tiebreak = row.rounds + row.slaps;
      row.ppg = row.played ? row.points / row.played : null;
    }
    let cohorts = [standings];
    for (const rule of ['points', ...(event.tiebreak || [])]) {
      cohorts = cohorts.flatMap(cohort => {
        const values = new Map();
        if (rule === 'head_to_head') {
          const set = new Set(cohort.map(row => row.id));
          const mutual = scored.filter(game => set.has(game.player1_id) && set.has(game.player2_id));
          const expected = meetings * cohort.length * (cohort.length - 1) / 2;
          if (mutual.length !== expected) return [cohort];
          for (const game of mutual) values.set(game.winner_id, (values.get(game.winner_id) || 0) + 1);
        }
        const buckets = new Map();
        for (const row of cohort) {
          const value = rule === 'head_to_head' ? values.get(row.id) || 0 :
            rule === 'differential' ? row.tiebreak : row[rule];
          if (!buckets.has(value)) buckets.set(value, []);
          buckets.get(value).push(row);
        }
        return [...buckets].sort((a, b) => b[0] - a[0]).map(entry => entry[1]);
      });
    }
    const seeding_ties = [];
    const tieResolutions = (event.tie_resolutions || []).filter(resolution => resolution.group === groupName);
    const ranked = [];
    const limit = event.format === 'round_robin' ? 1 : qualifyCount;
    let rank = 1;
    let eligibleBefore = 0;
    for (const cohort of cohorts) {
      const eligible = event.format === 'round_robin' ? cohort : cohort.filter(row => !withdrawn.has(row.id));
      const eligibleIds = new Set(eligible.map(row => row.id));
      const affectsSeeding = settled && eligible.length > 1 && eligibleBefore < limit;
      const decision = affectsSeeding && tieResolutions.find(resolution =>
        Array.isArray(resolution.player_ids) && resolution.player_ids.length === eligibleIds.size &&
        new Set(resolution.player_ids).size === eligibleIds.size && resolution.player_ids.every(id => eligibleIds.has(id)));
      if (decision) {
        for (const [offset, id] of decision.player_ids.entries()) {
          const row = positions.get(id);
          row.rank = rank + offset;
          ranked.push(row);
        }
        for (const row of cohort.filter(row => !eligibleIds.has(row.id))) {
          row.rank = rank + eligibleIds.size;
          ranked.push(row);
        }
      } else {
        if (affectsSeeding) seeding_ties.push({ rank, player_ids: [...eligibleIds] });
        for (const row of cohort) {
          row.rank = rank;
          ranked.push(row);
        }
      }
      eligibleBefore += eligible.length;
      rank += cohort.length;
    }
    return { standings: ranked, seeding_ties };
  }

  let seeds = participantIds.map(id => withdrawn.has(id) ? null : id);
  if (event.format !== 'knockout') {
    const lists = event.group_members || Array.from({ length: groupCount }, (_, index) =>
      participantIds.filter((id, position) => position % groupCount === index));
    const groupPlans = lists.map((ids, index) => ({ ids, games: [],
      name: lists.length === 1 ? 'League' : 'Group ' + (index + 1) }));
    for (let meeting = 1; meeting <= meetings; meeting++) {
      for (const [index, { ids, games, name }] of groupPlans.entries()) {
        for (let first = 0; first < ids.length; first++) {
          for (let second = first + 1; second < ids.length; second++) {
            const id = `g-${index + 1}-${first + 1}-${second + 1}${meeting === 1 ? '' : `-m${meeting}`}`;
            const [a, b] = meeting % 2 ? [ids[first], ids[second]] : [ids[second], ids[first]];
            games.push(fixture(id, name + ' · Match ' + (games.length + 1), 'group', 0, name, a, b,
              withdrawn.has(a) || withdrawn.has(b), meeting));
          }
        }
      }
    }
    for (const { ids, games, name } of groupPlans) {
      const settled = !upcoming && ids.length > 0 && games.every(complete);
      groups.push({ name, complete: settled, ...leagueTable(ids, games, name, settled) });
    }
    if (event.format === 'groups_knockout') {
      const slots = groups.map(group => {
        if (!group.complete) return Array.from({ length: qualifyCount });
        const active = group.standings.filter(row => !withdrawn.has(row.id));
        const qualified = [];
        for (let index = 0; index < qualifyCount; index++) {
          const row = active[index];
          if (!row) qualified.push(null);
          else if (active.filter(other => other.rank === row.rank).length > 1) {
            const first = active.findIndex(other => other.rank === row.rank);
            const size = active.filter(other => other.rank === row.rank).length;
            row.qualified = first + size <= qualifyCount;
            if (!issues.includes(group.name + ' has an unresolved seeding tie.'))
              issues.push(group.name + ' has an unresolved seeding tie.');
            qualified.push(undefined);
          } else {
            row.qualified = true;
            qualified.push(row.id);
          }
        }
        return qualified;
      });
      seeds = participantIds.length ? Array.from({ length: qualifyCount }, (_, i) => slots.map(group => group[i])).flat() : [];
    }
  }

  const finalStandings = [];
  const placed = new Set();
  function place(id, rank) {
    if (!id || placed.has(id)) return;
    placed.add(id);
    finalStandings.push({ id, name: sideName(id), rank });
  }

  let winnerId = null;
  let finished = false;
  if (event.format === 'round_robin') {
    finished = participantIds.length >= 2 && groups.every(group => group.complete);
    const ordered = groups[0]?.standings || [];
    if (finished) {
      for (const row of ordered) place(row.id, row.rank);
      if (ordered.length && ordered.filter(row => row.rank === 1).length === 1) winnerId = ordered[0].id;
      else issues.push('First place is tied under the configured tiebreaks.');
    }
  } else if (seeds.length) {
    let order = [1, 2];
    while (order.length < seeds.length) {
      const next = order.length * 2;
      order = order.flatMap(seed => [seed, next + 1 - seed]);
    }
    if (scorecard && seeds.length === 4) order = [1, 3, 2, 4];
    if (configuredPairs.length) {
      const configured = configuredPairs.flat();
      const valid = configuredPairs.length === order.length / 2 && configuredPairs.every(pair =>
        Array.isArray(pair) && pair.length === 2 && pair.some(seed => seed <= seeds.length)) &&
        new Set(configured).size === order.length && configured.every(seed =>
          Number.isInteger(seed) && seed >= 1 && seed <= order.length);
      if (valid) order = configured;
      else issues.push('The configured seed pairings exceed the available bracket or repeat a seed.');
    }
    firstRoundSeedPairs = order.filter((_, index) => index % 2 === 0).map((seed, index) => [seed, order[index * 2 + 1]]);
    const initial = order.map(seed => seed > seeds.length ? null : seeds[seed - 1]);
    const rounds = [];
    for (let slots = initial, round = 1; slots.length > 1; round++) {
      const games = [];
      const [name, stage] = {
        2: ['Final', 'final'], 4: ['Semifinal', 'semi_final'], 8: ['Quarterfinal', 'quarter_final']
      }[slots.length] || ['Round of ' + slots.length, 'knockout'];
      for (let index = 0; index < slots.length; index += 2) {
        const id = 'k-' + round + '-' + (index / 2 + 1);
        let a = slots[index], b = slots[index + 1];
        if (!results.has(id)) {
          if (lateWithdrawn.has(a)) a = null;
          if (lateWithdrawn.has(b)) b = null;
        }
        games.push(fixture(id, name + (slots.length > 2 ? ' ' + (index / 2 + 1) : ''),
          'knockout', round, '', a, b, false, null, stage));
      }
      rounds.push(games);
      slots = games.map(game => game.winner_id);
    }
    const final = rounds[rounds.length - 1][0];
    const semis = rounds[rounds.length - 2];
    let bronze;
    if (event.third_place && semis) {
      bronze = fixture('third-place', 'Third-place playoff', 'third_place', rounds.length,
        '', semis[0].loser_id, semis[1].loser_id);
    }
    finished = !upcoming && Boolean(final.winner_id) && (bronze ? complete(bronze) : true);
    if (finished) {
      winnerId = final.winner_id;
      place(winnerId, 1);
      place(final.loser_id, 2);
      if (bronze) {
        place(bronze.winner_id, 3);
        place(bronze.loser_id, 4);
      }
      for (const games of rounds.slice(0, -1).reverse()) {
        for (const game of games) place(game.loser_id, games.length + 1);
      }
      const remaining = groups.flatMap(group => group.standings.filter(row => !placed.has(row.id)));
      if (groups.length === 1) {
        const offset = placed.size;
        const start = Math.min(...remaining.map(row => row.rank));
        for (const row of remaining) place(row.id, offset + row.rank - start + 1);
      } else if (remaining.length) {
        const offset = placed.size + 1;
        for (const row of remaining) place(row.id, offset);
      }
    }
  }

  const known = new Set(fixtures.map(game => game.id));
  for (const result of results.values()) {
    if (!known.has(result.fixture_id)) conflicts.push({ fixture_id: result.fixture_id, label: 'Removed fixture',
      match_id: result.match_id, reason: 'This saved result no longer has a fixture in the competition.' });
  }
  if (conflicts.length) issues.push('Saved results conflict with the competition schedule.');
  const played = fixtures.filter(game => game.status === 'complete');
  const sum = keys => played.reduce((total, game) => total + keys.reduce((score, key) =>
    score + Number(game.result[key] || 0), 0), 0);
  return { managed: true, format: event.format, location: event.location || '', participants,
    withdrawn_ids: [...withdrawn, ...lateWithdrawn], groups, fixtures, issues, conflicts,
    status: upcoming ? 'scheduled' : finished && !conflicts.length ? 'completed' : played.length || results.size ? 'in_progress' : 'scheduled',
    final_standings: finished && !conflicts.length ? finalStandings : [],
    winner: finished && winnerId && !conflicts.length ? { id: winnerId, name: sideName(winnerId) } : null,
    format_rules: { group_count: event.group_count, qualify_per_group: event.qualify_per_group,
      win_points: event.win_points, loss_points: event.loss_points, tiebreak: event.tiebreak,
      match_rules: event.match_rules, third_place: event.third_place, elo_eligible: event.elo_eligible,
      referee_required: event.referee_required === true || event.elo_eligible === true,
      scorecard, meetings_per_pair: meetings, seed_pairs: configuredPairs, first_round_seed_pairs: firstRoundSeedPairs },
    stats: { played: played.length, rated: played.filter(game => game.result.elo_applied).length,
      rounds: sum(['player1_games', 'player2_games']), slaps: sum(['player1_slaps', 'player2_slaps']) } };
}
