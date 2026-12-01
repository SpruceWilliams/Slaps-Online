const { escapeHtml } = window.Slaps;

function isTrue(v) {
  return v === true || String(v).toLowerCase() === "true";
}
function toNum(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}
function formatDate(value) {
  const day = String(value || "");
  return day.match(/^\d{4}-\d{2}-\d{2}/)?.[0] || day;
}
function getCompFromURL() {
  const u = new URL(window.location.href);
  return (u.searchParams.get("comp") || "").trim();
}
function materializeFlags(container) {
  for (const spot of container.querySelectorAll("[data-country-flag]")) {
    const flag = window.Slaps.flag?.(spot.dataset.countryFlag);
    if (flag) spot.replaceWith(flag);
    else spot.remove();
  }
}

function expectedScore(Rp, Ropp) {
  return 1 / (1 + Math.pow(10, (Ropp - Rp) / 400));
}

// Solve Rp s.t. sum expected = observed
function performanceRating(opponentRatings, observedScores) {
  // Use only valid opponent ratings (>0)
  const pairs = opponentRatings
    .map((r, i) => ({ r: Number(r), s: Number(observedScores[i]) }))
    .filter(x => Number.isFinite(x.r) && x.r > 0 && Number.isFinite(x.s));

  if (!pairs.length) return null;

  const Rs = pairs.map(x => x.r);
  const Ss = pairs.map(x => x.s);

  const n = Ss.length;
  const S = Ss.reduce((a, b) => a + b, 0);
  const Ravg = Rs.reduce((a, b) => a + b, 0) / n;

  // Laplace smoothing to avoid p=0 or p=1 infinities (important for small n)
  const p = (S + 0.5) / (n + 1); // always in (0,1)

  // Elo logistic inverse: D = -400*log10(1/p - 1)
  const D = -400 * Math.log10(1 / p - 1);

  // Optional: clamp to avoid silly extremes in tiny samples
  const perf = Ravg + D;
  const clamp = 800; // you can use 600 if you want it tighter
  return Math.max(Ravg - clamp, Math.min(Ravg + clamp, perf));
}


function buildFlagMap(ratings) {
  const map = Object.create(null);
  (ratings || []).forEach(r => {
    map[r.name || r.player_name] = String(r.nationality || r.flag || "").trim();
  });
  return map;
}

function computeCompetitionStats(compMatches) {
  const players = new Set();
  let longestByGames = null, maxGames = -1;
  let mostSlaps = null, maxSlaps = -1;

  for (const m of compMatches) {
    players.add(m.player1);
    players.add(m.player2);

    const totalGames = toNum(m.player1_games) + toNum(m.player2_games);
    if (totalGames > maxGames) { maxGames = totalGames; longestByGames = m; }

    const totalSlaps = toNum(m.player1_slaps) + toNum(m.player2_slaps);
    if (totalSlaps > maxSlaps) { maxSlaps = totalSlaps; mostSlaps = m; }
  }

  return {
    matchCount: compMatches.length,
    playerCount: players.size,
    longestByGames, maxGames,
    mostSlaps, maxSlaps
  };
}

function computeStandings(compMatches) {
  // per player aggregates
  const agg = Object.create(null); // name -> stats

  function ensure(p) {
    if (!agg[p]) {
      agg[p] = {
        player: p,
        matches: 0,
        wins: 0,
        losses: 0,
        gamesFor: 0,
        gamesAgainst: 0,
        slapsFor: 0,
        slapsAgainst: 0,
        yellow: 0,
        red: 0,
        eloDelta: 0,
        oppRatings: [],
        scores: [],
        results: [] // for the “chess-results style” card
      };
    }
    return agg[p];
  }

  compMatches.forEach((m, idx) => {
    const p1 = m.player1;
    const p2 = m.player2;
    const w = m.winner;

    const s1 = ensure(p1);
    const s2 = ensure(p2);

    const p1win = (w === p1);
    const p2win = (w === p2);

    // If you ever have draws, set score = 0.5 accordingly
    const p1Score = p1win ? 1 : 0;
    const p2Score = p2win ? 1 : 0;

    // Elo delta (rated matches only)
    if (isTrue(m.elo_applied)) {
    s1.eloDelta += toNum(m.p1_elo_delta);
    s2.eloDelta += toNum(m.p2_elo_delta);
    }


    // opponent rating before match (rated matches only are meaningful)
    const p1OppR = toNum(m.p2_elo_before);
    const p2OppR = toNum(m.p1_elo_before);

    // update p1
    s1.matches++;
    s1.wins += p1win ? 1 : 0;
    s1.losses += p1win ? 0 : 1;
    s1.gamesFor += toNum(m.player1_games);
    s1.gamesAgainst += toNum(m.player2_games);
    s1.slapsFor += toNum(m.player1_slaps);
    s1.slapsAgainst += toNum(m.player2_slaps);
    s1.yellow += toNum(m.player1_yellow);
    s1.red += toNum(m.player1_red);
    if (isTrue(m.elo_applied)) { s1.oppRatings.push(p1OppR); s1.scores.push(p1Score); }
    s1.results.push({
        no: idx + 1,
        date: m.date,
        opp: p2,
        oppRating: isTrue(m.elo_applied) ? p1OppR : null,
        res: p1win ? "W" : "L",
        games: `${toNum(m.player1_games)}–${toNum(m.player2_games)}`,
        slaps: `${toNum(m.player1_slaps)}–${toNum(m.player2_slaps)}`,
        eloDelta: isTrue(m.elo_applied) ? toNum(m.p1_elo_delta) : null
    });

    // update p2
    s2.matches++;
    s2.wins += p2win ? 1 : 0;
    s2.losses += p2win ? 0 : 1;
    s2.gamesFor += toNum(m.player2_games);
    s2.gamesAgainst += toNum(m.player1_games);
    s2.slapsFor += toNum(m.player2_slaps);
    s2.slapsAgainst += toNum(m.player1_slaps);
    s2.yellow += toNum(m.player2_yellow);
    s2.red += toNum(m.player2_red);
    if (isTrue(m.elo_applied)) { s2.oppRatings.push(p2OppR); s2.scores.push(p2Score); }
    s2.results.push({
        no: idx + 1,
        date: m.date,
        opp: p1,
        oppRating: isTrue(m.elo_applied) ? p2OppR : null,
        res: p2win ? "W" : "L",
        games: `${toNum(m.player2_games)}–${toNum(m.player1_games)}`,
        slaps: `${toNum(m.player2_slaps)}–${toNum(m.player1_slaps)}`,
        eloDelta: isTrue(m.elo_applied) ? toNum(m.p2_elo_delta) : null
    });
  });

  // compute perf rating
  Object.values(agg).forEach(s => {
    s.perf = performanceRating(s.oppRatings, s.scores);
  });

  // sort standings: wins desc, then perf desc, then games share desc
  return Object.values(agg).sort((a, b) => {
    if (b.wins !== a.wins) return b.wins - a.wins;
    const bp = (b.perf ?? -1e9), ap = (a.perf ?? -1e9);
    if (bp !== ap) return bp - ap;
    const aShare = (a.gamesFor + a.gamesAgainst) ? a.gamesFor / (a.gamesFor + a.gamesAgainst) : 0;
    const bShare = (b.gamesFor + b.gamesAgainst) ? b.gamesFor / (b.gamesFor + b.gamesAgainst) : 0;
    return bShare - aShare;
  });
}

function renderSummary(compName, stats) {
  const el = document.getElementById("compSummary");
  const longest = stats.longestByGames
    ? `${formatDate(stats.longestByGames.date)} — ${stats.longestByGames.player1} ${toNum(stats.longestByGames.player1_games)}–${toNum(stats.longestByGames.player2_games)} ${stats.longestByGames.player2} (${stats.maxGames} games)`
    : "-";
  const mostSlaps = stats.mostSlaps
    ? `${formatDate(stats.mostSlaps.date)} — ${stats.mostSlaps.player1} ${toNum(stats.mostSlaps.player1_slaps)}–${toNum(stats.mostSlaps.player2_slaps)} ${stats.mostSlaps.player2} (${stats.maxSlaps} slaps)`
    : "-";

  el.innerHTML = `
    <div class="card">
      <p><strong>${escapeHtml(compName)}</strong></p>
      <p><strong>Matches:</strong> ${stats.matchCount} &nbsp; <strong>Players:</strong> ${stats.playerCount}</p>
      <p><strong>Longest match (most total games):</strong> ${escapeHtml(longest)}</p>
      <p><strong>Most slaps in a match:</strong> ${escapeHtml(mostSlaps)}</p>
      <p style="opacity:.75;">
        <em>Performance rating:</em> Elo-based rating that would produce the player’s observed W/L score vs their opponents’ pre-match Elo, using the standard expected-score formula.
      </p>
    </div>
  `;
}

function renderStandings(standings, flagMap) {
  const el = document.getElementById("compStandings");
  el.innerHTML = `
    <div class="elo-table-wrapper">
      <table class="elo-table">
        <thead>
          <tr>
            <th>#</th>
            <th>Player</th>
            <th>W–L</th>
            <th>Matches</th>
            <th>Games F/A</th>
            <th>Slaps F/A</th>
            <th>Tournament Rating</th>
            <th>ΔElo</th>
            <th>🟨</th>
            <th>🟥</th>
          </tr>
        </thead>
        <tbody>
          ${standings.map((s, i) => `
            <tr>
              <td>${i + 1}</td>
                <td>
                <span data-country-flag="${escapeHtml(flagMap[s.player])}"></span>
                <a class="player-link" href="player.html?player=${encodeURIComponent(s.player)}">${escapeHtml(s.player)}</a>
                </td>
              <td>${s.wins}–${s.losses}</td>
              <td>${s.matches}</td>
              <td>${s.gamesFor}/${s.gamesAgainst}</td>
              <td>${s.slapsFor}/${s.slapsAgainst}</td>
              <td>${s.perf != null ? Math.round(s.perf) : "-"}</td>
              <td>${(s.eloDelta >= 0 ? "+" : "") + s.eloDelta.toFixed(1)}</td>
              <td>${s.yellow}</td>
              <td>${s.red}</td>
            </tr>
          `).join("")}
        </tbody>
      </table>
    </div>
  `;
}

function renderAllMatches(compMatches) {
  const el = document.getElementById("compMatches");
  const showStage = compMatches.some(match => window.Slaps.stageLabel(match.stage));
  el.innerHTML = `
    <div class="elo-table-wrapper">
      <table class="elo-table">
        <thead>
          <tr>
            <th>#</th>
            <th>Date</th>
            ${showStage ? "<th>Stage</th>" : ""}
            <th>P1</th>
            <th>Games</th>
            <th>P2</th>
            <th>Slaps</th>
            <th>Rated</th>
          </tr>
        </thead>
        <tbody>
          ${compMatches.map((m, i) => `
            <tr>
              <td>${i + 1}</td>
              <td>${escapeHtml(formatDate(m.date))}</td>
              ${showStage ? `<td>${escapeHtml(window.Slaps.stageLabel(m.stage) || "—")}</td>` : ""}
              <td>${escapeHtml(m.player1)}</td>
              <td>${toNum(m.player1_games)}–${toNum(m.player2_games)}</td>
              <td>${escapeHtml(m.player2)}</td>
              <td>${toNum(m.player1_slaps)}–${toNum(m.player2_slaps)}</td>
              <td>${isTrue(m.elo_applied) ? "✓" : ""}</td>
            </tr>
          `).join("")}
        </tbody>
      </table>
    </div>
  `;
}

function renderPlayerCards(standings, flagMap) {
  const el = document.getElementById("compPlayerCards");
  el.innerHTML = standings.map(s => {
    const rows = s.results.map(r => `
      <tr>
        <td>${r.no}</td>
        <td>${escapeHtml(formatDate(r.date))}</td>
            <td>
            <span data-country-flag="${escapeHtml(flagMap[r.opp])}"></span>
            ${escapeHtml(r.opp)}
            </td>
        <td>${r.oppRating != null ? Math.round(r.oppRating) : "-"}</td>
        <td>${escapeHtml(r.res)}</td>
        <td>${r.eloDelta == null ? "-" : (r.eloDelta >= 0 ? "+" : "") + r.eloDelta.toFixed(1)}</td>
        <td>${escapeHtml(r.games)}</td>
        <td>${escapeHtml(r.slaps)}</td>
      </tr>
    `).join("");

    return `
      <div class="card" style="margin: 12px 0;">
        <p>
        <strong>${escapeHtml(s.player)}</strong> — ${s.wins}–${s.losses}
        &nbsp; | &nbsp; Perf: ${s.perf != null ? Math.round(s.perf) : "-"}
        &nbsp; | &nbsp; ΔElo: ${(s.eloDelta >= 0 ? "+" : "") + s.eloDelta.toFixed(1)}
        </p>
        <div class="elo-table-wrapper">
          <table class="elo-table">
            <thead>
              <tr>
                <th>#</th>
                <th>Date</th>
                <th>Opponent</th>
                <th>Opp Rtg</th>
                <th>Res</th>
                <th>ΔElo</th>
                <th>Games</th>
                <th>Slaps</th>
              </tr>
            </thead>
            <tbody>${rows}</tbody>
          </table>
        </div>
      </div>
    `;
  }).join("");
}

const byId = id => document.getElementById(id);
const statusLabels = {
  scheduled: "Scheduled", in_progress: "In progress", completed: "Completed",
  ready: "Ready", waiting: "Awaiting qualifiers", pending: "Awaiting referee verification",
  complete: "Complete", bye: "Bye", cancelled: "Cancelled", conflict: "Needs authorised review"
};
const formatLabels = { round_robin: "Round robin", groups_knockout: "Groups and knockout", knockout: "Knockout" };
const tiebreakLabels = { differential: "Net rounds + net slaps", rounds: "Net rounds", slaps: "Net slaps", head_to_head: "Head-to-head" };
const api = window.Slaps;
const newlySaved = new Map();
const scorecardFilter = { player: "", status: "" };
let activeEditor = null;

function add(parent, tag, text, css) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (css) node.className = css;
  parent.append(node);
  return node;
}

function playerLink(parent, player, flagMap) {
  const flag = window.Slaps.flag?.(player.nationality || flagMap[player.name]);
  if (flag) parent.append(flag);
  const link = add(parent, "a", player.name, "player-link");
  link.href = "player.html?" + new URLSearchParams({ player: player.profile_id || player.id || player.name });
}

function renderTable(parent, columns, rows) {
  const wrapper = add(parent, "div", undefined, "table-wrap");
  const table = add(wrapper, "table", undefined, "table");
  const heading = table.createTHead().insertRow();
  for (const title of columns) add(heading, "th", title).scope = "col";
  const body = table.createTBody();
  for (const values of rows) {
    const row = body.insertRow();
    for (const value of values) {
      const cell = row.insertCell();
      if (typeof value === "function") value(cell);
      else cell.textContent = value ?? "—";
    }
  }
  return wrapper;
}

function historicalTable(parent, label, columns, rows) {
  const wrapper = renderTable(parent, columns, rows);
  wrapper.classList.add("historical-table");
  wrapper.setAttribute("role", "region");
  wrapper.setAttribute("aria-label", label);
  wrapper.tabIndex = 0;
}

function recordLink(parent, match, text) {
  const link = add(parent, "a", text);
  link.href = "matchtable.html?" + new URLSearchParams({ match: match.match_id });
}

function historicalPlayer(match, side) {
  return { id: match[`player${side}_id`], name: String(match[`player${side}`] || "") };
}

function recordedScore(value) {
  return value === "" || value == null ? "—" : value;
}

function renderHistoricalMatch(parent, match, flagMap) {
  const card = add(parent, "article", undefined, "historical-match");
  const header = add(card, "header", undefined, "historical-match-heading");
  if (match.match_id != null && match.match_id !== "") recordLink(header, match, "Match #" + match.match_id);
  const players = add(card, "ul", undefined, "historical-match-players");
  const outcome = singlePlayoffResult([match]);
  for (const side of [1, 2]) {
    const player = historicalPlayer(match, side);
    const winner = outcome && sameRecordedPlayer(player, outcome.winner);
    const row = add(players, "li", undefined, winner ? "historical-match-winner" : "");
    const name = add(row, "span", undefined, "historical-player");
    if (player.name) playerLink(name, player, flagMap);
    else name.textContent = "Unknown player";
    if (winner) add(row, "span", "Winner", "historical-winner-label");
    const score = add(row, "strong", undefined, "historical-score");
    add(score, "span", "Rounds won ", "sr-only");
    score.append(String(recordedScore(match[`player${side}_games`])));
  }
  const slaps = [match.player1_slaps, match.player2_slaps].map(recordedScore).join("–");
  const meta = ["Slaps " + slaps, formatDate(match.date)].filter(Boolean);
  add(card, "p", meta.join(" · "), "historical-match-meta muted");
}

const recordedPlayoffStages = new Map([
  ["knockout", "Other knockout matches"], ["quarter_final", "Quarter-finals"],
  ["semi_final", "Semi-finals"], ["final", "Final"], ["third_place", "Third-place playoff"]
]);

function renderTaggedPlayoffs(matches, flagMap, excluded = new Set()) {
  const rounds = new Map();
  for (const match of matches) {
    if ((match.status && match.status !== "accepted") || excluded.has(String(match.match_id)) ||
        !recordedPlayoffStages.has(match.stage)) continue;
    if (!rounds.has(match.stage)) rounds.set(match.stage, []);
    rounds.get(match.stage).push(match);
  }
  if (!rounds.size) return rounds;
  byId("competition-tagged-playoffs").hidden = false;
  const parent = byId("tagged-playoff-rounds");
  for (const [stage, label] of recordedPlayoffStages) {
    if (!rounds.has(stage)) continue;
    const section = add(parent, "section");
    add(section, "h3", label);
    const cards = add(section, "div", undefined, "competition-sections");
    for (const match of rounds.get(stage)) renderHistoricalMatch(cards, match, flagMap);
  }
  return rounds;
}

function sameRecordedPlayer(a, b) {
  const nameKey = value => String(value || "").trim().normalize("NFC").toLowerCase().replace(/\s+/g, " ");
  return a.id && b.id ? String(a.id) === String(b.id) :
    nameKey(a.name) === nameKey(b.name);
}

function singlePlayoffResult(rows) {
  if (rows?.length !== 1) return null;
  const [match] = rows;
  if (!match || (match.status && match.status !== "accepted") ||
      match.match_id == null || !String(match.match_id).trim()) return null;
  const sides = [historicalPlayer(match, 1), historicalPlayer(match, 2)];
  if (sides.some(player => !String(player.name || "").trim()) || sameRecordedPlayer(...sides)) return null;
  const winner = { id: match.winner_id, name: match.winner || "" };
  const winners = sides.filter(player => sameRecordedPlayer(player, winner));
  if (winners.length !== 1) return null;
  return { winner: winners[0], loser: sides.find(player => player !== winners[0]) };
}

function renderHistoricalPlacements(placements, flagMap, worldChampionship = false, title = "Final standings") {
  if (!placements.length) return;
  byId("competition-final").hidden = false;
  byId("final-title").textContent = title;
  const labels = { 1: worldChampionship ? "World Champion" : "Winner", 2: "Runner-up", 3: "Third place" };
  renderTable(byId("final-standings"), ["Position", "Player"], placements.map(player =>
    [labels[player.place] || player.place, cell => playerLink(cell, { id: player.player_id, name: player.name }, flagMap)]));
}

function renderTaggedPlacements(rounds, flagMap) {
  const final = singlePlayoffResult(rounds.get("final"));
  const third = singlePlayoffResult(rounds.get("third_place"));
  const players = final ? [final.winner, final.loser] : [];
  const placements = players.map((player, index) => ({ place: index + 1, player_id: player.id, name: player.name }));
  if (third && !players.some(player => sameRecordedPlayer(player, third.winner) || sameRecordedPlayer(player, third.loser))) {
    placements.push({ place: 3, player_id: third.winner.id, name: third.winner.name });
  }
  renderHistoricalPlacements(placements, flagMap, false, "Recorded placements");
}

function renderHistoricalGroups(matches, flagMap) {
  const parent = byId("group-tables");
  if (!matches.length) {
    add(parent, "p", "No group-stage results are available.", "muted");
    return;
  }
  const standingsSection = add(parent, "section");
  add(standingsSection, "h3", "Group standings");
  add(standingsSection, "p", "Standings use the recorded results. Original group assignments are unavailable.", "muted");
  const players = new Map();
  for (const match of matches) {
    for (const side of [1, 2]) {
      const player = historicalPlayer(match, side);
      if (player.name) players.set(player.name, player);
    }
  }
  const decided = matches.filter(match => match.player1 && match.player2 && [match.player1, match.player2].includes(match.winner));
  const standings = computeStandings(decided).sort((a, b) => b.wins - a.wins || a.losses - b.losses || a.player.localeCompare(b.player));
  historicalTable(standingsSection, "Group-stage standings", ["Player", "Played", "Wins", "Losses", "Rounds F/A", "Slaps F/A"],
    standings.map(row => [
      cell => playerLink(cell, players.get(row.player) || { name: row.player }, flagMap),
      row.matches, row.wins, row.losses, `${row.gamesFor}/${row.gamesAgainst}`, `${row.slapsFor}/${row.slapsAgainst}`
    ]));
  const results = add(parent, "details", undefined, "historical-group-results");
  add(results, "summary", `Group-stage results (${matches.length})`);
  historicalTable(results, "Group-stage results", ["Player 1", "Rounds", "Player 2", "Slaps", "Winner", "Match"],
    matches.map(match => [
      cell => match.player1 ? playerLink(cell, historicalPlayer(match, 1), flagMap) : (cell.textContent = "—"),
      [match.player1_games, match.player2_games].map(recordedScore).join("–"),
      cell => match.player2 ? playerLink(cell, historicalPlayer(match, 2), flagMap) : (cell.textContent = "—"),
      [match.player1_slaps, match.player2_slaps].map(recordedScore).join("–"),
      match.winner,
      cell => recordLink(cell, match, "#" + match.match_id)
    ]));
}

function renderHistoricalRound(parent, label, matches, flagMap, cardsClass = "competition-sections") {
  const section = add(parent, "section", undefined, "historical-bracket-round");
  add(section, "h3", label);
  const cards = add(section, "div", undefined, cardsClass);
  for (const match of matches) renderHistoricalMatch(cards, match, flagMap);
  return section;
}

function renderHistoricalCompetition(event, matches, flagMap) {
  const history = event.historical_bracket || {};
  const quarters = history.quarter_finals || [];
  const semis = history.semifinals || [];
  const placements = history.placements || [];
  const context = byId("competition-context");
  const date = formatDate(event.date);
  if (date) add(context, "p", date, "muted");
  const nav = add(context, "nav", undefined, "historical-navigation");
  nav.setAttribute("aria-label", "Tournament results");
  const links = [["competition-bracket", "Knockout bracket"], ["competition-groups", "Group stage"]];
  if (placements.length) links.splice(1, 0, ["competition-final", "Final standings"]);
  if (matches.length) links.push(["completed-results-title", "All results"]);
  for (const [target, label] of links) {
    add(nav, "a", label).href = "#" + target;
  }

  const bracketMatches = [...quarters, ...semis, history.final, history.third_place].filter(Boolean);
  const excluded = new Set([...(history.excluded_match_ids || []), ...bracketMatches.map(match => match.match_id)].map(String));
  const groupMatches = matches.filter(match => (!match.status || match.status === "accepted") &&
    !excluded.has(String(match.match_id)) && !recordedPlayoffStages.has(match.stage));
  byId("groups-title").textContent = "Group stage";
  byId("competition-groups").hidden = false;
  renderHistoricalGroups(groupMatches, flagMap);
  if (renderTaggedPlayoffs(matches, flagMap, excluded).size) {
    add(nav, "a", "Recorded playoff results").href = "#competition-tagged-playoffs";
  }

  byId("competition-bracket").hidden = false;
  byId("bracket-navigation").hidden = true;
  const bracket = byId("bracket-rounds");
  const final = history.final;
  let laterRounds = bracket;
  if (quarters.length) {
    const quarterPath = semis.length || final ? add(bracket, "div", undefined, "historical-bracket-quarter-path") : bracket;
    renderHistoricalRound(quarterPath, "Quarter-finals", quarters, flagMap);
    if (quarterPath !== bracket) laterRounds = add(quarterPath, "div", undefined, "historical-bracket");
  }
  const semifinalWinners = semis.map(match => singlePlayoffResult([match])?.winner).filter(Boolean);
  const connected = semis.length === 2 && semifinalWinners.length === 2 && singlePlayoffResult([final]) &&
    semis.every(match => formatDate(match.date) <= formatDate(final.date)) &&
    [1, 2].every(side => semifinalWinners.filter(winner => sameRecordedPlayer(winner, historicalPlayer(final, side))).length === 1);
  const path = semis.length && final ? add(laterRounds, "div", undefined, "historical-bracket-path") : laterRounds;
  if (semis.length) renderHistoricalRound(path, "Semi-finals", semis, flagMap, connected ? "historical-semifinals" : undefined);
  if (final) renderHistoricalRound(path, "Final", [final], flagMap, connected ? "historical-final-card" : undefined);
  if (history.third_place) {
    renderHistoricalRound(bracket, "Third-place playoff", [history.third_place], flagMap).classList.add("historical-bronze");
  }
  if (!bracketMatches.length) add(bracket, "p", "No matches are available to show in the bracket yet.", "muted");

  renderHistoricalPlacements(placements, flagMap, history.world_championship === true);
}

function isScorecard(event) {
  return event.format_rules?.scorecard === true;
}

function fixtureScoringAvailable(event) {
  return event.status !== "cancelled" && !event.conflicts?.length &&
    (!window.API?.LEGACY || event.fixtureScoringAvailable === true);
}

function publishStatus(text, kind, focus = false) {
  const status = byId("competition-save-status");
  status.hidden = false;
  status.dataset.kind = kind;
  status.textContent = text;
  if (focus) status.focus();
  return status;
}

function calendarDay() {
  const today = new Date();
  return [
    today.getFullYear(),
    String(today.getMonth() + 1).padStart(2, "0"),
    String(today.getDate()).padStart(2, "0")
  ].join("-");
}

function newSubmissionId() {
  return "fixture-" + Array.from(crypto.getRandomValues(new Uint32Array(4)), value => value.toString(36)).join("-");
}

function scoreField(parent, label, name, type) {
  const field = add(parent, "label", label, "form-field");
  const input = add(field, "input");
  input.name = name;
  input.type = type;
  if (type === "number") {
    input.inputMode = "numeric";
    input.min = 0;
    input.max = 10000;
    input.step = 1;
  }
  return input;
}

function attachInlineEditor(event, fixture, action, placement) {
  action.addEventListener("click", () => {
    if (activeEditor) {
      activeEditor.heading.focus();
      return;
    }
    const host = placement();
    action.setAttribute("aria-expanded", "true");
    const box = add(host.container, "div", undefined, "fixture-editor");
    box.id = "fixture-editor-" + fixture.id;
    action.setAttribute("aria-controls", box.id);
    const heading = add(box, "h4", fixture.player1 + " vs " + fixture.player2);
    heading.tabIndex = -1;
    const stage = api.stageLabel(fixture.stage);
    if (stage) add(box, "p", "Tournament stage · " + stage, "muted");
    const isRated = event.format_rules?.elo_eligible === true;
    const fields = add(box, "form", undefined, "fixture-entry");
    const inputs = add(fields, "fieldset", undefined, "scorecard-fields");
    const date = scoreField(inputs, "Date played", "date", "date");
    date.required = true;
    date.min = formatDate(event.date);
    date.max = formatDate(event.as_of) || calendarDay();
    date.value = date.max;
    const winnerLabel = add(inputs, "label", "Winner", "form-field");
    const winner = add(winnerLabel, "select");
    winner.name = "winner_side";
    winner.required = true;
    winner.add(new Option("Choose the match winner", "", true, true));
    winner.add(new Option(fixture.player1, "1"));
    winner.add(new Option(fixture.player2, "2"));
    const scores = add(inputs, "div", undefined, "fixture-sides");
    const discipline = add(inputs, "details", undefined, "secondary-fields");
    add(discipline, "summary", "Discipline");
    const cards = add(discipline, "div", undefined, "fixture-sides");
    for (const side of [1, 2]) {
      const name = fixture["player" + side];
      const sideScores = add(scores, "div");
      add(sideScores, "h5", name);
      for (const [key, label] of [["games", "Games won"], ["slaps", "Slaps won"]]) {
        const input = scoreField(sideScores, label, "player" + side + "_" + key, "number");
        input.setAttribute("aria-label", name + " " + label.toLowerCase());
        input.required = true;
      }
      const sideCards = add(cards, "div");
      add(sideCards, "h5", name);
      for (const colour of ["yellow", "red"]) {
        const input = scoreField(sideCards, colour === "yellow" ? "Yellow cards" : "Red cards", "player" + side + "_" + colour, "number");
        input.setAttribute("aria-label", name + " " + colour + " cards");
      }
    }
    if (isRated) {
      const referee = scoreField(inputs, "Referee name", "referee", "text");
      referee.required = true;
      referee.maxLength = 80;
      referee.autocomplete = "name";
    }
    const footer = add(fields, "div", undefined, "form-actions");
    const save = add(footer, "button", "Save result", "button button-primary");
    save.type = "submit";
    const close = add(footer, "button", "Close editor", "button");
    close.type = "button";
    const status = add(box, "p", "", "status-message");
    status.setAttribute("role", "status");

    let payload = null;
    let saving = false;
    activeEditor = { heading, fixtureId: fixture.id };

    function updateEditor() {
      inputs.disabled = saving || Boolean(payload);
      save.disabled = saving;
      close.disabled = saving || Boolean(payload);
      save.textContent = saving ? "Saving…" : payload ? "Retry same result" : "Save result";
    }

    function setStatus(message, kind = "") {
      status.textContent = message;
      status.dataset.kind = kind;
    }

    function closeEditor(restoreFocus = true) {
      activeEditor = null;
      action.setAttribute("aria-expanded", "false");
      action.removeAttribute("aria-controls");
      host.remove();
      if (restoreFocus) action.focus();
    }

    close.addEventListener("click", () => closeEditor());
    fields.addEventListener("submit", async e => {
      e.preventDefault();
      if (saving) return;
      if (!payload) {
        const referee = fields.elements.referee?.value.trim() || "";
        if (isRated && !referee) {
          setStatus("Enter the referee’s name for this official result.", "error");
          fields.elements.referee.focus();
          return;
        }
        payload = {
          submission_id: newSubmissionId(), match_type: "tournament",
          event_id: event.id, fixture_id: fixture.id,
          competition_name: event.name, player1_name: fixture.player1, player2_name: fixture.player2,
          player1_id: fixture.player1_id, player2_id: fixture.player2_id,
          winner_side: Number(winner.value), date: date.value, referee
        };
        if (window.API?.LEGACY) payload.slaps_result_api = 1;
        for (const side of [1, 2]) {
          for (const metric of ["games", "slaps", "yellow", "red"]) {
            const key = "player" + side + "_" + metric;
            payload[key] = Number(fields.elements[key].value || 0);
          }
        }
      }

      saving = true;
      updateEditor();
      setStatus("Saving result…");
      try {
        const result = await api.post("submit_match", payload);
        const matchId = result.match_id ?? result.matchId;
        if (!matchId) throw new Error("The server did not return a match ID.");
        const saved = { match_id: matchId, status: result.status, elo_applied: isTrue(result.elo_applied),
          winner: fixture["player" + payload.winner_side], player1_games: payload.player1_games,
          player2_games: payload.player2_games, player1_slaps: payload.player1_slaps, player2_slaps: payload.player2_slaps };
        newlySaved.set(fixture.id, saved);
        action.disabled = true;
        action.textContent = "Result saved";
        closeEditor(false);
        const fixtureNode = action.closest("[data-fixture-id]");
        const scorecard = action.closest(".scorecard-action");
        if (scorecard) {
          action.remove();
          renderScorecardReceipt(scorecard, saved);
        }
        (fixtureNode?.querySelector("summary, .scorecard-result-link") || fixtureNode)?.focus({ preventScroll: true });
        const label = result.status === "pending" ? "Submitted for verification. Match " : "Result saved. Match ";
        const announcement = publishStatus(label, "success");
        if (result.status === "pending") announcement.append("#" + matchId);
        else {
          const receipt = add(announcement, "a", "#" + matchId);
          receipt.href = "matchtable.html?" + new URLSearchParams({ match: matchId });
        }
        if (saved.elo_applied) {
          announcement.append(". Elo and player progression updated. ");
          add(announcement, "a", "View rankings").href = "ratingtable.html?v=legacy-rankings-2";
        } else if (scorecard && result.status !== "pending") {
          announcement.append(". Tournament standings updated.");
        }
        await refreshCompetition(true);
      } catch (error) {
        if (["fixture_conflict", "fixture_unavailable", "submission_conflict"].includes(error.code)) {
          closeEditor(false);
          publishStatus(error.message + " Refreshing the scorecard.", "error", true);
          await refreshCompetition(true);
        } else if (["invalid_request", "fixture_not_open", "missing_live_rating", "unverified_history"].includes(error.code)) {
          payload = null;
          setStatus(error.message, "error");
        } else {
          setStatus("The save could not be confirmed. Retry sends the same result.", "error");
        }
      } finally {
        saving = false;
        if (activeEditor?.heading === heading) updateEditor();
      }
    });

    updateEditor();
    heading.focus();
  });
}

function fixtureAction(parent, event, fixture, placement) {
  const saved = newlySaved.has(fixture.id);
  const action = add(parent, "button", saved ? "Result saved" : "Record result", "button button-primary");
  action.type = "button";
  action.disabled = saved;
  action.setAttribute("aria-expanded", "false");
  action.setAttribute("aria-label", "Record result for " + fixture.player1 + " vs " + fixture.player2);
  attachInlineEditor(event, fixture, action, placement);
}

function renderScorecardReceipt(parent, result) {
  if (result.status === "pending") {
    add(parent, "span", statusLabels.pending, "muted");
    return;
  }
  const link = add(parent, "a", "View result", "text-link scorecard-result-link");
  link.href = "matchtable.html?" + new URLSearchParams({ match: result.match_id });
  link.setAttribute("aria-label", "View match " + result.match_id);
  const rated = isTrue(result.elo_applied);
  add(parent, "span", rated ? "Elo applied" : "Unrated", rated ? "scorecard-elo" : "scorecard-elo muted");
}

function renderScorecard(parent, event, fixtures, flagMap) {
  const groups = new Map();
  const repeated = fixtures.some(fixture => Number(fixture.meeting) > 1);
  for (const fixture of fixtures) {
    const group = fixture.group || "League";
    const meeting = Number(fixture.meeting) || 1;
    const name = repeated ? group + " · Meeting " + meeting : group;
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name).push(fixture);
  }
  const scheduled = event.date && event.as_of && event.date > event.as_of;
  const cancelled = event.status === "cancelled";
  const actionable = fixtures.filter(fixture => fixture.status !== "cancelled" && fixture.status !== "bye");
  const completed = actionable.filter(fixture => fixture.status === "complete" || newlySaved.get(fixture.id)?.status === "accepted").length;
  const available = fixtureScoringAvailable(event);
  const open = !scheduled && available && actionable.some(fixture => fixture.status === "ready" && !newlySaved.has(fixture.id));
  const summary = add(parent, "div", undefined, "scorecard-overview");
  const line = cancelled ? "Tournament cancelled" : scheduled ? "Scoring opens on " + formatDate(event.date) : open ? "Scoring open" :
    actionable.length && completed === actionable.length ? "League scoring complete" : "No fixtures open for scoring";
  add(summary, "strong", line);
  if (actionable.length) {
    add(summary, "p", completed + " of " + actionable.length + " fixtures recorded", "muted");
  }
  if (!fixtures.length) add(summary, "p", "Fixtures appear when the tournament roster is ready.", "muted");
  if (!available && event.status === "in_progress") add(summary, "p", event.conflicts?.length ?
    "Scoring is paused while the organiser reviews the fixture schedule." : "The results service is unavailable for fixture scoring.", "muted");
  add(summary, "p", event.format_rules?.elo_eligible === true ? "Saved results update Elo and player progression." :
    "Results count toward tournament standings.", "muted");
  const filterRows = [];
  if (fixtures.length > 6) {
    const controls = add(parent, "div", undefined, "scorecard-filters");
    const playerLabel = add(controls, "label", "Find a player", "form-field");
    const player = add(playerLabel, "input");
    player.type = "search";
    player.id = "scorecard-player-filter";
    player.value = scorecardFilter.player;
    const statusLabel = add(controls, "label", "Fixture status", "form-field");
    const status = add(statusLabel, "select");
    status.id = "scorecard-status-filter";
    for (const [key, label] of [["", "All fixtures"], ["ready", "Ready to record"], ["complete", "Recorded"], ["other", "Other fixtures"]]) {
      add(status, "option", label).value = key;
    }
    status.value = scorecardFilter.status;
    const count = add(controls, "p", undefined, "muted");
    count.setAttribute("role", "status");
    function applyFilters() {
      scorecardFilter.player = player.value;
      scorecardFilter.status = status.value;
      const query = player.value.trim().normalize("NFC").toLowerCase();
      let visible = 0;
      for (const { section, rows } of filterRows) {
        let shown = 0;
        for (const { row, fixture } of rows) {
          const bucket = fixture.status === "complete" || newlySaved.get(fixture.id)?.status === "accepted" ? "complete" :
            fixture.status === "ready" && available && !scheduled ? "ready" : "other";
          const matches = (!query || [fixture.player1, fixture.player2].some(name => String(name).normalize("NFC").toLowerCase().includes(query))) &&
            (!status.value || status.value === bucket);
          row.hidden = !matches && activeEditor?.fixtureId !== fixture.id;
          if (!row.hidden) shown++;
        }
        section.hidden = shown === 0;
        visible += shown;
      }
      count.textContent = query || status.value ? visible + (visible === 1 ? " fixture found" : " fixtures found") : "";
    }
    player.addEventListener("input", applyFilters);
    status.addEventListener("change", applyFilters);
    // All fixtures have been rendered by the time a user changes a filter.
    if (player.value || status.value) queueMicrotask(applyFilters);
  }
  for (const [name, games] of groups) {
    const section = add(parent, "section");
    const rows = [];
    filterRows.push({ section, rows });
    add(section, "h3", name);
    const table = add(section, "table", undefined, "table league-scorecard");
    table.setAttribute("role", "table");
    table.setAttribute("aria-label", name + " scorecard");
    const header = table.createTHead().insertRow();
    const labels = ["Player 1", "Player 2", "Winner", "P1 games won", "P2 games won", "P1 slaps", "P2 slaps", "Result"];
    for (const label of labels) add(header, "th", label).scope = "col";
    const body = table.createTBody();
    body.setAttribute("role", "rowgroup");
    for (const fixture of games) {
      const row = body.insertRow();
      rows.push({ row, fixture });
      row.dataset.fixtureId = fixture.id;
      row.setAttribute("role", "row");
      row.tabIndex = -1;
      const result = fixture.result || newlySaved.get(fixture.id);
      const values = [fixture.player1, fixture.player2, result?.winner,
        result?.player1_games, result?.player2_games, result?.player1_slaps, result?.player2_slaps];
      for (const [index, label] of labels.entries()) {
        const cell = row.insertCell();
        cell.setAttribute("role", "cell");
        const caption = add(cell, "span", label, "scorecard-cell-label");
        caption.setAttribute("aria-hidden", "true");
        if (index === labels.length - 1) {
          cell.className = "scorecard-action";
          if (result?.match_id) {
            renderScorecardReceipt(cell, result);
          } else if (fixture.status === "ready" && !scheduled && available) {
            fixtureAction(cell, event, fixture, () => {
              const editorRow = document.createElement("tr");
              editorRow.className = "scorecard-editor-row";
              editorRow.setAttribute("role", "row");
              row.after(editorRow);
              const panel = editorRow.insertCell();
              panel.colSpan = labels.length;
              panel.setAttribute("role", "cell");
              return { container: panel, remove: () => editorRow.remove() };
            });
          } else {
            add(cell, "span", fixture.status === "ready" && !available ? "Scoring unavailable" : statusLabels[fixture.status] || "Scheduled", "muted");
          }
        } else if (index < 2 && values[index]) {
          const side = index + 1;
          playerLink(cell, { name: values[index], id: fixture["player" + side + "_id"],
            profile_id: fixture["player" + side + "_profile_id"] }, flagMap);
        } else {
          if (index === 2) cell.className = "scorecard-winner";
          if (!result && index >= 2) cell.classList.add("scorecard-unplayed");
          add(cell, "span", values[index] === "" ? "—" : values[index] ?? "—", index > 2 ? "scorecard-result" : "");
        }
      }
    }
  }
}

function renderFixture(parent, event, fixture) {
  const panel = add(parent, "details", undefined, "fixture");
  panel.dataset.fixtureId = fixture.id;
  const names = [fixture.player1, fixture.player2].filter(Boolean);
  const matchLabel = names.length ? names.join(" vs ") : "Players to be decided";
  const summary = add(panel, "summary");
  add(summary, "strong", matchLabel);
  add(summary, "span", " · " + (statusLabels[fixture.status] || "Scheduled"), "fixture-state");
  const body = add(panel, "div", undefined, "fixture-body");
  if (fixture.label && fixture.label !== matchLabel) add(body, "p", fixture.label, "muted");
  const result = fixture.result;
  if (result) {
    add(body, "p", "Winner · " + result.winner);
    add(body, "p", "Rounds " + result.player1_games + "–" + result.player2_games +
      " · Slaps " + result.player1_slaps + "–" + result.player2_slaps);
    if (result.date) add(body, "p", "Played " + formatDate(result.date), "muted");
    if (isTrue(result.elo_applied)) add(body, "p", "Elo changes " + result.p1_elo_delta + " / " + result.p2_elo_delta, "muted");
  }
  if (fixture.status === "ready" && !fixtureScoringAvailable(event)) {
    add(body, "p", event.conflicts?.length ? "Scoring is paused while the organiser reviews the fixture schedule." :
      "The results service is unavailable for fixture scoring.", "muted");
  } else if (fixture.status === "ready" && isScorecard(event)) {
    fixtureAction(body, event, fixture, () => {
      const container = add(body, "div");
      return { container, remove: () => container.remove() };
    });
  } else if (fixture.status === "ready") {
    const link = add(body, "a", "Record result", "button button-primary");
    link.href = "gameform.html?" + new URLSearchParams({ competition: event.id, fixture: fixture.id, v: "legacy-rankings-2" });
    link.setAttribute("aria-label", "Record result for " + matchLabel);
  } else if (!result && fixture.status === "waiting") {
    add(body, "p", "This match opens after the preceding results are confirmed.", "muted");
  }
}

function renderManagedCompetition(event, flagMap) {
  const context = byId("competition-context");
  const scorecard = isScorecard(event) && event.format !== "knockout";
  add(context, "p", statusLabels[event.status] || "Scheduled", "competition-status");
  const contextParts = [formatDate(event.date), event.location, formatLabels[event.format]].filter(Boolean);
  if (contextParts.length) add(context, "p", contextParts.join(" · "), "muted");
  if (scorecard) add(context, "a", "Go to league scorecard", "button button-secondary scorecard-jump").href = "#competition-fixtures";
  if (event.registration_open) {
    add(context, "a", "Request a place", "button button-secondary scorecard-jump").href = "index.html#tournament-" + encodeURIComponent(event.id);
  }
  const rules = event.format_rules || event;
  if (event.match_rules || rules.match_rules) add(context, "p", event.match_rules || rules.match_rules);
  if (event.format !== "knockout" && Number.isFinite(rules.win_points)) {
    const scoring = [rules.win_points + " points for a win", rules.loss_points + " for a loss"];
    if (rules.qualify_per_group > 0) scoring.push("Top " + rules.qualify_per_group + " qualify per group");
    add(context, "p", scoring.join(" · "), "muted");
    if (Array.isArray(rules.tiebreak) && rules.tiebreak.length) {
      add(context, "p", "Tie-break order · " + rules.tiebreak.map(key => tiebreakLabels[key] || key).join(", "), "muted");
    }
  }
  if (event.winner?.name) add(context, "p", "Winner · " + event.winner.name, "competition-winner");
  if (Number(event.roster_pending) > 0) {
    const count = Number(event.roster_pending);
    add(context, "p", count + (count === 1 ? " approved entrant is" : " approved entrants are") +
      " waiting to be linked to an active player before joining the fixtures.", "muted");
  }
  if (event.issues?.length) {
    const issues = add(context, "ul", undefined, "competition-issues");
    for (const issue of event.issues) add(issues, "li", issue);
  }

  const withdrawn = new Set((event.withdrawn_ids || []).map(String));
  if (event.participants?.length) {
    byId("competition-participants").hidden = false;
    for (const player of event.participants) {
      const item = add(byId("participant-list"), "li");
      playerLink(item, player, flagMap);
      if (withdrawn.has(String(player.id))) add(item, "span", "Withdrawn", "muted");
    }
  }

  if (event.groups?.length) {
    byId("competition-groups").hidden = false;
    for (const group of event.groups) {
      const section = add(byId("group-tables"), "section");
      add(section, "h3", group.name);
      add(section, "p", group.complete ? "Complete" : "Results still outstanding", "muted");
      renderTable(section, ["Pos", "Player", "P", "W", "L", "Pts", "Pts / match", "Net rounds", "Net slaps", "Net total", "Status"],
        group.standings.map(player => [
          player.rank, cell => playerLink(cell, player, flagMap), player.played, player.wins,
          player.losses, player.points, Number.isFinite(player.ppg) ? player.ppg.toFixed(2) : "—",
          player.rounds, player.slaps, player.tiebreak,
          cell => {
            if (player.withdrawn) add(cell, "span", "Withdrawn", "muted");
            else if (player.qualified) add(cell, "span", "Qualified", "qualified");
          }
        ]));
    }
  }

  const fixtures = event.fixtures || [];
  const groupFixtures = fixtures.filter(fixture => fixture.phase === "group" && (scorecard || fixture.status !== "complete"));
  if (scorecard) {
    byId("competition-fixtures").hidden = false;
    byId("fixtures-title").textContent = "League scorecard";
    renderScorecard(byId("group-fixtures"), event, groupFixtures, flagMap);
  } else if (groupFixtures.length) {
    byId("competition-fixtures").hidden = false;
    byId("fixtures-title").textContent = "Upcoming fixtures";
    const sections = new Map();
    for (const fixture of groupFixtures) {
      const group = fixture.group || "Group matches";
      if (!sections.has(group)) {
        const section = add(byId("group-fixtures"), "section");
        add(section, "h3", group);
        sections.set(group, section);
      }
      renderFixture(sections.get(group), event, fixture);
    }
  }

  const rounds = new Map();
  for (const fixture of fixtures.filter(item => item.phase !== "group")) {
    const key = fixture.phase === "third_place" ? "third_place" : fixture.round;
    if (!rounds.has(key)) rounds.set(key, []);
    rounds.get(key).push(fixture);
  }
  if (rounds.size) {
    byId("competition-bracket").hidden = false;
    let column = 0;
    for (const [round, roundFixtures] of rounds) {
      const section = add(byId("bracket-rounds"), "section");
      section.id = "knockout-round-" + column++;
      const roundTitle = typeof round === "string" && round !== "third_place" && !/^\d+$/.test(round) ? round :
        round === "third_place" ? "Third-place match" :
          roundFixtures.length === 1 ? "Final" : roundFixtures.length === 2 ? "Semi-finals" :
            roundFixtures.length === 4 ? "Quarter-finals" : "Round " + round;
      add(section, "h3", roundTitle);
      const link = add(byId("bracket-navigation"), "a", roundTitle);
      link.href = "#" + section.id;
      for (const fixture of roundFixtures) renderFixture(section, event, fixture);
    }
  }
  if (event.final_standings?.length) {
    byId("competition-final").hidden = false;
    renderTable(byId("final-standings"), ["Position", "Player"], event.final_standings.map(player =>
      [player.rank, cell => playerLink(cell, player, flagMap)]
    ));
  }
}

const reference = getCompFromURL();
let renderedEvent = null;
let renderedKey = null;
let rendered = false;
let latestRead = 0;
let backgroundRead = false;
let directoryRequest;
let fixtureRecording;

function renderCompetitionPage(event, compMatches, players) {
  const openFixtures = new Set(Array.from(document.querySelectorAll("details.fixture[open]"), panel => panel.dataset.fixtureId));
  const focusedFixture = document.activeElement?.closest("[data-fixture-id]")?.dataset.fixtureId;
  const focusedFilter = document.activeElement?.id;
  for (const id of ["competition-participants", "competition-groups", "competition-fixtures", "competition-tagged-playoffs",
    "competition-bracket", "competition-final", "competition-results"]) {
    byId(id).hidden = true;
  }
  for (const id of ["competition-context", "compSummary", "participant-list", "group-tables", "group-fixtures",
    "tagged-playoff-rounds", "bracket-navigation", "bracket-rounds", "final-standings", "compStandings", "compMatches", "compPlayerCards"]) {
    byId(id).replaceChildren();
  }
  const title = byId("compTitle");
  if (!event?.name && !compMatches.length) {
    title.textContent = "Competition not found";
    return;
  }
  for (const fixture of event?.fixtures || []) {
    if (fixture.result?.match_id && String(fixture.result.match_id) === String(newlySaved.get(fixture.id)?.match_id)) {
      newlySaved.delete(fixture.id);
    }
  }
  const name = event?.name || compMatches[0].competition_name || reference;
  title.textContent = name;
  const managed = event?.managed === true;
  const historicalLeague = !managed && event?.format === "league";
  const historical = !historicalLeague && (!!event?.historical_bracket || (!managed && event?.format === "league_knockout"));
  const flagMap = buildFlagMap([...players, ...(event?.participants || [])]);
  byId("groups-title").textContent = "Group standings";
  byId("final-title").textContent = "Final standings";
  byId("bracket-navigation").hidden = false;
  byId("bracket-rounds").classList.toggle("historical-bracket", historical);
  compMatches.sort((a, b) => String(a.date || "").localeCompare(String(b.date || "")) || Number(a.match_id) - Number(b.match_id));
  if (historical) renderHistoricalCompetition(event, compMatches, flagMap);
  else if (managed) renderManagedCompetition(event, flagMap);
  else {
    if (event?.date) add(byId("competition-context"), "p", formatDate(event.date), "muted");
    if (!historicalLeague) {
      const rounds = renderTaggedPlayoffs(compMatches, flagMap);
      if (Array.isArray(event?.recorded_placements)) {
        renderHistoricalPlacements(event.recorded_placements, flagMap, event.world_championship === true, "Recorded placements");
      } else {
        renderTaggedPlacements(rounds, flagMap);
      }
    }
  }

  for (const fixture of document.querySelectorAll("[data-fixture-id]")) {
    const id = fixture.dataset.fixtureId;
    if (fixture.tagName === "DETAILS" && openFixtures.has(id)) fixture.open = true;
    if (focusedFixture === id) {
      const target = fixture.querySelector(".scorecard-action button:not(:disabled), .scorecard-result-link, summary") || fixture;
      target.focus({ preventScroll: true });
    }
  }
  if (["scorecard-player-filter", "scorecard-status-filter"].includes(focusedFilter)) byId(focusedFilter)?.focus({ preventScroll: true });
  if (!compMatches.length) {
    byId("compSummary").textContent = "No results recorded for this event yet.";
    return;
  }
  byId("competition-results").hidden = false;
  byId("compStandingsTitle").textContent = managed || historical ? "Player performance" : "Standings";
  const stats = computeCompetitionStats(compMatches);
  const standings = computeStandings(compMatches);
  renderSummary(name, stats);
  renderStandings(standings, flagMap);
  renderAllMatches(compMatches);
  renderPlayerCards(standings, flagMap);
  materializeFlags(byId("competition-results"));
  materializeFlags(byId("compPlayerCards"));
}

function projectionKey(event) {
  return event?.revision === undefined ? JSON.stringify(event) : JSON.stringify([event.id, event.revision, event.as_of]);
}

async function refreshCompetition(force = false) {
  const ticket = ++latestRead;
  const params = { competition: reference };
  try {
    let event, matches;
    if (!rendered || force) {
      [event, matches] = await Promise.all([api.get("competition", params), api.get("matches", params)]);
    } else {
      event = await api.get("competition", params);
      if (projectionKey(event) === renderedKey || activeEditor) return;
      matches = await api.get("matches", window.API?.LEGACY && event?.managed ? { competition: event.name } : params);
    }
    if ((!rendered || force) && window.API?.LEGACY && event?.managed && event.name !== reference) {
      matches = await api.get("matches", { competition: event.name });
    }
    if (!directoryRequest) directoryRequest = api.get("player_directory").catch(() => []);
    if (window.API?.LEGACY && event?.managed && !fixtureRecording) {
      fixtureRecording = api.get("match_recording").catch(() => { fixtureRecording = undefined; });
    }
    const [players, recording] = await Promise.all([directoryRequest, fixtureRecording]);
    if (window.API?.LEGACY && event?.managed) {
      event = { ...event, fixtureScoringAvailable: recording?.atomic_results === true && recording.fixture_scoring === true };
    }
    if (ticket !== latestRead || activeEditor) return;
    if (!Array.isArray(matches)) throw new Error("The result list was invalid.");
    const initial = !rendered;
    renderCompetitionPage(event, matches, Array.isArray(players) ? players : []);
    rendered = true;
    renderedEvent = event;
    renderedKey = projectionKey(event);
    byId("competition-save-status").querySelector(".scorecard-refresh")?.remove();
    const hash = window.location.hash;
    const target = ["#competition-fixtures", "#competition-bracket"].includes(hash) ? byId(hash.slice(1)) : null;
    if (initial && target && !target.hidden) {
      byId("loadingIndicator").hidden = true;
      target.scrollIntoView({ block: "start" });
    }
  } catch {
    if (ticket !== latestRead) return;
    if (!rendered) {
      const summary = byId("compSummary");
      summary.textContent = "The competition could not be loaded.";
      summary.setAttribute("role", "status");
      const retry = add(summary, "button", "Retry competition");
      retry.type = "button";
      retry.addEventListener("click", () => refreshCompetition(true), { once: true });
    } else if (force) {
      const status = byId("competition-save-status");
      status.querySelector(".scorecard-refresh")?.remove();
      const retryBox = add(status, "div", undefined, "scorecard-refresh");
      add(retryBox, "p", "The latest standings could not be loaded.");
      const retry = add(retryBox, "button", "Refresh scorecard");
      retry.type = "button";
      retry.addEventListener("click", () => refreshCompetition(true), { once: true });
    }
  } finally {
    byId("loadingIndicator").hidden = true;
  }
}

async function pollCompetition() {
  if (backgroundRead || activeEditor || document.hidden || !renderedEvent || !isScorecard(renderedEvent)) return;
  backgroundRead = true;
  try {
    await refreshCompetition();
  } finally {
    backgroundRead = false;
  }
}

if (reference) {
  refreshCompetition();
  setInterval(pollCompetition, 20000);
  document.addEventListener("visibilitychange", pollCompetition);
} else {
  byId("compTitle").textContent = "Competition not found";
  byId("loadingIndicator").hidden = true;
}
