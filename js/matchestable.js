(async function loadMatchHistory() {
  const container = document.getElementById("matches-full");
  const status = document.createElement("p");
  status.setAttribute("role", "status");
  status.className = "muted";
  status.textContent = "Loading match history…";
  container.replaceChildren(status);
  try {
    const all = await window.Slaps.get("matches");
    if (!Array.isArray(all)) throw new Error("Invalid match data");
    const matchId = new URLSearchParams(location.search).get("match");
    const results = matchId ? all.filter(match => String(match.match_id) === matchId) : all;
    results.sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")) || Number(b.match_id) - Number(a.match_id));
    renderMatches(container, results);
  } catch {
    status.textContent = "The match history could not be loaded.";
    const retry = document.createElement("button");
    retry.type = "button";
    retry.textContent = "Retry match history";
    retry.addEventListener("click", loadMatchHistory, { once: true });
    container.replaceChildren(status, retry);
  }
})();
