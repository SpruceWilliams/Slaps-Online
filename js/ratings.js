function fetchRatings(limit, action) {
  return window.Slaps.get(action, limit == null ? {} : { limit });
}

function renderRatings(containerId, ratings, action) {
  if (!Array.isArray(ratings)) throw new Error("The rankings response is invalid.");
  const container = document.getElementById(containerId);
  container.replaceChildren();
  if (!ratings.length) {
    const message = document.createElement("p");
    message.className = "muted";
    message.textContent = action === "rookie_rankings" ? "No players currently qualify for the Rookie leaderboard." :
      "No players currently qualify for the rankings.";
    container.append(message);
    return;
  }

  const table = document.createElement("table");
  table.className = "table table-compact ranking-table";
  const header = table.createTHead().insertRow();
  for (const [label, className] of [
    ["Rank", "col-rank"],
    ["Player", ""],
    ["Elo", "col-num rating-value"],
    ["Rated matches", "col-num col-played"],
    ["Form", "col-form"]
  ]) {
    const th = document.createElement("th");
    th.scope = "col";
    th.className = className;
    th.textContent = label;
    header.append(th);
  }

  const body = table.createTBody();
  ratings.forEach((rating, index) => {
    const row = body.insertRow();
    const rank = row.insertCell();
    rank.className = "col-rank";
    rank.textContent = index + 1;

    const player = row.insertCell();
    const cell = document.createElement("span");
    cell.className = "player-cell";
    const details = document.createElement("span");
    details.className = "ranking-player-details";
    const link = document.createElement("a");
    link.className = "player-link";
    link.href = `player.html?player=${encodeURIComponent(rating.player_id || rating.id || rating.player_name)}`;
    link.textContent = rating.player_name;
    const country = window.Slaps.flag(rating.nationality || rating.flag);
    if (country) cell.append(country);
    details.append(link);
    cell.append(details);
    player.append(cell);

    const elo = row.insertCell();
    elo.className = "col-num rating-value";
    elo.textContent = rating.elo;
    const played = row.insertCell();
    played.className = "col-num col-played";
    played.textContent = rating.games_played;

    const form = row.insertCell();
    form.className = "col-form";
    const badges = document.createElement("span");
    badges.className = "ranking-form";
    const outcomes = String(rating.form5 || "").toUpperCase().match(/[WL]/g) || [];
    if (!outcomes.length) badges.textContent = "—";
    for (const outcome of outcomes.slice(0, 5)) {
      const badge = document.createElement("span");
      badge.className = outcome === "W" ? "form-result form-win" : "form-result form-loss";
      badge.textContent = outcome;
      badge.title = outcome === "W" ? "Win" : "Loss";
      badges.append(badge);
    }
    form.append(badges);

    const summary = document.createElement("span");
    summary.className = "ranking-mobile-meta";
    const matchCount = document.createElement("span");
    matchCount.textContent = `${rating.games_played} rated ${Number(rating.games_played) === 1 ? "match" : "matches"}`;
    summary.append(matchCount);
    if (outcomes.length) {
      const recentForm = badges.cloneNode(true);
      recentForm.setAttribute("role", "group");
      recentForm.setAttribute("aria-label", "Recent form");
      summary.append(recentForm);
    }
    details.append(summary);
  });

  const wrapper = document.createElement("div");
  wrapper.className = "table-wrap";
  wrapper.append(table);
  container.append(wrapper);
}

async function loadRankings(containerId, limit, action = "ratings") {
  const container = document.getElementById(containerId);
  if (!container) return;
  const status = document.createElement("p");
  status.className = "muted";
  status.setAttribute("role", "status");
  status.textContent = "Loading rankings…";
  container.replaceChildren(status);
  try {
    renderRatings(containerId, await fetchRatings(limit, action), action);
  } catch {
    status.textContent = "The rankings could not be loaded.";
    const button = document.createElement("button");
    button.type = "button";
    button.className = "button button-secondary";
    button.textContent = "Retry rankings";
    button.addEventListener("click", () => loadRankings(containerId, limit, action), { once: true });
    container.replaceChildren(status, button);
  }
}
