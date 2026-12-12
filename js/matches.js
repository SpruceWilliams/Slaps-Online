const matchColumns = [
  ["Match ID", "match_id"], ["Date", "date"], ["Player 1", "player1"], ["Player 2", "player2"],
  ["Winner", "winner"], ["P1 rounds", "player1_games"], ["P2 rounds", "player2_games"],
  ["P1 slaps", "player1_slaps"], ["P2 slaps", "player2_slaps"],
  ["P1 yellow", "player1_yellow"], ["P1 red", "player1_red"],
  ["P2 yellow", "player2_yellow"], ["P2 red", "player2_red"],
  ["Referee", "referee"], ["Match type", "match_type"], ["Competition", "competition_name"], ["Stage", "stage"],
  ["Rated", "elo_applied"], ["P1 Elo before", "p1_elo_before"], ["P2 Elo before", "p2_elo_before"],
  ["P1 Elo after", "p1_elo_after"], ["P2 Elo after", "p2_elo_after"],
  ["P1 Elo change", "p1_elo_delta"], ["P2 Elo change", "p2_elo_delta"]
];

function matchDuration(value) {
  const duration = Number(value);
  if (value == null || value === "" || !Number.isSafeInteger(duration) || duration < 0) return "—";
  const hours = Math.floor(duration / 3600);
  const minutes = Math.floor(duration / 60) % 60;
  const seconds = duration % 60;
  return [hours ? hours + " h" : "", hours || minutes ? minutes + " min" : "", seconds + " sec"].filter(Boolean).join(" ");
}

function renderMatches(container, matches) {
  if (!Array.isArray(matches)) throw new Error("Invalid match data");
  const table = document.createElement("table");
  table.className = "table matches-table";
  const headers = table.createTHead().insertRow();
  const details = new URLSearchParams(location.search).has("match");
  for (const [label] of matchColumns) {
    const th = document.createElement("th");
    th.scope = "col";
    th.textContent = label;
    headers.append(th);
  }

  const body = table.createTBody();
  for (const match of matches) {
    const row = body.insertRow();
    for (const [, key] of matchColumns) {
      const cell = row.insertCell();
      const value = match[key];
      if (["player1", "player2", "winner"].includes(key) && value) {
        const link = document.createElement("a");
        link.href = "player.html?player=" + encodeURIComponent(match[key + "_id"] || value);
        link.className = "player-link";
        link.textContent = match[key + "_label"] || value;
        cell.append(link);
      } else if (key === "date") {
        cell.textContent = String(value || "").split("T")[0];
      } else if (key === "elo_applied") {
        cell.textContent = value === true || String(value).toLowerCase() === "true" ? "Yes" : "No";
      } else if (key === "stage") {
        cell.textContent = window.Slaps.stageLabel(value) || "—";
      } else if (key === "competition_name" && value && match.event_id) {
        const link = document.createElement("a");
        link.href = "competition.html?" + new URLSearchParams({ comp: match.event_id });
        link.textContent = value;
        cell.append(link);
      } else {
        cell.textContent = value == null || value === "" ? "—" : value;
      }
    }
  }
  if (!matches.length) {
    const empty = body.insertRow().insertCell();
    empty.colSpan = matchColumns.length;
    empty.textContent = "No matches found.";
  }

  const wrapper = document.createElement("div");
  wrapper.className = "table-wrap";
  wrapper.tabIndex = 0;
  wrapper.setAttribute("role", "region");
  wrapper.setAttribute("aria-label", "Scrollable match history");
  wrapper.append(table);
  container.replaceChildren(wrapper);
  if (details && matches[0]) {
    const match = matches[0];
    const summary = document.createElement("p");
    const pairing = [match.player1_label || match.player1, match.player2_label || match.player2].join(" vs ");
    const duration = matchDuration(match.duration_seconds);
    summary.textContent = duration === "—" ? pairing : `${pairing} · Duration ${duration}`;
    container.prepend(summary);
  }
}
