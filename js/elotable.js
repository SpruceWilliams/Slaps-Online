loadRankings("elo-full");

const extraLeaderboards = [
  ["rookie-rankings", "elo-rookies", "rookie_rankings", "Rookie leaderboard"],
  ["inactive-rankings", "elo-inactive", "inactive_rankings", "Inactive leaderboard"]
];

for (const [id, container, action, label] of extraLeaderboards) {
  const details = document.getElementById(id);
  if (!details) continue;
  const load = () => {
    if (!details.open) return;
    details.removeEventListener("toggle", load);
    loadRankings(container, undefined, action, label);
  };
  details.addEventListener("toggle", load);
  load();
}

function openLinkedLeaderboard() {
  if (location.hash === "#historical-rankings") document.getElementById("historical-rankings").open = true;
  const details = extraLeaderboards.find(([id]) => location.hash === "#" + id);
  if (details) document.getElementById(details[0])?.setAttribute("open", "");
}

window.addEventListener("hashchange", openLinkedLeaderboard);
openLinkedLeaderboard();

const rankingDate = document.getElementById("ranking-date");
const now = new Date();
rankingDate.max = new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())).toISOString().slice(0, 10);
rankingDate.addEventListener("change", async () => {
  const day = rankingDate.value;
  const status = document.getElementById("ranking-date-status");
  const result = document.getElementById("ranking-date-table");
  result.replaceChildren();
  if (!day || !rankingDate.validity.valid) {
    status.textContent = "Choose a date up to today.";
    return;
  }
  status.textContent = "Loading historical rankings…";
  try {
    const { rows, provisional } = await window.Slaps.get("world_rankings_at", { date: day });
    if (day !== rankingDate.value) return;
    status.textContent = provisional ? "Provisional positions are marked with an asterisk. Some historical records are incomplete." :
      rows.length ? "Verified end-of-day rankings" : "No players qualified on this date.";
    if (!rows.length) return;
    const table = document.createElement("table");
    table.className = "table table-compact ranking-table";
    const head = table.createTHead().insertRow();
    for (const text of ["Rank", "Player", "Elo"]) {
      const th = document.createElement("th");
      th.scope = "col";
      th.textContent = text;
      head.append(th);
    }
    const body = table.createTBody();
    for (const player of rows) {
      const row = body.insertRow();
      row.insertCell().textContent = player.rank + (player.verified ? "" : " *");
      const link = document.createElement("a");
      link.className = "player-link";
      link.href = "player.html?player=" + encodeURIComponent(player.player_name);
      link.textContent = player.player_name;
      row.insertCell().append(link);
      row.insertCell().textContent = player.elo;
    }
    result.append(table);
  } catch {
    if (day === rankingDate.value) status.textContent = "Rankings could not be retrieved. Try again.";
  }
});
