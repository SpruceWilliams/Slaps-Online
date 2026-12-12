window.createSlapsLegacyReads = function (read, { storage, endpoint = '', refresh = false, requireApi = false, readSheet } = {}) {
  const lists = new Map();
  const sheetLists = new Map();
  const cacheAge = 60000;
  const cachePrefix = 'slaps-legacy-results-v10:' + endpoint + ':';
  const requireApiKey = cachePrefix + 'after-write';
  const publicFields = {
    matches: ('match_id date played_date status player1 player2 winner player1_games player2_games player1_slaps player2_slaps ' +
      'player1_yellow player1_red player2_yellow player2_red referee match_type competition_name stage elo_applied ' +
      'p1_elo_before p2_elo_before p1_elo_after p2_elo_after p1_elo_delta p2_elo_delta ' +
      'player1_id player2_id winner_id duration_seconds competition_id identity_review').split(' '),
    ratings: ['player_name', 'elo', 'games_played', 'flag', 'form5'],
    rating_activity: ['match_id', 'date', 'played_date', 'player1', 'player2', 'winner', 'elo_applied', 'player1_games', 'player2_games',
      'player1_id', 'player2_id', 'winner_id', 'identity_review'],
    player_details: ['player_name', 'nationality', 'aliases', 'elo', 'games_played', 'archived', 'player_id',
      'player_code', 'display_name', 'nickname', 'previous_ids'],
    player_links: ['player_name', 'aliases', 'archived', 'player_id', 'player_code', 'display_name', 'nickname', 'previous_ids'],
    competition_aliases: ['name', 'aliases', 'format', 'world_championship']
  };
  let matchSource;
  let normalizedMatches;
  let bypassSheet = requireApi;
  try { bypassSheet ||= Boolean(readSheet) && Number(storage?.getItem(requireApiKey)) > Date.now(); }
  catch { /* The normal read path is still available without browser storage. */ }
  const text = value => typeof value === 'string' ? value.trim() : '';
  const key = value => text(value).normalize('NFC').toLowerCase().replace(/\s+/g, ' ');
  const number = value => (typeof value === 'number' || text(value)) && Number.isFinite(Number(value)) ? Number(value) : null;
  const rated = row => row.elo_applied === true || key(row.elo_applied) === 'true';
  const rankReason = 'The public match records do not establish earlier world rankings.';

  function sheetRows(action) {
    const current = sheetLists.get(action);
    if (current?.expires > Date.now()) return current.promise;
    const entry = { expires: Infinity };
    entry.promise = Promise.resolve().then(() => readSheet(action)).then(result => {
      entry.expires = Date.now() + cacheAge;
      return result;
    }).catch(error => {
      // Avoid retrying the same unavailable projection several times on one page.
      entry.expires = Date.now() + 2000;
      throw error;
    });
    sheetLists.set(action, entry);
    return entry.promise;
  }

  function rankingForm(matches, identities, links) {
    const results = new Map();
    for (let i = matches.length - 1; i >= 0; i--) {
      const row = matches[i];
      if (!rated(row)) continue;
      const hasIds = row.player1_id && row.player2_id && row.winner_id;
      const reference = field => key(hasIds ? row[field + '_id'] : row[field]);
      const players = [reference('player1'), reference('player2')];
      const winner = reference('winner');
      if (!players[0] || !players[1] || players[0] === players[1] || !players.includes(winner)) continue;
      const shown = presentMatch(projectedMatch(row, links), identities);
      players.forEach((player, index) => {
        const own = 'player' + (index + 1), other = 'player' + (2 - index);
        // A linked profile keeps its original official rating history. Only the opponent label follows the link.
        const ledger = key(row.player1) === key(row.player2) ? identities.byId.get(row[own + '_id'])?.player_name : row[own];
        const owner = key(ledger);
        if (!owner) return;
        if (!results.has(owner)) results.set(owner, []);
        const recent = results.get(owner);
        if (recent.length < 5) recent.push({ outcome: player === winner ? 'W' : 'L', opponent: shown[other + '_label'] || shown[other],
          rounds_for: number(row[own + '_games']), rounds_against: number(row[other + '_games']) });
      });
    }
    return results;
  }

  function withRankingForm(player, results) {
    const recent = results.get(key(player.player_name)) || [];
    const outcomes = recent.map(item => item.outcome).join('');
    const form5 = player.form5 ?? outcomes.padEnd(5, '-');
    const saved = (String(form5).toUpperCase().match(/[WL]/g) || []).join('');
    return { ...player, form5, form_results: saved === outcomes ? recent : [] };
  }

  async function loadRows(action) {
    if (action === 'rating_activity') {
      if (readSheet && !bypassSheet) {
        try { return await sheetRows(action); }
        catch { /* Use the authoritative match ledger if the projection fails. */ }
      }
      return rows('matches');
    }
    if (action === 'player_links') {
      if (readSheet && !bypassSheet) {
        try {
          const directory = await sheetRows('directory_rows');
          return directory.filter(row => row.kind === 'player')
            .map(({ name, ...row }) => ({ ...row, player_name: name }));
        } catch { /* Use the authoritative player directory if the direct projection fails. */ }
      }
      return optionalRows('player_details');
    }
    if (readSheet && !bypassSheet) {
      try {
        if (action === 'matches') {
          return (await sheetRows('matches')).slice().sort((a, b) => Number(a.match_id) - Number(b.match_id));
        }
        if (action === 'ratings') {
          return (await sheetRows('rating_rows')).filter(row => Number(row.games_played) >= 5)
            .sort((a, b) => Number(b.elo) - Number(a.elo));
        }
        if (action === 'players') {
          const ratings = await sheetRows('rating_rows');
          return [...new Set(ratings.map(row => text(row.player_name)).filter(Boolean))].sort((a, b) => a.localeCompare(b));
        }
        if (action === 'player_details' || action === 'competition_aliases') {
          const directory = sheetRows('directory_rows');
          if (action === 'competition_aliases') {
            return (await directory).filter(row => row.kind === 'competition')
              .map(({ name, aliases, format, world_championship }) => ({ name, aliases, format, world_championship }));
          }
          const [ratings, entries] = await Promise.all([sheetRows('rating_rows'), directory]);
          const players = new Map(ratings.map(row => [key(row.player_name),
            { player_name: text(row.player_name), nationality: country(row.flag), aliases: [],
              elo: row.elo, games_played: row.games_played }]));
          for (const entry of entries) {
            if (entry.kind === 'player') {
              const saved = players.get(key(entry.name));
              players.set(key(entry.name), { ...saved, ...entry, player_name: saved?.player_name || entry.name,
                nationality: country(entry.nationality) });
            }
          }
          return [...players.values()].sort((a, b) => a.player_name.localeCompare(b.player_name));
        }
      } catch { /* The original API handles unavailable or incompatible sheet projections. */ }
    }
    return read(action, {});
  }

  function rows(action) {
    const cached = lists.get(action);
    if (cached && cached.expires > Date.now()) return cached.promise;
    const storageKey = cachePrefix + action;
    let saved;
    if (!refresh) {
      try { saved = JSON.parse(storage?.getItem(storageKey) || 'null'); }
      catch { /* Storage may be unavailable in this browser. */ }
    }
    if (Array.isArray(saved?.rows) && saved.expires > Date.now() && saved.expires <= Date.now() + cacheAge) {
      const entry = { promise: Promise.resolve(saved.rows), expires: saved.expires };
      lists.set(action, entry);
      return entry.promise;
    }
    const entry = { expires: Infinity };
    entry.promise = Promise.resolve().then(() => loadRows(action)).then(result => {
      if (!Array.isArray(result)) throw new Error('The public endpoint returned an unexpected response.');
      const fields = publicFields[action];
      const visible = fields ? result.map(row =>
        Object.fromEntries(fields.map(field => [field, row[field]]))) : result;
      entry.expires = Date.now() + cacheAge;
      if (lists.get(action) === entry) {
        try { storage?.setItem(storageKey, JSON.stringify({ rows: visible, expires: entry.expires })); }
        catch { /* A failed cache write does not prevent reading the results. */ }
      }
      return visible;
    }).catch(error => {
      if (lists.get(action) === entry) lists.delete(action);
      throw error;
    });
    lists.set(action, entry);
    return entry.promise;
  }

  function day(value) {
    const input = text(value);
    const iso = /^\d{4}-\d{2}-\d{2}(?=T|$)/.exec(input)?.[0];
    const local = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(input);
    const result = iso || (local ? `${local[3]}-${local[2].padStart(2, '0')}-${local[1].padStart(2, '0')}` : '');
    const time = Date.parse(result + 'T00:00:00Z');
    return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === result ? result : '';
  }

  function country(value) {
    const code = text(value).toUpperCase();
    if (/^[A-Z]{2}$/.test(code)) return code;
    const symbols = [...code].map(symbol => symbol.codePointAt(0));
    return symbols.length === 2 && symbols.every(symbol => symbol >= 0x1f1e6 && symbol <= 0x1f1ff) ?
      String.fromCharCode(...symbols.map(symbol => symbol - 0x1f1e6 + 65)) : '';
  }

  function aliasesOf(value) {
    return Array.isArray(value) ? [...new Set(value.map(text).filter(Boolean))] : [];
  }

  function resolve(records, reference) {
    const exact = records.find(record => record.id === text(reference));
    if (exact) return exact;
    const requested = key(reference);
    if (!requested) return null;
    const near = records.filter(record => key(record.id) === requested);
    if (near.length) return near.length === 1 ? near[0] : null;
    const former = records.filter(record => record.aliases?.some(alias => key(alias) === requested));
    return former.length === 1 ? former[0] : null;
  }

  function optionalRows(action) {
    return rows(action).catch(() => []);
  }

  async function identityProfiles() {
    const entries = (await optionalRows('player_links')).filter(player => text(player.player_id));
    const byLedger = new Map(entries.map(player => [key(player.player_name), player]));
    const byId = new Map(entries.map(player => [player.player_id, player]));
    const display = new Map();
    for (const player of entries) {
      const name = key(player.display_name);
      display.set(name, display.has(name) ? null : player);
      for (const previous of aliasesOf(player.previous_ids)) if (!byId.has(previous)) byId.set(previous, player);
    }
    return { byLedger, byId, display };
  }

  function playerReference(reference, identities, links) {
    const ledger = identities.byId.get(reference)?.player_name || identities.byLedger.get(key(reference))?.player_name ||
      identities.display.get(key(reference))?.player_name || reference;
    return links.get(key(ledger)) || ledger;
  }

  function presentPlayer(player, identities) {
    if (!player) return player;
    const ledger = player.player_name || player.name;
    const identity = identities.byLedger.get(key(ledger));
    if (!identity) return player;
    const name = identity.display_name || ledger;
    const label = identities.display.get(key(name)) === null ? `${name} · ${identity.player_code}` : name;
    return { ...player, ...(player.id ? { id: identity.player_id, name } : {}),
      ...(player.player_name ? { player_id: identity.player_id, player_name: name } : {}),
      label, ledger_name: ledger, player_code: identity.player_code, nickname: identity.nickname };
  }

  function presentMatch(row, identities) {
    const result = { ...row };
    for (const field of ['player1', 'player2', 'winner']) {
      const id = row[field + '_id'];
      const identity = identities.byId.get(id) || (!row.identity_review ? identities.byLedger.get(key(row[field])) : null);
      if (!identity) continue;
      result[field + '_id'] = identity.player_id;
      result[field] = identity.display_name || row[field];
      result[field + '_label'] = identities.display.get(key(result[field])) === null ?
        `${result[field]} · ${identity.player_code}` : result[field];
    }
    return result;
  }

  async function playerLinks() {
    const links = new Map();
    for (const row of await optionalRows('player_links')) {
      const target = text(row.player_name);
      if (!target) continue;
      for (const alias of aliasesOf(row.aliases)) {
        const source = key(alias);
        if (source !== key(target)) links.set(source, !links.has(source) || links.get(source) === target ? target : null);
      }
    }
    return links;
  }

  function projectedMatch(row, links) {
    const first = links.get(key(row.player1));
    const second = links.get(key(row.player2));
    const winner = links.get(key(row.winner));
    const referee = links.get(key(row.referee));
    if (!first && !second && !winner && !referee) return row;
    if (key(first || row.player1) === key(second || row.player2)) return row;
    const projected = { ...row };
    for (const [side, name] of [[1, first], [2, second]]) {
      if (!name) continue;
      projected['player' + side] = projected['player' + side + '_id'] = name;
      projected['p' + side + '_recorded_as'] = row['player' + side];
      projected['p' + side + '_linked_elo_before'] = row['p' + side + '_elo_before'];
      for (const field of ['before', 'after', 'delta']) projected['p' + side + '_elo_' + field] = '';
    }
    if (winner) projected.winner = projected.winner_id = winner;
    if (referee) projected.referee = referee;
    return projected;
  }

  async function resolveRenamed(records, reference, action, nameField) {
    const direct = resolve(records, reference);
    const requested = key(reference);
    if (direct || !requested) return direct;
    const renamed = (await optionalRows(action)).filter(row =>
      aliasesOf(row.aliases).some(alias => key(alias) === requested));
    return renamed.length === 1 ? resolve(records, renamed[0][nameField]) : null;
  }

  function limit(records, maximum, defaultValue = records.length) {
    const size = Number(maximum);
    return records.slice(0, Number.isSafeInteger(size) && size > 0 ? size : defaultValue);
  }

  function competitionName(value) {
    const name = text(value);
    return ['', '-', 'n/a', 'n.a.', 'na', 'none', 'not applicable', 'unknown'].includes(key(name)) ? '' : name;
  }

  async function latestRatings() {
    return (await rows('ratings')).filter(row => text(row.player_name) && number(row.elo) !== null).map(row => ({ ...row,
      player_id: text(row.player_name), player_name: text(row.player_name), elo: number(row.elo),
      games_played: number(row.games_played), flag: country(row.flag) }));
  }

  async function matchRows() {
    const [source, identities] = await Promise.all([rows('matches'), identityProfiles()]);
    if (matchSource !== source) {
      normalizedMatches = source.map(row => {
        const savedName = field => identities.byId.get(row[field + '_id'])?.player_name ||
          (!row.identity_review && identities.byLedger.get(key(row[field]))?.player_name) || text(row[field]);
        return { ...row, date: day(row.played_date) || day(row.date) || row.date,
          player1: savedName('player1'), player2: savedName('player2'), winner: savedName('winner'),
          player1_id: text(row.player1_id) || (row.identity_review ? '' : text(row.player1)),
          player2_id: text(row.player2_id) || (row.identity_review ? '' : text(row.player2)),
          winner_id: text(row.winner_id) || (row.identity_review ? '' : text(row.winner)),
          event_id: text(row.competition_id) || competitionName(row.competition_name), elo_applied: rated(row) };
      });
      matchSource = source;
    }
    return normalizedMatches;
  }

  function activityDates(matches, identities) {
    const dates = new Map();
    for (const row of matches) {
      const played = day(row.played_date) || day(row.date);
      for (const field of ['player1', 'player2']) {
        const name = key(identities.byId.get(row[field + '_id'])?.player_name || row[field]);
        if (name && played > (dates.get(name) || '')) dates.set(name, played);
      }
    }
    return dates;
  }

  function localDay() {
    const now = new Date();
    return new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())).toISOString().slice(0, 10);
  }

  function isInactive(games, lastPlayed, asOf = localDay()) {
    if (games < 5 || games > 15 || !lastPlayed) return false;
    const cutoff = Date.parse(asOf + 'T00:00:00Z') - 270 * 86400000;
    return Date.parse(lastPlayed + 'T00:00:00Z') <= cutoff;
  }

  async function leaderboardState() {
    const [savedRatings, activity, links, directory, identities] = await Promise.all([
      latestRatings(), rows('rating_activity'), playerLinks(), optionalRows('player_links'), identityProfiles()
    ]);
    // Match the official last-five display, which reads the physical ledger in reverse.
    const results = rankingForm(activity, identities, links);
    const ratings = savedRatings.map(player => withRankingForm(player, results));
    const dates = activityDates(activity, identities);
    const archived = new Set(directory.filter(row => row.archived === true).map(row => key(row.player_name)));
    const eligible = ratings.filter(row => {
      const name = key(row.player_name);
      return row.games_played >= 5 && !links.get(name) && !archived.has(name);
    });
    const entries = eligible.map(row => ({ row, inactive: isInactive(row.games_played, dates.get(key(row.player_name))) }));
    return { ratings, dates, links, archived, entries };
  }

  async function worldRankings(inactiveOnly) {
    const { entries } = await leaderboardState();
    return entries.filter(entry => entry.inactive === inactiveOnly).map(entry => entry.row);
  }

  async function directory(includeRegistered = true) {
    const [matches, registered, playerDetails, leaderboard] = await Promise.all([
      matchRows(), includeRegistered ? rows('players') : [], optionalRows('player_details'), leaderboardState()
    ]);
    const { ratings, dates, links, archived: archivedNames, entries } = leaderboard;
    const details = new Map(playerDetails.map(row => [text(row.player_name), row]).filter(([name]) => name));
    const names = new Set([...registered.map(text), ...ratings.map(row => row.player_name), ...details.keys()].filter(Boolean));
    const savedRatings = new Map(ratings.map(row => [row.player_name, row]));
    const linkedTargets = new Set([...links.values()].filter(Boolean));
    const linkedMatches = new Map();
    let rank = 0;
    const positions = new Map(entries.map(({ row, inactive }) => [row.player_name, { inactive, rank: inactive ? null : ++rank }]));
    const recorded = new Map();
    for (const row of matches) {
      const projected = projectedMatch(row, links);
      for (const side of [1, 2]) {
        if (!projected['p' + side + '_recorded_as']) continue;
        const target = projected['player' + side];
        names.add(target);
        linkedMatches.set(target, (linkedMatches.get(target) || 0) + 1);
      }
      for (const name of new Set([row.player1, row.player2])) {
        if (!name) continue;
        names.add(name);
        if (!row.elo_applied) continue;
        const snapshot = recorded.get(name) || { count: 0, id: -1, elo: null, unresolved: false, form: [] };
        const id = number(row.match_id);
        snapshot.count++;
        if (id === null) {
          snapshot.unresolved = true;
        } else {
          if (row.winner === row.player1 || row.winner === row.player2) {
            snapshot.form.push({ id, outcome: row.winner === name ? 'W' : 'L' });
          }
          // The original backend updates Elo when the result is submitted, in match ID order.
          if (id > snapshot.id) {
            const side = row.player1 === name ? 1 : 2;
            Object.assign(snapshot, { id, elo: number(row[`p${side}_elo_after`]) });
          }
        }
        recorded.set(name, snapshot);
      }
    }
    return [...names].filter(name => !links.get(key(name))).sort((a, b) => a.localeCompare(b)).map(name => {
      const position = positions.get(name);
      const rating = savedRatings.get(name);
      const detail = details.get(name);
      const snapshot = recorded.get(name);
      const linkedRating = linkedTargets.has(name) ? number(detail?.elo) : null;
      const count = rating?.games_played ?? (linkedRating === null ? null : number(detail?.games_played)) ?? snapshot?.count ?? 0;
      const recordedElo = snapshot?.unresolved ? null : snapshot?.elo ?? null;
      const form = snapshot?.form.sort((a, b) => b.id - a.id).slice(0, 5).map(row => row.outcome).join('') || '';
      const nationality = typeof detail?.nationality === 'string' ? country(detail.nationality) : rating?.flag || '';
      const archived = archivedNames.has(key(name));
      return { id: name, name, aliases: aliasesOf(detail?.aliases), nationality, elo: rating?.elo ?? linkedRating ?? recordedElo,
        games_played: count, last_played: dates.get(key(name)) || '', form5: rating?.form5 ?? form,
        ...(linkedMatches.has(name) ? { linked_match_count: linkedMatches.get(name) } : {}),
        rank: position?.rank ?? null, ranked: position?.rank != null,
        rank_status: archived ? 'archived' : position?.inactive ? 'inactive' : position?.rank != null ? 'ranked' :
          count >= 5 ? 'unavailable' : count ? 'unranked' : 'unrated',
        inactive: !archived && Boolean(position?.inactive), archived,
        rating_source: rating || linkedRating !== null ? 'current' : recordedElo === null ? '' : 'recorded', honours: [] };
    });
  }

  async function rookieRankings() {
    return (await directory(false))
      .filter(player => !player.archived && player.elo !== null && player.games_played >= 1 && player.games_played < 5)
      .map(player => ({ ...player, player_name: player.name, player_id: player.id }))
      .sort((a, b) => b.elo - a.elo || a.player_name.localeCompare(b.player_name));
  }

  function archive(matches) {
    const events = new Map();
    for (const row of matches) {
      const name = competitionName(row.competition_name);
      if (!name) continue;
      const id = key(name);
      const date = day(row.date);
      const event = events.get(id) || { id: name, name, date, minDate: date, maxDate: date, hasRated: false, matchCount: 0 };
      if (date && (!event.minDate || date < event.minDate)) event.minDate = date;
      if (date && date > event.maxDate) event.maxDate = date;
      event.hasRated ||= row.elo_applied;
      event.matchCount++;
      events.set(id, event);
    }
    return [...events.values()].sort((a, b) => b.maxDate.localeCompare(a.maxDate) || a.name.localeCompare(b.name));
  }

  function historicalResult(match, links) {
    if (!match || !Number.isSafeInteger(Number(match.match_id)) || Number(match.match_id) < 1 || !day(match.date)) return null;
    const identity = value => key(links.get(key(value)) || value);
    const sides = [1, 2].map(side => ({
      player_id: match['player' + side + '_id'] || match['player' + side],
      name: match['player' + side]
    }));
    const ids = sides.map(player => identity(player.player_id));
    if (!ids[0] || !ids[1] || !sides.every(player => text(player.name)) || ids[0] === ids[1]) return null;
    const winner = ids.indexOf(identity(match.winner_id || match.winner));
    return winner === -1 ? null : { match, winner: sides[winner], loser: sides[1 - winner], ids, date: day(match.date) };
  }

  function historicalBracket(matches, settings, links) {
    const rounds = new Map([['quarter_final', []], ['semi_final', []], ['final', []], ['third_place', []]]);
    for (const row of matches) {
      if (row.status && row.status !== 'accepted') continue;
      rounds.get(row.stage)?.push(projectedMatch(row, links));
    }
    const ordered = stage => rounds.get(stage).sort((a, b) =>
      day(a.date).localeCompare(day(b.date)) || Number(a.match_id) - Number(b.match_id));
    const quarter_finals = ordered('quarter_final');
    const semifinals = ordered('semi_final');
    const unique = stage => rounds.get(stage).length === 1 ? historicalResult(rounds.get(stage)[0], links) : null;
    const recordedFinal = unique('final');
    const bronze = unique('third_place');
    const semis = semifinals.map(match => historicalResult(match, links));
    const knownSemis = semis.filter(Boolean);
    const distinctSemis = new Set(knownSemis.flatMap(semi => semi.ids)).size === knownSemis.length * 2;
    const finalIsVerified = recordedFinal && knownSemis.length <= 2 && distinctSemis && knownSemis.every(semi =>
      recordedFinal.ids.includes(key(semi.winner.player_id)) &&
      !recordedFinal.ids.includes(key(semi.loser.player_id)) && semi.date <= recordedFinal.date);
    const final = finalIsVerified ? recordedFinal : null;
    const thirdIsVerified = final && bronze && bronze.ids.every(id => !final.ids.includes(id)) &&
      semis.length === knownSemis.length && knownSemis.every(semi =>
        bronze.ids.includes(key(semi.loser.player_id)) && semi.date <= bronze.date);
    const third = thirdIsVerified ? bronze : null;
    const podium = final ? [final.winner, final.loser, ...(third ? [third.winner] : [])] : [];
    const placements = podium.map((player, index) => ({ place: index + 1, ...player }));
    return { quarter_finals, semifinals, final: final?.match || null, third_place: third?.match || null, placements,
      excluded_match_ids: [...quarter_finals, ...semifinals, final?.match, third?.match].filter(Boolean).map(match => Number(match.match_id)),
      world_championship: settings?.world_championship === true };
  }

  async function historicalLeaguePlacements(matches, links) {
    // The historical League setting treats the archived results as the league table.
    const results = matches.filter(row => !row.status || row.status === 'accepted')
      .map(row => projectedMatch(row, links));
    if (!results.length) return [];
    const today = localDay();
    let finished = '';
    for (const match of results) {
      const result = historicalResult(match, links);
      if (!result || result.date > today) return [];
      if (result.date > finished) finished = result.date;
    }
    const { computeStandings } = await import('./competition-standings.js?v=match-logger-1');
    const leaders = computeStandings(results).filter(row => row.place <= 2);
    return leaders.filter(row => leaders.filter(other => other.place === row.place).length === 1)
      .map(row => ({ place: row.place, player_id: row.player_id, name: row.player, date: finished }));
  }

  async function profileHonours(matches, settings, links, { entries, playerId, managed, identities }) {
    const { upcoming = [], in_progress = [], past = [] } = managed?.managed_tournaments ? managed : {};
    const managedNames = new Set([...upcoming, ...in_progress, ...past].flatMap(event =>
      [event.name, ...aliasesOf(event.aliases)]).map(key));
    const competitions = new Map();
    for (const row of matches) {
      const name = competitionName(row.competition_name);
      if (!name || managedNames.has(key(name))) continue;
      const id = key(name);
      if (!competitions.has(id)) competitions.set(id, { name, matches: [] });
      competitions.get(id).matches.push(row);
    }
    const settingsByName = new Map(settings.map(row => [key(row.name), row]));
    const honours = [];
    function add(honour, playerName) {
      const owner = resolve(entries, playerReference(playerName, identities, links));
      if (owner?.id === playerId) honours.push(honour);
    }
    for (const [id, event] of competitions) {
      const config = settingsByName.get(id);
      const league = config?.format === 'league';
      if (!league && !event.matches.some(row => row.stage === 'final')) continue;
      const bracket = league ? null : historicalBracket(event.matches, config, links);
      const placements = league ? await historicalLeaguePlacements(event.matches, links) : bracket.placements;
      const worldChampionship = bracket?.world_championship === true;
      const titles = [worldChampionship ? 'World Champion' : 'Winner', 'Runner-up', 'Third place'];
      for (const { place, player_id, date: leagueDate } of placements) {
        const date = league ? leagueDate : day(place === 3 ? bracket.third_place.date : bracket.final.date);
        add({ event_id: event.name, event_name: event.name, date, place, world_championship: worldChampionship,
          title: titles[place - 1] }, player_id);
      }
    }
    for (const event of past) {
      for (const honour of event.podium || []) add(honour, honour.player_id || honour.player_name);
    }
    return honours.sort((a, b) => b.date.localeCompare(a.date) || a.event_name.localeCompare(b.event_name));
  }

  function rankProgression(matches, players, name, today) {
    const unavailable = reason => ({ rank: null, rank_total: null, rank_status: 'unavailable', rank_reason: reason });
    const unranked = { rank: null, rank_total: null, rank_status: 'unranked', rank_reason: '' };
    const position = (rank, total) => ({ rank, rank_total: total, rank_status: 'ranked', rank_reason: '' });
    const player = players.find(entry => entry.id === name);
    const profiles = new Map(players.map(entry => [entry.id, entry]));
    const observed = new Map();
    const byDate = new Map();
    const dates = new Set([today]);
    let failure = '';
    let knownOwnCount = true;
    for (const match of matches) {
      const date = day(match.date);
      if (!date || date > today) {
        failure ||= 'A result has an unresolved played date.';
        if (match.elo_applied && [match.player1, match.player2].includes(name)) knownOwnCount = false;
        continue;
      }
      if (!byDate.has(date)) byDate.set(date, []);
      byDate.get(date).push(match);
      dates.add(date);
      const expiry = new Date(Date.parse(date + 'T00:00:00Z') + 270 * 86400000).toISOString().slice(0, 10);
      if (expiry <= today) dates.add(expiry);
      if (!match.elo_applied) continue;
      for (const side of [1, 2]) {
        const id = match['player' + side];
        if (!profiles.has(id) || match[`p${side}_recorded_as`]) failure ||= 'A linked result has a separate saved rating history.';
        if (id === name && match[`p${side}_recorded_as`]) knownOwnCount = false;
        const current = observed.get(id) || { count: 0, matchId: 0, elo: null };
        current.count++;
        if (Number(match.match_id) > current.matchId) {
          current.matchId = Number(match.match_id);
          current.elo = number(match[`p${side}_elo_after`]);
        }
        observed.set(id, current);
      }
    }
    for (const profile of players) {
      if (profile.archived) failure ||= 'An earlier player archive date is unavailable.';
      if ((observed.get(profile.id)?.count ?? 0) !== profile.games_played ||
          (profile.games_played && observed.get(profile.id)?.elo !== profile.elo)) {
        failure ||= 'The public rated results do not reconcile with all saved ratings and match counts.';
      }
    }

    const ratings = new Map();
    knownOwnCount &&= Boolean(player && (observed.get(name)?.count ?? 0) === player.games_played);
    const rank_timeline = [];
    let best_rank = null;
    let verified_from = null;
    for (const date of [...dates].sort()) {
      for (const match of byDate.get(date) || []) {
        for (const side of [1, 2]) {
          const id = match['player' + side];
          const state = ratings.get(id) || { elo: null, count: 0, active: date };
          state.active = date;
          if (match.elo_applied && !match[`p${side}_recorded_as`]) {
            const before = number(match[`p${side}_elo_before`]);
            const after = number(match[`p${side}_elo_after`]);
            if (before !== (state.count ? state.elo : 1000) || after === null) {
              failure ||= 'The saved Elo snapshots do not reconcile in played-date order.';
            }
            state.elo = after;
            state.count++;
          }
          ratings.set(id, state);
        }
      }

      const own = ratings.get(name);
      let status;
      if (!failure) {
        const eligible = players.filter(entry => {
          const state = ratings.get(entry.id);
          return state?.count >= 5 && !isInactive(state.count, state.active, date);
        }).sort((a, b) => ratings.get(b.id).elo - ratings.get(a.id).elo);
        const index = eligible.findIndex(entry => entry.id === name);
        const tied = index >= 0 && eligible.some(entry => entry.id !== name && ratings.get(entry.id).elo === own.elo);
        status = tied ? unavailable('The order of tied players on this date cannot be verified.') :
          index >= 0 ? position(index + 1, eligible.length) : unranked;
        verified_from ||= date;
      } else {
        status = (knownOwnCount && (own?.count ?? 0) < 5) || (player && player.games_played < 5) ?
          unranked : unavailable(failure);
      }
      if (date === today && player) {
        if (player.rank != null) status = position(player.rank, players.filter(entry => entry.rank != null).length);
        else if (player.rank_status === 'inactive' || player.rank_status === 'archived') status = unranked;
      }
      rank_timeline.push({ date, elo: date === today ? player?.elo ?? own?.elo : own?.elo, ...status });
      if (status.rank !== null && (!failure || date !== today) && (!best_rank || status.rank < best_rank.rank)) {
        best_rank = { rank: status.rank, date };
      }
    }
    return { rank_timeline, best_rank, verified_from, as_of: today, reason: failure };
  }

  function playerHistory(matches, name, players = []) {
    const sorted = matches.slice().sort((a, b) => day(a.date).localeCompare(day(b.date)) || Number(a.match_id) - Number(b.match_id));
    const progress = name ? rankProgression(sorted, players, name, localDay()) :
      { rank_timeline: [], best_rank: null, verified_from: null, reason: rankReason };
    const byDate = new Map(progress.rank_timeline.map(point => [point.date, point]));
    const points = [];
    const lastByDate = new Map();
    for (const row of sorted) {
      if (!row.elo_applied || !day(row.date) || (row.player1 !== name && row.player2 !== name)) continue;
      const side = row.player1 === name ? 1 : 2;
      if (row['p' + side + '_recorded_as']) continue;
      const before = number(row[`p${side}_elo_before`]);
      const elo = number(row[`p${side}_elo_after`]);
      const context = { date: row.date, match_id: row.match_id, opponent: row[`player${3 - side}`],
        event_id: row.event_id, competition_name: row.competition_name };
      const rank = byDate.get(row.date) || { rank: null, rank_total: null, rank_status: 'unavailable', rank_reason: rankReason };
      const status = { rank: rank.rank, rank_total: rank.rank_total, rank_status: rank.rank_status, rank_reason: rank.rank_reason };
      if (!points.length && before !== null) points.push({ ...context, ...status, elo: before, delta: null, phase: 'before' });
      if (elo !== null) points.push({ ...context, ...status, elo, delta: number(row[`p${side}_elo_delta`]), phase: 'after' });
      lastByDate.set(row.date, elo === null ? null : { date: row.date, match_id: row.match_id, elo, ...status });
    }
    const days = [...lastByDate.values()].filter(Boolean);
    return { ...progress, points, days };
  }

  async function get(action, params = {}, managedEvents) {
    if (action === 'ratings' || action === 'inactive_rankings') {
      const [ranked, identities] = await Promise.all([worldRankings(action === 'inactive_rankings'), identityProfiles()]);
      return limit(ranked.map(player => presentPlayer(player, identities)), params.limit);
    }
    if (action === 'rookie_rankings') {
      const [ranked, identities, links, activity] = await Promise.all([
        rookieRankings(), identityProfiles(), playerLinks(), rows('rating_activity')
      ]);
      // Rookie form uses the latest match IDs, including when older rows were entered out of order.
      const ordered = activity.slice().sort((a, b) => Number(a.match_id) - Number(b.match_id));
      const results = rankingForm(ordered, identities, links);
      return limit(ranked, params.limit).map(player => presentPlayer(withRankingForm(player, results), identities));
    }
    if (action === 'players') {
      const [registered, links] = await Promise.all([rows(action), playerLinks()]);
      return limit([...new Set(registered.map(name => links.get(key(name)) || name))], params.limit);
    }
    if (action === 'competitions') return limit(await rows(action), params.limit);
    if (action === 'player_profile') {
      const [entries, matches, settings, links, managed, identities] = await Promise.all([
        directory(), matchRows(), optionalRows('competition_aliases'), playerLinks(), managedEvents, identityProfiles()
      ]);
      const selected = resolve(entries, playerReference(params.player || params.id || params.name, identities, links));
      if (!selected) return null;
      const honours = await profileHonours(matches, settings, links, { entries, playerId: selected.id, managed, identities });
      return { ...presentPlayer(selected, identities), honours };
    }
    if (action === 'player_directory') {
      const [entries, identities, links] = await Promise.all([directory(), identityProfiles(), playerLinks()]);
      const reference = params.player || params.id || params.name;
      const selected = reference ? resolve(entries, playerReference(reference, identities, links)) : null;
      return (reference ? (selected ? [selected] : []) : entries).map(player => presentPlayer(player, identities));
    }
    if (action === 'competition') {
      const [matches, settings, links] = await Promise.all([
        matchRows(), optionalRows('competition_aliases'), playerLinks()
      ]);
      const event = await resolveRenamed(archive(matches), params.competition || params.id || params.name, 'competition_aliases', 'name');
      if (!event) return null;
      const config = settings.find(row => key(row.name) === key(event.name));
      const format = ['league', 'league_knockout'].includes(config?.format) ? config.format : null;
      const competitionMatches = matches.filter(row => key(competitionName(row.competition_name)) === key(event.name));
      const bracket = format === 'league' ? null : historicalBracket(competitionMatches, config, links);
      const placements = format === 'league' ? await historicalLeaguePlacements(competitionMatches, links) : bracket.placements;
      return { ...event, date: event.minDate, location: '', approved: [], managed: false,
        ...(format ? { format } : {}), world_championship: config?.world_championship === true && format !== 'league',
        historical_bracket: format === 'league_knockout' ? bracket : null,
        recorded_placements: placements };
    }
    if (action === 'events' || action === 'competition_options') {
      const events = archive(await matchRows());
      if (action === 'events') return { upcoming: [], in_progress: [], past: events };
      const settings = new Map((await optionalRows('competition_aliases')).map(row => [key(row.name), row]));
      return events.map(event => {
        const aliases = aliasesOf(settings.get(key(event.name))?.aliases);
        return { id: event.id, name: event.name, date: event.maxDate, managed: false, accepts_results: true,
          aliases, alias_ids: aliases };
      });
    }
    if (action === 'matches' || action === 'recent_matches' || action === 'player_history') {
      const [raw, links, identities] = await Promise.all([matchRows(), playerLinks(), identityProfiles()]);
      const allRecords = raw.map(row => projectedMatch(row, links));
      let records = allRecords;
      if (params.player || (action === 'player_history' && params.id)) {
        const names = [...new Set(records.flatMap(row => [row.player1, row.player2]).filter(Boolean))].map(id => ({ id }));
        const requested = params.player || params.id;
        const selected = await resolveRenamed(names, playerReference(requested, identities, links), 'player_details', 'player_name');
        if (action === 'player_history') return playerHistory(records, selected?.id, await directory(false));
        records = selected ? records.filter(row => row.player1 === selected.id || row.player2 === selected.id) : [];
      }
      if (action === 'player_history') return playerHistory([], '');
      if (params.competition) {
        const event = await resolveRenamed(archive(allRecords), params.competition, 'competition_aliases', 'name');
        const target = key(event?.name || params.competition);
        records = records.filter(row => key(competitionName(row.competition_name)) === target);
      }
      if (action === 'recent_matches') records = records.slice().sort((a, b) => Number(b.match_id) - Number(a.match_id));
      return limit(records, params.limit, action === 'recent_matches' ? 10 : records.length).map(row => presentMatch(row, identities));
    }
    throw new Error('This action needs the updated Slaps backend.');
  }

  function clear() {
    lists.clear();
    sheetLists.clear();
    bypassSheet = true;
    try { if (readSheet) storage?.setItem(requireApiKey, String(Date.now() + cacheAge)); }
    catch { /* This instance still uses the original API after a write. */ }
    matchSource = normalizedMatches = undefined;
    for (const action of Object.keys(publicFields).concat('players', 'competitions')) {
      try { storage?.removeItem(cachePrefix + action); }
      catch { /* A failed cache reset does not change the result of a submission. */ }
    }
  }

  return { get, clear };
};
