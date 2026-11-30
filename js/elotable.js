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
  const details = extraLeaderboards.find(([id]) => location.hash === "#" + id);
  if (details) document.getElementById(details[0])?.setAttribute("open", "");
}

window.addEventListener("hashchange", openLinkedLeaderboard);
openLinkedLeaderboard();
