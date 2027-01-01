(function () {
  const { get, escapeHtml, flag } = window.Slaps;
  const byId = id => document.getElementById(id);
  const title = byId('playerTitle');
  const period = byId('profile-period');
  const competition = byId('profile-competition');
  const includeFriendlies = byId('includeFriendlies');
  const opponent = byId('profile-opponent');
  const details = byId('profile-detail');
  const dayMs = 86400000;
  const dateFormat = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeZone: 'UTC' });
  const fullDate = new Intl.DateTimeFormat('en-GB', { dateStyle: 'long', timeZone: 'UTC' });
  const suffix = new Intl.PluralRules('en-GB', { type: 'ordinal' });
  const ordinal = rank => rank + ({ one: 'st', two: 'nd', few: 'rd' }[suffix.select(rank)] || 'th');
  const axisDateFormat = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
  const isRated = row => row.elo_applied === true || String(row.elo_applied).toLowerCase() === 'true';
  const rating = value => value === '' || value == null || !Number.isFinite(Number(value)) ? null : Number(value);
  const points = value => rating(value) ?? 0;
  const day = value => String(value || '').match(/^\d{4}-\d{2}-\d{2}/)?.[0] || '';
  const time = value => Date.parse(day(value) + 'T00:00:00Z');
  const when = value => Number.isFinite(time(value)) ? dateFormat.format(time(value)) : 'Date unavailable';
  const olderFirst = (a, b) => day(a.date).localeCompare(day(b.date)) || Number(a.match_id) - Number(b.match_id);
  const record = (wins, losses) => `${wins}–${losses}`;
  const signed = number => number > 0 ? `+${number}` : number < 0 ? `−${Math.abs(number)}` : '0';
  const idLink = (page, key, value) => `${page}?${key}=${encodeURIComponent(value)}`;
  const compareLink = other => `h2h.html?${new URLSearchParams({ player1: profile.id, player2: other })}`;

  let profile;
  let matches = [];
  let selectedMatches = [];
  let dailyHistory = new Map();
  let history;
  let historyLoading = true;

  function side(row) {
    return row.player1_id ? (row.player1_id === profile.id ? 1 : 2) : row.player1 === profile.name ? 1 : 2;
  }

  function isProfileRating(row) {
    return isRated(row) && !row[`p${side(row)}_recorded_as`];
  }

  function won(row) {
    return row.winner_id ? row.winner_id === profile.id : row.winner === profile.name;
  }

  function rival(row) {
    const other = 3 - side(row);
    const name = row[`player${other}`] || 'Unknown player';
    return { name, key: row[`player${other}_id`] || name };
  }

  function metricList(pairs) {
    return pairs.map(([label, value, note]) => `<div><dt>${escapeHtml(label)}</dt><dd>${escapeHtml(value)}` +
      (note ? `<small>${escapeHtml(note)}</small>` : '') + '</dd></div>').join('');
  }

  function status() {
    const target = byId('player-status');
    const code = String(profile.nationality || profile.flag || '').toUpperCase();
    if (/^[A-Z]{2}$/.test(code)) {
      const marker = flag?.(code, { decorative: true });
      if (marker) target.append(marker);
      const country = new Intl.DisplayNames(['en-GB'], { type: 'region', fallback: 'none' }).of(code);
      if (country) target.append(document.createTextNode(country));
    }
    const rank = profile.rank;
    if (profile.rank_status === 'ranked' && Number.isInteger(rank) && rank > 0) {
      if (target.childNodes.length) target.append(document.createTextNode(' · '));
      const ranking = document.createElement('a');
      ranking.href = 'ratingtable.html#elo-full';
      ranking.className = 'profile-world-rank';
      ranking.textContent = `World rank #${rank}`;
      target.append(ranking);
    } else {
      const label = { archived: 'Archived', inactive: 'Inactive', unrated: 'Unrated', unranked: 'Unranked',
        unavailable: 'Ranking unavailable' }[profile.rank_status] || 'Ranking unavailable';
      if (target.childNodes.length) target.append(document.createTextNode(' · '));
      target.append(document.createTextNode(label));
    }
    target.hidden = !target.childNodes.length;
    const linked = Number(profile.linked_match_count);
    if (Number.isSafeInteger(linked) && linked > 0) {
      const note = document.createElement('p');
      note.className = 'muted profile-chart-note';
      note.textContent = `${linked} ${linked === 1 ? 'match was' : 'matches were'} recorded under a linked name. Elo and its history use this profile’s saved ratings.`;
      target.after(note);
    }
  }

  function renderHonours() {
    const section = byId('profile-honours');
    const entries = (Array.isArray(profile.honours) ? profile.honours : [])
      .filter(entry => entry?.event_id && entry.event_name && entry.title && [1, 2, 3].includes(entry.place));
    section.hidden = !entries.length;
    if (!entries.length) return;

    const worldTitles = entries.filter(entry => entry.place === 1 && entry.world_championship === true).length;
    const titleCount = byId('profile-world-titles');
    titleCount.hidden = !worldTitles;
    titleCount.textContent = worldTitles ? `${worldTitles}× World Champion` : '';
    const items = entries.map(entry => {
      const item = document.createElement('li');
      const placing = document.createElement('strong');
      placing.textContent = entry.title;
      const link = document.createElement('a');
      link.href = idLink('competition.html', 'comp', entry.event_id);
      link.textContent = entry.event_name;
      item.append(placing, link);
      if (Number.isFinite(time(entry.date))) {
        const date = document.createElement('time');
        date.className = 'muted';
        date.dateTime = day(entry.date);
        date.textContent = when(entry.date);
        item.append(date);
      }
      return item;
    });
    byId('profile-honours-list').replaceChildren(...items);
  }

  function filtered() {
    const limit = Number(period.value);
    const now = new Date();
    const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - limit + 1);
    const earliest = [start.getFullYear(), String(start.getMonth() + 1).padStart(2, '0'),
      String(start.getDate()).padStart(2, '0')].join('-');
    return matches.filter(row => (includeFriendlies.checked || isRated(row)) &&
      (period.value === 'all' || (!!day(row.date) && day(row.date) >= earliest)) &&
      (!competition.value || eventKey(row) === competition.value));
  }

  function eventKey(row) { return row.event_id || row.competition_name || ''; }

  function stats(rows) {
    const result = { wins: 0, losses: 0, roundsFor: 0, roundsAgainst: 0, slapsFor: 0, slapsAgainst: 0,
      roundMatches: 0, slapMatches: 0, yellows: 0, reds: 0, peak: null, low: null,
      best: null, worst: null, longest: null, streak: 0 };
    let streak = 0;
    for (const row of rows) {
      const self = side(row);
      const other = 3 - self;
      const win = won(row);
      const first = rating(row[`player${self}_games`]);
      const second = rating(row[`player${other}_games`]);
      const slaps = rating(row[`player${self}_slaps`]);
      const conceded = rating(row[`player${other}_slaps`]);
      if (win) result.wins++;
      else result.losses++;
      streak = win ? streak + 1 : 0;
      result.streak = Math.max(result.streak, streak);
      if (first != null && second != null) {
        result.roundsFor += first;
        result.roundsAgainst += second;
        result.roundMatches++;
        if (!result.longest || first + second > result.longest.total) result.longest = { row, total: first + second };
      }
      if (slaps != null && conceded != null) {
        result.slapsFor += slaps;
        result.slapsAgainst += conceded;
        result.slapMatches++;
      }
      result.yellows += points(row[`player${self}_yellow`]);
      result.reds += points(row[`player${self}_red`]);
      if (!isRated(row)) continue;
      if (isProfileRating(row)) {
        for (const elo of [rating(row[`p${self}_elo_before`]), rating(row[`p${self}_elo_after`])]) {
          if (elo == null) continue;
          result.peak = result.peak == null ? elo : Math.max(result.peak, elo);
          result.low = result.low == null ? elo : Math.min(result.low, elo);
        }
      }
      const recordedAs = row[`p${other}_recorded_as`];
      const opposition = rating(row[recordedAs ? `p${other}_linked_elo_before` : `p${other}_elo_before`]);
      if (opposition == null) continue;
      if (win && (!result.best || opposition > result.best.elo)) result.best = { row, elo: opposition, recordedAs };
      if (!win && (!result.worst || opposition < result.worst.elo)) result.worst = { row, elo: opposition, recordedAs };
    }
    return result;
  }

  function percentage(numerator, denominator) {
    return denominator ? `${(100 * numerator / denominator).toFixed(1)}%` : '—';
  }

  function totals(a, b, count) {
    return [count ? `${a} / ${b}` : '—', percentage(a, a + b),
      count ? `${(a / count).toFixed(2)} / ${(b / count).toFixed(2)}` : '—'];
  }

  function renderRecentForm() {
    const form = byId('recent-form');
    form.hidden = !selectedMatches.length;
    const formItems = document.createElement('ol');
    for (const row of selectedMatches.slice(-5).reverse()) {
      const win = won(row);
      const self = side(row);
      const item = document.createElement('li');
      item.append(window.Slaps.formBadge({
        outcome: win ? 'W' : 'L', opponent: rival(row).name,
        rounds_for: rating(row[`player${self}_games`]), rounds_against: rating(row[`player${3 - self}_games`])
      }, win ? 'profile-result win' : 'profile-result loss', when(row.date)));
      formItems.append(item);
    }
    form.replaceChildren('Recent form · latest first', formItems);
  }

  function renderSummary(summary) {
    const elo = rating(profile.elo);
    byId('playerSummary').innerHTML = metricList([
      [profile.rating_source === 'recorded' ? 'Last recorded Elo' : 'Current Elo', elo ?? (profile.games_played > 0 ? 'Unavailable' : 'Unrated')], ['Matches', selectedMatches.length],
      ['Wins–losses', record(summary.wins, summary.losses)], ['Win rate', percentage(summary.wins, selectedMatches.length)]
    ]);
    byId('playerPerformance').innerHTML = `<div class="profile-performance">${[
      ['Rounds', totals(summary.roundsFor, summary.roundsAgainst, summary.roundMatches)],
      ['Slaps', totals(summary.slapsFor, summary.slapsAgainst, summary.slapMatches)]
    ].map(([name, values]) => `<section><h3>${name}</h3><dl class="profile-facts">${metricList([
      ['Total for / against', values[0]], ['Share won', values[1]], ['Average per match for / against', values[2]]
    ])}</dl></section>`).join('')}</div>`;

    const description = result => result
      ? `${rival(result.row).name} (${result.elo} Elo${result.recordedAs ? ', recorded as ' + result.recordedAs : ''}), ${when(result.row.date)}`
      : '—';
    const longest = summary.longest;
    const bestRank = history?.best_rank;
    const best = bestRank ? ordinal(bestRank.rank) : historyLoading ? 'Checking ranking history…' :
      history?.best_status === 'never' ? 'Never ranked' :
      history?.best_status === 'incomplete' ? 'Historical data incomplete' : 'Unavailable';
    const achieved = bestRank ? (bestRank.firstCertain ? 'First achieved ' : 'First confirmed ') +
      fullDate.format(time(bestRank.date)) + (profile.rank === bestRank.rank ? ' · Current best' : '') : '';
    byId('playerExtras').innerHTML = metricList([
      ['Career-best rank', best, achieved],
      ['Highest Elo (rated)', summary.peak ?? '—'], ['Lowest Elo (rated)', summary.low ?? '—'],
      ['Longest winning streak', summary.streak ? `${summary.streak} ${summary.streak === 1 ? 'win' : 'wins'}` : '—'],
      ['Best win by opponent Elo', description(summary.best)],
      ['Worst loss by opponent Elo', description(summary.worst)],
      ['Longest match by rounds', longest ? `${longest.row.player1} ${longest.row.player1_games}–${longest.row.player2_games} ${longest.row.player2}, ${longest.total} rounds, ${when(longest.row.date)}` : '—'],
      ['Discipline', `${summary.yellows} yellow · ${summary.reds} red`]
    ]);
  }

  function renderRivalry() {
    const selected = opponent.value;
    if (!selected) {
      byId('profile-rivalry').innerHTML = `<p class="muted">${selectedMatches.length ? 'Choose an opponent to compare results.' : 'No opponents in this selection.'}</p>`;
      return;
    }
    const direct = selectedMatches.filter(row => rival(row).key === selected);
    const summary = stats(direct);
    byId('profile-rivalry').innerHTML = `<dl class="profile-facts">${metricList([
      ['Head-to-head record', record(summary.wins, summary.losses)],
      ['Rounds won', percentage(summary.roundsFor, summary.roundsFor + summary.roundsAgainst)],
      ['Slaps won', percentage(summary.slapsFor, summary.slapsFor + summary.slapsAgainst)],
      ['Last met', when(direct.at(-1)?.date)]
    ])}</dl><a class="profile-opponent-link" href="${escapeHtml(compareLink(selected))}">View head-to-head</a>`;
  }

  function renderOpponents() {
    const selected = opponent.value;
    const choices = new Map(selectedMatches.map(row => {
      const other = rival(row);
      return [other.key, other.name];
    }));
    opponent.replaceChildren(new Option('Choose opponent', ''), ...[...choices.entries()]
      .sort((a, b) => a[1].localeCompare(b[1])).map(([key, label]) => new Option(label, key)));
    opponent.disabled = !choices.size;
    if (choices.has(selected)) opponent.value = selected;
    renderRivalry();
  }

  function matchTable() {
    byId('profile-match-count').textContent = `(${selectedMatches.length})`;
    const target = byId('playerMatches');
    if (!selectedMatches.length) {
      target.innerHTML = '<p class="muted">No matches in this selection.</p>';
      return;
    }
    const rows = [...selectedMatches].reverse().map(row => {
      const win = won(row);
      const value = key => escapeHtml(rating(row[key]) ?? '—');
      const link = idLink('matchtable.html', 'match', row.match_id);
      const other = 3 - side(row);
      const player = number => number === other && row[`player${number}`] ?
        `<a href="${escapeHtml(compareLink(rival(row).key))}">${escapeHtml(row[`player${number}`])}</a>` :
        escapeHtml(row[`player${number}`]);
      const formerName = row[`p${side(row)}_recorded_as`];
      const ratedLabel = isRated(row) ? formerName ? 'Rated under ' + formerName : 'Rated' : 'Unrated';
      return `<tr><td><span class="profile-result ${win ? 'win' : 'loss'}" aria-hidden="true">${win ? 'W' : 'L'}</span><span class="sr-only">${win ? 'Win' : 'Loss'}</span></td>
        <td><a href="${link}">${escapeHtml(when(row.date))}</a></td><td>${player(1)}</td><td>${value('player1_games')}</td><td>${value('player2_games')}</td>
        <td>${player(2)}</td><td>${value('player1_slaps')}</td><td>${value('player2_slaps')}</td><td>${escapeHtml(ratedLabel)}</td></tr>`;
    }).join('');
    target.innerHTML = `<div class="elo-table-wrapper" tabindex="0" role="region" aria-label="Player match results"><table class="elo-table">
      <thead><tr><th scope="col">Result</th><th scope="col">Date</th><th scope="col">Player 1</th><th scope="col">Rounds 1</th><th scope="col">Rounds 2</th>
      <th scope="col">Player 2</th><th scope="col">Slaps 1</th><th scope="col">Slaps 2</th><th scope="col">Rating</th></tr></thead><tbody>${rows}</tbody></table></div>`;
  }

  const canvas = byId('eloChart');
  const plot = byId('elo-plot');
  const slider = byId('elo-point');
  const datePicker = byId('elo-date');
  const tooltip = byId('elo-tooltip');
  const readout = byId('elo-selection');
  let chart = [];
  let coordinates = [];
  let index = 0;
  let showTooltip = false;
  let frame;

  function missingRank() {
    return historyLoading ? 'Checking historical rank…' : 'The historical position could not be verified.';
  }

  function snapshot(value) {
    if (typeof value === 'number' || (typeof value === 'string' && value.trim())) return rating(value);
    return null;
  }

  function ratingDays(shownDates) {
    const grouped = new Map();
    for (const row of matches) {
      const date = day(row.date);
      if (!shownDates.has(date) || !isProfileRating(row)) continue;
      const position = time(date);
      if (!Number.isFinite(position) || new Date(position).toISOString().slice(0, 10) !== date) continue;

      const key = `p${side(row)}`;
      const elo = snapshot(row[`${key}_elo_after`]);
      if (!grouped.has(date)) {
        const before = snapshot(row[`${key}_elo_before`]);
        const delta = snapshot(row[`${key}_elo_delta`]);
        const start = before ?? (elo !== null && delta !== null ? elo - delta : null);
        grouped.set(date, { date, position, count: 0, start });
      }
      const entry = grouped.get(date);
      entry.count++;
      entry.complete = elo !== null;
      if (entry.complete) entry.last = { elo, match_id: row.match_id, competition: row.competition_name };
    }

    const days = [];
    for (const { date, position, count, start, complete, last } of grouped.values()) {
      if (!last) continue;
      const daily = dailyHistory.get(date);
      const elo = snapshot(daily?.elo) ?? last.elo;
      days.push({ ...last, elo, date, position, count, complete,
        delta: complete && start !== null ? elo - start : null,
        rank: daily?.rank ?? null, rank_total: daily?.rank_total ?? null, rank_status: daily?.rank_status,
        rank_reason: daily?.rank_reason || missingRank() });
    }
    return days;
  }

  function updateChart() {
    const previous = chart[index]?.date;
    const shownDates = new Set(selectedMatches.filter(isProfileRating).map(row => day(row.date)));
    chart = ratingDays(shownDates);
    coordinates = [];
    const found = chart.findIndex(point => point.date === previous);
    index = found >= 0 ? found : Math.max(0, chart.length - 1);
    byId('elo-day-count').textContent = chart.length ? `${chart.length} ${chart.length === 1 ? 'day' : 'days'} with Elo history` : '';
    const empty = byId('elo-empty');
    empty.textContent = shownDates.size ? 'Elo snapshots are unavailable for these dates.' : 'No rated matches in this selection.';
    empty.hidden = !!chart.length;
    byId('elo-interactive').hidden = !chart.length;
    const note = byId('elo-rank-note');
    const scope = period.value !== 'all' || !!competition.value;
    const rankNote = historyLoading ? 'Checking historical rankings…' :
      history?.rank_timeline?.length && chart.some(point => ['unavailable', 'incomplete'].includes(point.rank_status)) ?
        'Historical rankings appear where they can be verified.' : '';
    note.textContent = [scope ? 'Dates follow your filters. Each point uses the full rated history for that day.' :
      'Each point shows the final recorded Elo for a day of rated play.', rankNote].filter(Boolean).join(' ');
    note.hidden = !chart.length;
    slider.max = String(Math.max(0, chart.length - 1));
    slider.disabled = chart.length < 2;
    if (datePicker.value && datePicker.value !== previous) inspectDate();
    else if (chart.length) selectPoint(index);
    else if (datePicker.value) inspectDate();
    else {
      readout.textContent = '';
      byId('elo-match-link').hidden = true;
    }
  }

  function rankLabel(point) {
    if (point.rank != null) return `End-of-day rank #${point.rank}${point.rank_total ? ` of ${point.rank_total}` : ''}`;
    if (point.rank_status === 'unranked' || history?.best_status === 'never') return 'Unranked';
    if (point.rank_status === 'inactive') return 'Inactive';
    if (point.rank_status === 'excluded') return 'Unranked';
    if (point.rank_status === 'incomplete') return 'Historical data incomplete';
    if (historyLoading) return missingRank();
    return `Rank unavailable${point.rank_reason ? ' · ' + point.rank_reason : ''}`;
  }

  function selectionDetails(point) {
    const elo = point.complete ? `End-of-day Elo ${point.elo}` : `Last recorded Elo ${point.elo}`;
    const change = point.delta == null ? 'Daily Elo change unavailable' : `${signed(point.delta)} Elo that day`;
    const count = `${point.count} rated ${point.count === 1 ? 'match' : 'matches'}`;
    const matches = [count, point.competition].filter(Boolean).join(' · ');
    return [when(point.date), elo, rankLabel(point), change, matches];
  }

  function inspectDate() {
    const requested = datePicker.value;
    if (!requested || !datePicker.validity.valid) return;
    const exact = chart.findIndex(point => point.date === requested);
    if (exact >= 0) { selectPoint(exact); return; }
    const known = history?.rank_timeline?.findLast(point => point.date <= requested);
    const lastPlayed = chart.findLast(point => point.date < requested && point.complete);
    const elo = known?.elo ?? lastPlayed?.elo;
    readout.textContent = [when(requested), elo == null ? 'Elo unavailable' : `End-of-day Elo ${elo}`,
      rankLabel(known || {}), dailyHistory.has(requested) ? '' : 'No recorded Elo change that day'].filter(Boolean).join(' · ');
    byId('elo-match-link').hidden = true;
    showTooltip = false;
    const preceding = chart.findLastIndex(point => point.date <= requested);
    if (preceding >= 0) {
      index = preceding;
      slider.value = String(index);
      slider.setAttribute('aria-valuetext', selectionDetails(chart[index]).filter(Boolean).join(' · '));
    }
    redraw();
  }

  function selectPoint(next) {
    if (!chart[next]) return;
    index = next;
    slider.value = String(index);
    datePicker.value = chart[index].date;
    const description = selectionDetails(chart[index]);
    const summary = description.filter(Boolean).join(' · ');
    slider.setAttribute('aria-valuetext', summary);
    readout.textContent = summary;
    const link = byId('elo-match-link');
    link.href = idLink('matchtable.html', 'match', chart[index].match_id);
    link.textContent = `${chart[index].complete ? 'Last rated match' : 'Match with last saved Elo'} #${chart[index].match_id}`;
    link.hidden = false;
    redraw();
  }

  function redraw() {
    if (frame === undefined) frame = requestAnimationFrame(() => { frame = undefined; draw(); });
  }

  function draw() {
    if (!chart.length) return;
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    if (width < 70 || height < 70) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    const pixelsWide = Math.round(dpr * width);
    const pixelsHigh = Math.round(dpr * height);
    if (canvas.width !== pixelsWide) canvas.width = pixelsWide;
    if (canvas.height !== pixelsHigh) canvas.height = pixelsHigh;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);
    const css = getComputedStyle(canvas);
    const color = name => css.getPropertyValue(name).trim();
    const border = color('--border');
    const accent = color('--profile-chart');
    const ink = color('--muted');
    const left = 44;
    const right = width - 17;
    const top = 21;
    const bottom = height - 34;
    const minimum = Math.min(...chart.map(point => point.elo));
    const maximum = Math.max(...chart.map(point => point.elo));
    const step = Math.max(10, Math.ceil((maximum - minimum) / 40) * 10);
    const lower = Math.floor((minimum - step / 2) / step) * step;
    const upper = Math.ceil((maximum + step / 2) / step) * step;
    const first = chart[0].position;
    const duration = chart.at(-1).position - first;
    const x = position => duration ? left + (position - first) * (right - left) / duration : (left + right) / 2;
    const y = value => bottom - (value - lower) * (bottom - top) / (upper - lower);
    ctx.font = '11px Arial, sans-serif';
    ctx.fillStyle = ink;
    ctx.strokeStyle = border;
    ctx.lineWidth = 1;
    for (let tick = lower; tick <= upper; tick += step) {
      const position = y(tick);
      ctx.beginPath();
      ctx.moveTo(left, position);
      ctx.lineTo(right, position);
      ctx.stroke();
      ctx.textAlign = 'right';
      ctx.fillText(String(tick), left - 7, position + 3);
    }
    const firstDay = time(chart[0].date);
    const lastDay = time(chart.at(-1).date);
    const days = Math.round((lastDay - firstDay) / dayMs) + 1;
    const ticks = Math.min(width > 640 ? 6 : width > 400 ? 4 : 2, days);
    const spansYear = chart[0].date.slice(0, 4) !== chart.at(-1).date.slice(0, 4);
    for (let tick = 0; tick < ticks; tick++) {
      const fraction = ticks === 1 ? 0.5 : tick / (ticks - 1);
      const target = firstDay + fraction * (lastDay - firstDay);
      const position = left + fraction * (right - left);
      ctx.textAlign = ticks === 1 ? 'center' : tick === 0 ? 'left' : tick === ticks - 1 ? 'right' : 'center';
      ctx.fillText(spansYear ? dateFormat.format(target) : axisDateFormat.format(target), position, height - 12);
    }
    coordinates = chart.map(point => [x(point.position), y(point.elo)]);
    ctx.strokeStyle = accent;
    ctx.lineWidth = 2.5;
    ctx.lineJoin = 'round';
    ctx.beginPath();
    coordinates.forEach(([xPosition, yPosition], pointIndex) => {
      if (pointIndex) ctx.lineTo(xPosition, yPosition);
      else ctx.moveTo(xPosition, yPosition);
    });
    ctx.stroke();
    ctx.fillStyle = accent;
    for (const [xPosition, yPosition] of coordinates) {
      ctx.beginPath();
      ctx.arc(xPosition, yPosition, chart.length < 40 ? 3 : 1.8, 0, Math.PI * 2);
      ctx.fill();
    }
    const [focusX, focusY] = coordinates[index];
    ctx.strokeStyle = accent;
    ctx.lineWidth = 1;
    ctx.setLineDash([3, 4]);
    ctx.beginPath();
    ctx.moveTo(focusX, top);
    ctx.lineTo(focusX, bottom);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.beginPath();
    ctx.arc(focusX, focusY, 5, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = color('--surface');
    ctx.lineWidth = 2;
    ctx.stroke();
    placeTooltip(focusX, focusY, width, height);
  }

  function placeTooltip(x, y, width, height) {
    tooltip.hidden = !showTooltip;
    if (!showTooltip) return;
    const [date, elo, rank, change, matches] = selectionDetails(chart[index]);
    tooltip.innerHTML = `<strong>${escapeHtml(`${date} · ${elo}`)}</strong>${rank ? `<span>${escapeHtml(rank)}</span>` : ''}<span>${escapeHtml(change)}</span><span>${escapeHtml(matches)}</span>`;
    const maxLeft = width - tooltip.offsetWidth - 6;
    const left = Math.max(6, Math.min(maxLeft, x + 12));
    const above = y >= tooltip.offsetHeight + 15;
    const top = Math.max(6, Math.min(height - tooltip.offsetHeight - 6, above ? y - tooltip.offsetHeight - 10 : y + 13));
    tooltip.style.transform = `translate(${left}px, ${top}px)`;
  }

  function nearestPoint(event) {
    if (!coordinates.length) return;
    const bounds = canvas.getBoundingClientRect();
    const x = event.clientX - bounds.left;
    const y = event.clientY - bounds.top;
    const distance = ([pointX, pointY]) => (x - pointX) ** 2 + .4 * (y - pointY) ** 2;
    let closest = 0;
    for (let offset = 1; offset < coordinates.length; offset++) {
      if (distance(coordinates[offset]) < distance(coordinates[closest])) closest = offset;
    }
    if (showTooltip && closest === index) return;
    showTooltip = true;
    selectPoint(closest);
  }

  function render() {
    selectedMatches = filtered();
    renderSummary(stats(selectedMatches));
    renderRecentForm();
    renderOpponents();
    matchTable();
    updateChart();
  }

  async function init() {
    const reference = new URLSearchParams(location.search).get('player')?.trim();
    try {
      if (!reference) { title.textContent = 'Player not found'; return; }
      const rankHistory = get('player_history', { player: reference }).catch(() => null);
      const results = await Promise.all([get('player_profile', { player: reference }), get('matches', { player: reference })]);
      if (!results[0]?.name || !Array.isArray(results[1])) { title.textContent = 'Player not found'; return; }
      profile = results[0];
      matches = results[1].sort(olderFirst);
      title.textContent = profile.name;
      document.title = `${profile.name} | Slaps Online`;
      status();
      renderHonours();
      includeFriendlies.checked = profile.elo == null;
      const choices = new Map(matches.filter(row => row.competition_name).map(row => [eventKey(row), row.competition_name]));
      for (const [key, name] of [...choices.entries()].sort((a, b) => a[1].localeCompare(b[1]))) {
        competition.add(new Option(name, key));
      }
      for (const control of [period, competition, includeFriendlies]) control.addEventListener('change', render);
      opponent.addEventListener('change', renderRivalry);
      canvas.addEventListener('pointermove', event => { if (event.pointerType !== 'touch') nearestPoint(event); });
      canvas.addEventListener('click', nearestPoint);
      canvas.addEventListener('pointerleave', event => {
        if (event.pointerType !== 'touch' && document.activeElement !== slider) { showTooltip = false; redraw(); }
      });
      slider.addEventListener('focus', () => { showTooltip = true; redraw(); });
      slider.addEventListener('blur', () => { showTooltip = false; redraw(); });
      slider.addEventListener('input', () => selectPoint(Number(slider.value)));
      datePicker.addEventListener('change', inspectDate);
      window.addEventListener('slaps:theme-change', redraw);
      if (window.ResizeObserver) new ResizeObserver(redraw).observe(plot);
      else window.addEventListener('resize', redraw, { passive: true });
      byId('playerSummary').hidden = false;
      details.hidden = false;
      render();
      void rankHistory.then(response => {
        historyLoading = false;
        history = response;
        dailyHistory = new Map((Array.isArray(response?.days) ? response.days : []).map(point => [point.date, point]));
        const firstPlayed = day(matches[0]?.date);
        if (firstPlayed) {
          datePicker.min = firstPlayed;
          const now = new Date();
          datePicker.max = response?.as_of || new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())).toISOString().slice(0, 10);
          byId('elo-calendar').hidden = false;
        }
        renderSummary(stats(selectedMatches));
        updateChart();
      });
    } catch {
      const error = byId('profile-error');
      error.textContent = 'Player statistics could not be loaded. Refresh this page to try again.';
      error.hidden = false;
    } finally {
      byId('loadingIndicator').hidden = true;
    }
  }

  void init();
})();
