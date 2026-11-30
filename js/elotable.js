loadRankings("elo-full");

const rookieRankings = document.getElementById("rookie-rankings");
if (rookieRankings) {
  if (location.hash === "#rookie-rankings") rookieRankings.open = true;
  rookieRankings.addEventListener("toggle", loadRookieRankings);
  loadRookieRankings();
}

function loadRookieRankings() {
  if (!rookieRankings.open) return;
  rookieRankings.removeEventListener("toggle", loadRookieRankings);
  loadRankings("elo-rookies", undefined, "rookie_rankings");
}
