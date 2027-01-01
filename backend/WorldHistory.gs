// Server-side reconstruction. Recorded snapshots are evidence, never a request
// to change a match, a player's rating or the prediction model.
function slapsBuildRankHistory_(source, previous = {}) {
  const { today, ratings, matches, directory = [], controls = [], removed = [] } = source;
  const key = value => String(value || '').normalize('NFC').trim().toLowerCase().replace(/\s+/g, ' ');
  const numeric = n => n !== '' && n != null && Number.isSafeInteger(Number(n)) ? Number(n) : null;
  const valid = d => /^\d{4}-\d{2}-\d{2}$/.test(d) && Number.isFinite(Date.parse(d)) &&
    new Date(d).toISOString().slice(0, 10) === d;
  const plus = (d, n) => new Date(Date.parse(d) + n * 86400000).toISOString().slice(0, 10);
  if (!valid(today)) throw Error('Invalid ranking date');
  const problems = [];
  const report = (kind, details) => problems.push({ kind, ...details });
  const live = new Map(ratings.map(row => [key(row.player_name), row]));
  if (live.size !== ratings.length) throw Error('Duplicate standing');
  const links = new Map();
  const names = new Map();
  const remember = name => {
    if (key(name) && !names.has(key(name))) names.set(key(name), name.trim());
  };
  ratings.forEach(row => remember(row.player_name));
  for (const row of directory) {
    remember(row.name);
    for (const alias of row.aliases || []) {
      const from = key(alias);
      if (from === key(row.name)) continue;
      if (links.has(from) && links.get(from) !== key(row.name)) throw Error('Ambiguous player alias');
      links.set(from, key(row.name));
    }
  }
  // A linked source with its own standing retains its independent Elo chain.
  // A spelling change with no separate rating is part of the same chain.
  const resolve = name => live.has(key(name)) ? key(name) : links.get(key(name)) || key(name);
  for (const row of removed) remember(row.player_name);
  for (const row of matches) for (const name of [row.player1, row.player2]) {
    if (!links.has(key(name))) remember(name);
  }
  const registry = new Map(previous.registry || []);
  const reserved = new Set(registry.values());
  let next = reserved.size + 1;
  const players = [];
  const indices = new Map();
  for (const [n, name] of names) {
    if (links.has(n) && !live.has(n)) continue;
    const aliases = [...links].filter(([k, v]) => v === n && !live.has(k)).map(([k]) => k);
    let id = registry.get(n) || aliases.map(k => registry.get(k)).find(Boolean);
    if (!id) {
      while (reserved.has('p' + next)) next++;
      id = 'p' + next++;
      reserved.add(id);
    }
    for (const k of [n, ...aliases]) registry.set(k, id);
    indices.set(n, players.length);
    players.push({ id, name, standing: live.get(n), linked: links.has(n), count: 0 });
  }
  if (new Set(players.map(p => p.id)).size !== players.length) throw Error('Player ID collision');
  const index = name => indices.get(resolve(name));
  const dates = new Map();
  function on(date) {
    if (!dates.has(date)) dates.set(date, { matches: [], activity: new Set(), controls: [] });
    return dates.get(date);
  }
  const corrections = new Map();
  for (const control of controls) {
    if (!valid(control.date)) throw Error('Invalid ranking event date');
    if (control.type === 'match') {
      if (corrections.has(+control.match_id)) throw Error('Duplicate match override');
      corrections.set(+control.match_id, control);
    } else {
      const i = index(control.player);
      if (i == null || !['exclude', 'restore', 'adjust'].includes(control.type)) throw Error('Invalid ranking event');
      if (control.type === 'adjust' && numeric(control.elo) == null) throw Error('Invalid rating adjustment');
      if (control.date <= today) on(control.date).controls.push({ ...control, i });
      if (control.type !== 'adjust') players[i].hasEvent = true;
    }
  }
  const ids = new Set(), games = [];
  const invalidStatus = row => /^(void(ed)?|invalid(ated)?|cancelled|deleted|unofficial|forfeit|training)$/i.test(String(row.status || '').trim());
  const stamps = [];
  const observed = new Map(previous.stamps || []);
  let unknown = false;
  for (const row of matches) {
    if (invalidStatus(row)) continue;
    const id = numeric(row.match_id);
    if (id == null || id < 1 || ids.has(id)) throw Error('Missing or duplicate match ID');
    ids.add(id);
    const override = corrections.get(id);
    const date = override?.date || row.played_date || row.date;
    const sides = [index(row.player1), index(row.player2)];
    const rated = String(row.elo_applied).toLowerCase();
    if (!valid(date) || sides.some(i => i == null) || sides[0] === sides[1] || !['true', 'false'].includes(rated)) {
      report('invalid-record', { id });
      unknown = true;
      continue;
    }
    if (date > today) { report('future', { id, date }); continue; }
    on(plus(date, 270));
    if (rated === 'false') {
      // The live activity policy counts the day only. Ignore scores and Elo.
      sides.forEach(i => on(date).activity.add(i));
      continue;
    }
    sides.forEach(i => players[i].count++);
    const fields = suffix => [1, 2].map(s => numeric(row['p' + s + '_elo_' + suffix]));
    const before = fields('before'), after = fields('after'), delta = fields('delta');
    const winner = index(row.winner);
    const invalid = !sides.includes(winner) || before.includes(null) || after.includes(null);
    if (invalid) report('incomplete-snapshot', { id });
    if (delta.some((v, j) => v != null && v !== after[j] - before[j])) report('delta', { id });
    // Distinct observations of today's official table establish publication
    // order. Never order a historical import by its upload time.
    const prior = observed.get(id);
    const stamp = prior?.date === date ? prior.batch :
      date === today && previous.as_of && id > previous.lastId ? (previous.batch || 0) + 1 : null;
    if (stamp != null) stamps.push([id, { date, batch: stamp }]);
    const timestamp = Date.parse(row.played_at || '');
    games.push({ id, date, sides, before, after, winner, invalid,
      time: Number.isFinite(timestamp) ? timestamp : null, sequence: numeric(override?.sequence ?? row.sequence),
      stamp, stage: row.stage, competition: row.competition_name });
  }

  // Only move a contradictory earlier entry into a provisional window when
  // both input ratings point to later outputs. Keep both original dates.
  const outputs = new Map();
  for (const g of games) g.sides.forEach((i, j) => {
    const token = i + ':' + g.after[j];
    if (!outputs.has(token)) outputs.set(token, []);
    outputs.get(token).push(g);
  });
  const intervals = [];
  for (const g of games) {
    const parents = g.sides.map((i, j) => (outputs.get(i + ':' + g.before[j]) || []).filter(h => h !== g &&
      h.before[h.sides.indexOf(i)] !== g.before[j]));
    let date = g.date;
    if (!g.invalid && !corrections.has(g.id) && parents.every(a => a.length)) {
      const earlier = g.before.includes(1000) || parents.some(a => a.some(h => h.date <= g.date));
      if (!earlier) {
        date = parents.map(a => a.map(h => h.date).sort()[0]).sort().pop();
        intervals.push([g.date, date]);
        report('date-conflict', { id: g.id, date: g.date, through: date });
        on(g.date);
        on(plus(date, 270));
      }
    }
    on(date).matches.push(g);
  }
  for (const row of directory) {
    const p = players[index(row.name)];
    if (row.archived && !p.hasEvent) {
      report('undated-exclusion', { player: p.id });
      p.uncertain = true;
    }
  }
  for (const p of players) {
    const saved = p.standing || removed.find(row => key(row.player_name) === key(p.name));
    p.saved = saved;
    p.excess = saved ? Number(saved.games_played) - p.count : 0;
    if (p.excess) report('count', { player: p.id, observed: p.count, official: saved.games_played });
    if ((!p.standing || p.linked) && p.count >= 5 && !p.hasEvent) {
      p.uncertain = true;
      report('unresolved-membership', { player: p.id });
    }
  }
  // Persist the observed row order for ties. Older ties without an observed
  // order get a range, even when today's order happens to look plausible.
  const orders = (previous.orders || []).map(o => ({ ...o }));
  const order = players.filter(p => p.standing).map(p => p.id);
  if (!orders.length || orders[orders.length - 1].ids.join() !== order.join()) {
    if (orders.length && orders[orders.length - 1].date === today) orders.pop();
    orders.push({ date: today, ids: order });
  }
  const events = [];
  const best = players.map(() => ({ possible: Infinity, guaranteed: Infinity }));
  const byId = new Map(players.map((p, i) => [p.id, i]));
  let state = players.map(() => ({ elo: 1000, games: 0, active: '', excluded: false }));
  let previousRows = [];
  let tieOrder = new Map(), date, windowStart;
  function status(s, i) {
    if (s.excluded || (players[i].linked && !players[i].hasEvent)) return 'excluded';
    if (s.games < 5) return 'unranked';
    return s.games <= 15 && s.active && plus(s.active, 270) <= date ? 'inactive' : 'ranked';
  }
  function table(current) {
    const rows = current.map((s, i) => ({ i, elo: s.elo, games: s.games, status: status(s, i), rank: null }));
    const ranked = rows.filter(r => r.status === 'ranked').sort((a, b) => b.elo - a.elo ||
      (tieOrder.get(a.i) ?? a.i) - (tieOrder.get(b.i) ?? b.i));
    const uncertain = ranked.filter(r => players[r.i].uncertain || current[r.i].unknown);
    for (let start = 0; start < ranked.length;) {
      let end = start + 1;
      while (end < ranked.length && ranked[end].elo === ranked[start].elo) end++;
      const tie = end > start + 1 && ranked.slice(start, end).some(r => !tieOrder.has(r.i));
      for (let j = start; j < end; j++) {
        const r = ranked[j];
        r.rank = j + 1;
        const below = uncertain.filter(o => o.i !== r.i && o.elo >= r.elo &&
          (players[o.i].uncertain || (current[o.i].min ?? -Infinity) <= r.elo));
        const above = uncertain.filter(o => o.i !== r.i && o.elo < r.elo &&
          (current[o.i].max ?? Infinity) >= r.elo);
        r.low = Math.max(1, (tie ? start : j) + 1 - below.length);
        r.high = players[r.i].uncertain || current[r.i].unknown ? Infinity : (tie ? end : j + 1) + above.length;
      }
      start = end;
    }
    return { rows, total: ranked.length };
  }

  function observe(i, low, high, first = date) {
    const record = best[i];
    if (low < record.possible) { record.possible = low; record.earliest = first; }
    if (high < record.guaranteed) { record.guaranteed = high; record.date = date; }
  }
  function publish(cause, certain, final, originalDate) {
    const { rows, total } = table(state);
    const changes = [];
    for (const r of rows) {
      const was = previousRows[r.i];
      const verified = !unknown && !players[r.i].uncertain && !state[r.i].unknown && r.low === r.high;
      r.verified = verified;
      if (!was && !r.games && !state[r.i].excluded) continue;
      if (was && was.rank === r.rank && was.elo === r.elo && was.games === r.games &&
          was.status === r.status && was.verified === verified) continue;
      changes.push([players[r.i].id, r.rank, was?.rank ?? null, r.elo, r.games, r.status, verified]);
    }
    previousRows = rows;
    events.push({ date, cause, total, certain, final, changes, ...(originalDate && originalDate !== date ? { originalDate } : {}) });
    return rows;
  }
  const eligibility = cause => {
    const rows = publish(cause, !windowStart, true);
    for (const r of rows) if (r.rank) observe(r.i, r.low, windowStart ? Infinity : r.high, windowStart || date);
  };
  const played = (current, g) => {
    const result = current.slice();
    g.sides.forEach((i, j) => {
      const s = current[i];
      result[i] = { ...s, elo: g.after[j] ?? s.elo, games: s.games + 1, active: date,
        unknown: g.invalid };
    });
    return result;
  };
  function audit(g) {
    if (g.invalid) return;
    for (const [j, i] of g.sides.entries()) {
      if (state[i].elo !== g.before[j]) report('chain', { id: g.id, player: players[i].id,
        prior: state[i].elo, before: g.before[j] });
    }
    // Older deployments used other rules. The signed-off before/after pair
    // is the primary source for those games. Validate the current era using
    // the same server function and counts rolled back from today's standings.
    if (date < '2026-02-04') return;
    const input = g.sides.map((i, j) => ({ elo: g.before[j], games_played: state[i].games + players[i].excess }));
    const calculated = slapsLegacyEloV27(input[0], input[1], g.winner === g.sides[0]);
    if (calculated.some((v, j) => v !== g.after[j])) report('formula', { id: g.id });
  }

  // Each node represents a set of completed matches, not a permutation.
  // With continuous snapshots the set uniquely determines every rating.
  // Discard dead ends, then bound the best rank over ALL surviving paths.
  function solve(group, useStages, opening = state) {
    const stages = ['league', 'round_of_32', 'round_of_16', 'quarter_final', 'semi_final', 'third_place', 'final'];
    const requires = group.map(g => group.filter(h => {
      if (h.time != null && g.time != null && h.time !== g.time) return h.time < g.time;
        if (h.sequence != null && g.sequence != null && h.sequence !== g.sequence) return h.sequence < g.sequence;
        if (h.stamp != null && g.stamp != null && h.stamp !== g.stamp) return h.stamp < g.stamp;
      return useStages && h.competition && h.competition === g.competition &&
        stages.includes(h.stage) && stages.indexOf(h.stage) < stages.indexOf(g.stage);
    }));
    const memo = new Map();
    const limit = new Error('Too many independent match sequences');
    function visit(left, current) {
      const token = left.map(g => g.id).join(',');
      if (memo.has(token)) return memo.get(token);
      if (memo.size >= 5000) throw limit;
      const edges = [];
      const node = { edges };
      memo.set(token, node);
      for (const g of left) {
        if (g.invalid || requires[group.indexOf(g)].some(h => left.includes(h)) ||
            !g.sides.every((i, j) => current[i].elo === g.before[j])) continue;
        const next = visit(left.filter(h => h !== g), played(current, g));
        if (next) edges.push({ g, next });
      }
      if (left.length && !edges.length) { memo.set(token, null); return null; }
      const rows = left.length === group.length ? [] : table(current).rows;
      node.low = [];
      node.high = [];
      for (let i = 0; i < players.length; i++) {
        let low = Infinity, high = edges.length ? 0 : Infinity;
        for (const { next } of edges) {
          low = Math.min(low, next.low[i]);
          high = Math.max(high, next.high[i]);
        }
        node.low.push(Math.min(low, rows[i]?.low ?? Infinity));
        node.high.push(Math.min(high, rows[i]?.high ?? Infinity));
      }
      return node;
    }
    try { return visit(group, opening); }
    catch (error) {
      if (error !== limit) throw error;
      report('search-limit', { date });
      return null;
    }
  }

  // Cache only fully solved days. A corrected source, eligibility state,
  // sequence or tie order changes the key and invalidates the whole suffix.
  const proofs = [];
  const savedDays = new Map((previous.proofs || []).map(item => [item.date, item]));
  let reuse = true;
  function replay(group, closes) {
    group.sort((a, b) => a.id - b.id);
    const signature = JSON.stringify([date, group, windowStart, closes, [...tieOrder],
      state.map((s, i) => [players[i].id, players[i].linked, !!players[i].hasEvent, !!players[i].uncertain,
        players[i].excess, s.elo, s.games, s.active, s.excluded, !!s.unknown])]);
    const hash = source.digest ? source.digest(signature) : signature;
    const saved = savedDays.get(date);
    if (reuse && saved && saved.hash === hash) {
      proofs.push(saved);
      for (const [i, low, high] of saved.bounds) observe(i, low, high ?? Infinity);
      for (const [id, certain, last] of saved.path) {
        const g = group.find(item => item.id === id);
        audit(g);
        state = played(state, g);
        publish('match:' + id, certain, last);
      }
      if (saved.ambiguous.length) report('order', { date, ids: saved.ambiguous });
      return;
    }
    if (saved || !previous.as_of || date > previous.as_of) reuse = false;
    let root = solve(group, true);
    const cacheable = root && !windowStart;
    if (!root && group.some(g => g.stage)) {
      root = solve(group, false);
      if (root) report('stage-conflict', { date, ids: group.map(g => g.id) });
    }
    if (!root && !group.some(g => g.invalid)) {
      // A player's first snapshot on a new day may start at an unexplained
      // value. If the edges have exactly one possible starting value, we can
      // still verify what follows. Until the first match, keep that player
      // uncertain and bound all positions their missing adjustment can affect.
      const opening = state.slice();
      for (const i of new Set(group.flatMap(g => g.sides))) {
        const balance = new Map();
        for (const g of group) {
          const j = g.sides.indexOf(i);
          if (j < 0) continue;
          balance.set(g.before[j], (balance.get(g.before[j]) || 0) + 1);
          balance.set(g.after[j], (balance.get(g.after[j]) || 0) - 1);
        }
        const initial = [...balance].filter(([, n]) => n > 0);
        if (initial.length === 1 && initial[0][1] === 1 && initial[0][0] !== state[i].elo && state[i].games) {
          const elo = initial[0][0];
          opening[i] = { ...state[i], elo, unknown: true,
            min: Math.min(elo, state[i].elo), max: Math.max(elo, state[i].elo) };
        }
      }
      if (opening.some((s, i) => s !== state[i])) {
        root = solve(group, true, opening);
        if (root) {
          for (const [i, s] of opening.entries()) if (s !== state[i]) {
            // Retain the prior snapshot in the illustrative sequence until
            // the player actually competes. Do not create a phantom match.
            state[i] = { ...s, elo: state[i].elo };
            if (status(s, i) === 'ranked') {
              const rivals = state.filter((o, j) => i !== j && status(o, j) === 'ranked' &&
                !o.unknown && o.elo > Math.max(s.elo, state[i].elo));
              observe(i, rivals.length + 1, Infinity, windowStart || date);
            }
          }
        }
      }
    }
    if (root) {
      const path = [];
      root.low.forEach((low, i) => observe(i, low, windowStart ? Infinity : root.high[i], windowStart || date));
      let node = root, frontier = new Set([root]);
      const ambiguous = new Set();
      while (node.edges.length) {
        const { g, next } = node.edges[0];
        const edges = [...frontier].flatMap(item => item.edges);
        const unique = edges.length === 1;
        if (!unique) edges.forEach(edge => ambiguous.add(edge.g.id));
        frontier = new Set(edges.map(edge => edge.next));
        audit(g);
        state = played(state, g);
        // An uncertain step can still end at a uniquely established daily table.
        const last = !next.edges.length;
        path.push([g.id, unique, last]);
        const rows = publish('match:' + g.id, unique && !windowStart, last && (!windowStart || closes), g.date);
        if (last && closes) for (const r of rows) if (r.rank) observe(r.i, r.low, r.high);
        node = next;
      }
      const ids = [...ambiguous].sort((a, b) => a - b);
      if (ids.length) report('order', { date, ids });
      if (cacheable) {
        const bounds = root.low.flatMap((low, i) => low === Infinity ? [] :
          [[i, low, root.high[i] === Infinity ? null : root.high[i]]]);
        proofs.push({ date, hash, path, bounds, ambiguous: ids });
      }
      return;
    }

    // A gap can make the exact path unknowable. Bound the best possible
    // position by counting opponents guaranteed to stay above the player.
    // Never certify an intermediate position from the illustrative ordering.
    report('unresolved-order', { date, ids: group.map(g => g.id) });
    const limits = state.map((s, i) => {
      const own = group.filter(g => g.sides.includes(i));
      const values = [s.elo, ...own.flatMap(g => {
        const j = g.sides.indexOf(i);
        return [g.before[j], g.after[j]];
      })];
      return { min: values.includes(null) ? -Infinity : Math.min(...values),
        max: values.includes(null) ? Infinity : Math.max(...values),
        always: status(s, i) === 'ranked' && !s.unknown && !players[i].uncertain,
        possible: !s.excluded && s.games + own.length >= 5 && (own.length || status(s, i) === 'ranked') };
    });
    limits.forEach((r, i) => {
      if (r.possible) observe(i, 1 + limits.filter(o => o.always && o.min > r.max).length, Infinity, windowStart || date);
    });
    const remaining = group.slice();
    const broken = new Set();
    while (remaining.length) {
      // Prefer snapshot continuity. Never jump over an available predecessor.
      const ready = remaining.filter(g => g.sides.every((i, j) => state[i].elo === g.before[j]));
      const options = ready.length ? ready : remaining.filter(g => !remaining.some(h => h !== g &&
        h.sides.some((i, j) => g.sides.includes(i) && h.after[j] === g.before[g.sides.indexOf(i)])));
      const g = (options.length ? options : remaining).slice().sort((a, b) =>
        (a.time ?? Infinity) - (b.time ?? Infinity) || (a.sequence ?? Infinity) - (b.sequence ?? Infinity) || a.id - b.id)[0];
      remaining.splice(remaining.indexOf(g), 1);
      g.sides.forEach((i, j) => { if (g.invalid || state[i].elo !== g.before[j]) broken.add(i); });
      audit(g);
      state = played(state, g);
      if (!remaining.length) {
        for (const i of broken) {
          const future = games.filter(h => h.date > date && h.sides.includes(i)).map(h => h.date).sort()[0];
          const corroborated = future ? games.some(h => h.date === future && h.sides.includes(i) &&
            h.before[h.sides.indexOf(i)] === state[i].elo) : players[i].saved?.elo === state[i].elo;
          if (!corroborated) state[i] = { ...state[i], unknown: true };
        }
      }
      const final = !remaining.length && (!windowStart || closes);
      const rows = publish('match:' + g.id, false, final, g.date);
      if (final) for (const r of rows) if (r.rank) observe(r.i, r.low, r.high);
    }
  }

  for (date of [...dates.keys()].filter(d => d <= today).sort()) {
    const day = dates.get(date);
    const period = intervals.filter(([start, end]) => start <= date && date <= end);
    windowStart = period.map(([d]) => d).sort()[0];
    const closes = period.length && period.every(([, end]) => end === date);
    const priorOrder = orders.filter(o => o.date <= date).pop();
    tieOrder = new Map((priorOrder?.ids || []).map((id, n) => [byId.get(id), n]));
    if (windowStart === date && !day.matches.length) publish('date-conflict', false, false);
    if (state.some((s, i) => status(s, i) === 'inactive' && plus(s.active, 270) === date)) eligibility('inactivity');
    for (const c of day.controls) {
      const s = state[c.i];
      if (c.type === 'adjust') s.elo = Number(c.elo);
      else s.excluded = c.type === 'exclude';
      eligibility(c.type + ':' + players[c.i].id);
    }
    let reactivated = false;
    for (const i of day.activity) {
      if (status(state[i], i) === 'inactive' && !day.matches.some(g => g.sides.includes(i))) reactivated = true;
      if (!day.matches.some(g => g.sides.includes(i))) state[i].active = date;
    }
    if (reactivated) eligibility('activity');
    if (day.matches.length) replay(day.matches, closes);
  }

  date = today;
  tieOrder = new Map(players.map((p, i) => [i, i]));
  const restored = table(state).rows;
  const current = [];
  // Independent read of the live leaderboard. Differences are reported,
  // never repaired by copying today's values into historical matches.
  const active = new Map();
  for (const row of matches) {
    const d = row.played_date || row.date;
    if (!valid(d) || d > today || invalidStatus(row)) continue;
    for (const name of [row.player1, row.player2]) if (d > (active.get(key(name)) || '')) active.set(key(name), d);
  }
  const archived = new Set(directory.filter(r => r.archived).map(r => key(r.name)));
  const official = ratings.filter(r => {
    const n = key(r.player_name), last = active.get(n);
    return r.games_played >= 5 && !links.has(n) && !archived.has(n) &&
      !(r.games_played <= 15 && last && plus(last, 270) <= today);
  }).sort((a, b) => b.elo - a.elo);
  for (const [i, p] of players.entries()) {
    const rank = official.indexOf(p.standing) + 1 || null;
    const s = state[i], row = restored[i];
    if (rank !== row.rank || (p.saved && s.elo !== Number(p.saved.elo))) {
      report('reconciliation', { player: p.id, rank: row.rank, official: rank, elo: s.elo, saved: p.saved?.elo ?? null });
      p.uncertain = true;
    }
    if (rank) current.push({ id: p.id, rank, elo: p.standing.elo });
  }
  current.sort((a, b) => a.rank - b.rank);
  if (unknown || problems.some(p => p.kind === 'reconciliation')) {
    // Do not label a reconstructed table as verified when its end state
    // disagrees with the independently read official list.
    if (events.length) events[events.length - 1].final = false;
  }
  const profiles = players.map((p, i) => {
    const b = best[i];
    const never = p.count < 5 && !(p.saved?.games_played >= 5);
    const confirmed = !unknown && !p.uncertain && b.guaranteed < Infinity && b.possible === b.guaranteed &&
      (!p.excess || Math.min(p.count, p.saved.games_played) > 15);
    if (confirmed && b.earliest !== b.date) report('earlier-possible', { player: p.id, from: b.earliest, confirmed: b.date });
    return { id: p.id, name: p.name, status: confirmed ? 'verified' : never && !unknown ? 'never' : 'incomplete',
      best: confirmed ? { rank: b.guaranteed, date: b.date, firstCertain: b.earliest === b.date } : null };
  });
  return { as_of: today, profiles, events, current, problems, orders, registry: [...registry], proofs,
    stamps, batch: Math.max(previous.batch || 0, ...stamps.map(([, s]) => s.batch)),
    lastId: Math.max(previous.lastId || 0, ...ids) };
}
