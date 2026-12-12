(function () {
  const api = window.Slaps;
  const byId = id => document.getElementById(id);
  const loading = byId("loadingIndicator");
  const summary = byId("h2hSummary");
  const results = byId("h2hMatches");
  const error = byId("comparison-error");
  const first = byId("pA");
  const second = byId("pB");
  const ratedOnly = byId("ratedOnly");
  const mode = byId("compareMode");
  const swap = byId("swapPlayers");
  const playerOptions = new Map();
  const matchRequests = new Map();
  const dateFormat = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeZone: "UTC" });
  let activeRequest = 0;

  function add(parent, tag, text, className) {
    const node = document.createElement(tag);
    if (text != null) node.textContent = text;
    if (className) node.className = className;
    parent.append(node);
    return node;
  }

  function link(parent, text, target, key, value) {
    const node = add(parent, "a", text);
    node.href = target + "?" + new URLSearchParams({ [key]: value });
    return node;
  }

  function number(value) {
    if (value == null || String(value).trim() === "" || !Number.isFinite(Number(value))) return null;
    return Number(value);
  }

  function isRated(match) {
    return match.elo_applied === true || String(match.elo_applied).toLowerCase() === "true";
  }

  function isPlayer(match, key, player) {
    const id = match[key + "_id"];
    return id ? String(id) === String(player.id) : match[key] === player.name;
  }

  function formatDate(value) {
    const day = String(value || "").slice(0, 10);
    const time = Date.parse(day + "T00:00:00Z");
    return Number.isFinite(time) ? dateFormat.format(time) : "Date unavailable";
  }

  function currentRating(player) {
    const elo = number(player.elo);
    const games = number(player.games_played);
    const status = player.rank_status ||
      (player.archived ? "archived" : elo === null ? "unrated" : games !== null && games < 5 ? "unranked" :
        player.inactive ? "inactive" : "ranked");
    const label = { unranked: "Unranked", inactive: "Inactive", archived: "Archived", unrated: "Unrated" }[status];
    return [elo === null ? "" : elo + " Elo", label].filter(Boolean).join(" · ") || "Elo unavailable";
  }

  function ratio(forCount, against) {
    const total = forCount + against;
    return total ? (100 * forCount / total).toFixed(1) + "%" : "—";
  }

  function playerStats(matches, player) {
    const result = { played: matches.length, wins: 0, losses: 0, rounds: 0, roundsAgainst: 0,
      slaps: 0, slapsAgainst: 0, yellow: 0, red: 0, longest: null, peak: null, low: null,
      delta: null, bestWin: null, worstLoss: null };
    for (const match of matches) {
      const won = isPlayer(match, "winner", player);
      if (won) result.wins++;
      else if (match.winner_id || match.winner) result.losses++;
      const side = isPlayer(match, "player1", player) ? 1 : 2;
      const other = 3 - side;
      const ownRounds = number(match["player" + side + "_games"]);
      const oppRounds = number(match["player" + other + "_games"]);
      result.rounds += ownRounds ?? 0;
      result.roundsAgainst += oppRounds ?? 0;
      result.slaps += number(match["player" + side + "_slaps"]) ?? 0;
      result.slapsAgainst += number(match["player" + other + "_slaps"]) ?? 0;
      result.yellow += number(match["player" + side + "_yellow"]) ?? 0;
      result.red += number(match["player" + side + "_red"]) ?? 0;
      if (ownRounds !== null && oppRounds !== null) {
        result.longest = Math.max(result.longest ?? 0, ownRounds + oppRounds);
      }
      if (!isRated(match)) continue;
      const before = number(match["p" + side + "_elo_before"]);
      const after = number(match["p" + side + "_elo_after"]);
      for (const elo of [before, after]) {
        if (elo === null) continue;
        result.peak = Math.max(result.peak ?? elo, elo);
        result.low = Math.min(result.low ?? elo, elo);
      }
      const delta = number(match["p" + side + "_elo_delta"]) ?? (before !== null && after !== null ? after - before : null);
      if (delta !== null) result.delta = (result.delta ?? 0) + delta;
      const opponentElo = number(match["p" + other + "_elo_before"]);
      if (opponentElo === null) continue;
      const opponent = { name: match["player" + other], elo: opponentElo };
      if (won && (!result.bestWin || opponentElo > result.bestWin.elo)) result.bestWin = opponent;
      if (!won && (!result.worstLoss || opponentElo < result.worstLoss.elo)) result.worstLoss = opponent;
    }
    return result;
  }

  function comparisonTable(parent, label, heading) {
    const region = add(parent, "div", null, "elo-table-wrapper");
    region.setAttribute("role", "region");
    region.setAttribute("aria-label", label);
    region.tabIndex = 0;
    const table = add(region, "table", null, "elo-table");
    const row = table.createTHead().insertRow();
    for (const label of heading) {
      const th = add(row, "th");
      th.scope = "col";
      if (typeof label === "function") label(th);
      else th.textContent = label;
    }
    return table.createTBody();
  }

  function playerHeading(cell, player) {
    const heading = add(cell, "span", null, "comparison-player");
    const flag = api.flag?.(player.nationality || player.flag, { decorative: true });
    if (flag) heading.append(flag);
    link(heading, player.name, "player.html", "player", player.id || player.name);
    add(cell, "span", currentRating(player), "muted comparison-rating");
  }

  function renderSummary(a, b, aStats, bStats, overall) {
    const title = overall ? "Overall comparison" : "Head-to-head record";
    add(summary, "h2", title).id = "comparison-title";
    const table = comparisonTable(summary, title, [
      cell => playerHeading(cell, a), "Statistic", cell => playerHeading(cell, b)
    ]);
    table.closest("table").classList.add("comparison-stats");
    const record = stat => stat.wins + "–" + stat.losses;
    const averages = key => stat => stat.played ? (stat[key] / stat.played).toFixed(2) : "—";
    const formatOpponent = opponent => opponent ? opponent.name + " (" + opponent.elo + " Elo)" : "—";
    const metrics = [
      ["Wins–losses", record], ["Matches", stat => stat.played],
      ["Rounds won / lost", stat => stat.rounds + " / " + stat.roundsAgainst],
      ["Rounds won %", stat => ratio(stat.rounds, stat.roundsAgainst)],
      ["Rounds won per match", averages("rounds")],
      ["Slaps won / lost", stat => stat.slaps + " / " + stat.slapsAgainst],
      ["Slaps won %", stat => ratio(stat.slaps, stat.slapsAgainst)],
      ["Slaps won per match", averages("slaps")],
      ["Yellow / red cards", stat => stat.yellow + " / " + stat.red],
      ["Longest match (rounds)", stat => stat.longest ?? "—"],
      ["Total Elo change", stat => stat.delta === null ? "—" : (stat.delta > 0 ? "+" : "") + stat.delta]
    ];
    if (overall) metrics.push(
      ["Peak / low Elo", stat => stat.peak === null ? "—" : stat.peak + " / " + stat.low],
      ["Best rated win", stat => formatOpponent(stat.bestWin)], ["Worst rated loss", stat => formatOpponent(stat.worstLoss)]
    );
    for (const [label, display] of metrics) {
      const row = table.insertRow();
      add(row, "td", display(aStats));
      add(row, "th", label).scope = "row";
      add(row, "td", display(bStats));
    }
    summary.hidden = false;
  }

  function recentFirst(a, b) {
    return String(b.date || "").localeCompare(String(a.date || "")) || Number(b.match_id) - Number(a.match_id);
  }

  function renderMeetings(meetings, a, b) {
    add(results, "h2", "Recorded meetings").id = "meeting-title";
    results.hidden = false;
    if (!meetings.length) {
      add(results, "p", ratedOnly.checked ? "No rated meetings between these players." : "No meetings between these players.", "muted");
      return;
    }
    add(results, "p", "Scores are shown in player order: " + a.name + " – " + b.name + ".", "muted");
    const table = comparisonTable(results, "Recorded meetings", ["Date", "Winner", "Rounds", "Slaps", "Competition", "Stage", "Rating"]);
    for (const match of meetings.slice().sort(recentFirst)) {
      const row = table.insertRow();
      const side = isPlayer(match, "player1", a) ? 1 : 2;
      const score = field => [side, 3 - side].map(n => number(match["player" + n + "_" + field]) ?? "—").join("–");
      const date = add(row, "td");
      if (match.match_id != null && match.match_id !== "") {
        const result = link(date, formatDate(match.date), "matchtable.html", "match", match.match_id);
        result.setAttribute("aria-label", "Open match " + match.match_id + ", " + formatDate(match.date));
      } else date.textContent = formatDate(match.date);
      add(row, "td", match.winner || "—");
      add(row, "td", score("games"));
      add(row, "td", score("slaps"));
      const event = add(row, "td");
      if (match.competition_name) link(event, match.competition_name, "competition.html", "comp", match.event_id || match.competition_name);
      else event.textContent = "—";
      add(row, "td", api.stageLabel(match.stage) || "—");
      add(row, "td", isRated(match) ? "Rated" : match.match_type === "friendly" ? "Friendly" : "Unrated");
    }
  }

  function showError(message, buttonLabel, retry) {
    error.textContent = message;
    if (retry) {
      const button = add(error, "button", buttonLabel, "button button-secondary");
      button.type = "button";
      button.addEventListener("click", retry, { once: true });
    }
  }

  function getMatches(player) {
    if (!matchRequests.has(player.id)) {
      const result = api.get("matches", { player: player.id }).then(rows => {
        if (!Array.isArray(rows)) throw new Error("Invalid matches");
        return rows;
      }).catch(cause => {
        matchRequests.delete(player.id);
        throw cause;
      });
      matchRequests.set(player.id, result);
    }
    return matchRequests.get(player.id);
  }

  function rememberSelection(a, b, rated, overall) {
    const url = new URL(window.location.href);
    for (const [key, value] of [["player1", a?.id], ["player2", b?.id], ["rated", rated ? "1" : ""], ["mode", overall ? "overall" : ""]]) {
      if (value) url.searchParams.set(key, value);
      else url.searchParams.delete(key);
    }
    if (url.href !== window.location.href) window.history.replaceState(window.history.state, "", url);
  }

  async function compare() {
    const request = ++activeRequest;
    const a = playerOptions.get(first.value);
    const b = playerOptions.get(second.value);
    const rated = ratedOnly.checked;
    const overall = mode.value === "overall";
    swap.disabled = !a && !b;
    error.textContent = "";
    for (const container of [summary, results]) {
      container.replaceChildren();
      container.hidden = true;
    }
    rememberSelection(a, b, rated, overall);
    if (!a || !b || a.id === b.id) {
      loading.hidden = true;
      if (a && b) showError("Choose two different players.");
      return;
    }
    loading.hidden = false;
    try {
      const [aRows, bRows] = await Promise.all([getMatches(a), overall ? getMatches(b) : null]);
      if (request !== activeRequest) return;
      const matching = row => !rated || isRated(row);
      if (overall) {
        renderSummary(a, b, playerStats(aRows.filter(matching), a), playerStats(bRows.filter(matching), b), true);
      } else {
        const meetings = aRows.filter(row => matching(row) && (isPlayer(row, "player1", b) || isPlayer(row, "player2", b)));
        renderSummary(a, b, playerStats(meetings, a), playerStats(meetings, b), false);
        renderMeetings(meetings, a, b);
      }
    } catch {
      if (request === activeRequest) showError("Match history could not be loaded.", "Retry comparison", compare);
    } finally {
      if (request === activeRequest) loading.hidden = true;
    }
  }

  function playerKey(name) {
    return name.trim().normalize("NFC").toLowerCase().replace(/\s+/g, " ");
  }

  async function loadPlayers() {
    error.textContent = "";
    loading.hidden = false;
    try {
      const directory = await api.get("player_directory");
      if (!Array.isArray(directory)) throw new Error("Invalid players");
      for (const player of directory) {
        if (player?.id && typeof player.name === "string") playerOptions.set(String(player.id), player);
      }
      const params = new URLSearchParams(window.location.search);
      const references = [params.get("player1"), params.get("player2")];
      const selected = await Promise.all(references.map(async reference => {
        if (!reference?.trim()) return null;
        const known = playerOptions.get(reference) || [...playerOptions.values()].find(player => playerKey(player.name) === playerKey(reference));
        if (known) return known;
        return api.get("player_profile", { player: reference }).catch(() => null);
      }));
      for (const player of selected) {
        if (player?.id && typeof player.name === "string") playerOptions.set(String(player.id), player);
      }

      const players = [...playerOptions.values()].sort((a, b) => a.name.localeCompare(b.name));
      for (const [index, select] of [first, second].entries()) {
        select.replaceChildren(new Option("Choose a player", ""));
        for (const player of players) select.add(new Option((player.label || player.name) + " (" + currentRating(player) + ")", player.id));
        select.value = selected[index]?.id || "";
        select.disabled = false;
      }
      ratedOnly.checked = params.get("rated") === "1";
      ratedOnly.disabled = false;
      mode.value = params.get("mode") === "overall" ? "overall" : "h2h";
      mode.disabled = false;
      if (references.some((reference, index) => reference && !selected[index])) {
        showError("A player from this link could not be loaded. Choose a player to compare.", "Retry players", loadPlayers);
      }
      else void compare();
    } catch {
      showError("Players could not be loaded.", "Retry players", loadPlayers);
    } finally {
      if (!first.value || !second.value || first.value === second.value) loading.hidden = true;
    }
  }

  for (const control of [first, second, ratedOnly, mode]) control.addEventListener("change", () => void compare());
  swap.addEventListener("click", () => {
    const previousFirst = first.value;
    first.value = second.value;
    second.value = previousFirst;
    void compare();
  });
  void loadPlayers();
})();
