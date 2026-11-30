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
    const results = matchId === null ? all.slice() : all.filter(match => String(match.match_id) === matchId);
    results.sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")) || Number(b.match_id) - Number(a.match_id));
    const pageSize = 50;
    if (matchId !== null || results.length <= pageSize) {
      renderMatches(container, results);
      return;
    }

    const navigation = document.createElement("nav");
    navigation.className = "card-head";
    navigation.setAttribute("aria-label", "Match history pagination");
    const previous = document.createElement("button");
    previous.type = "button";
    previous.textContent = "Previous";
    previous.setAttribute("aria-label", "Previous page of matches");
    const next = document.createElement("button");
    next.type = "button";
    next.textContent = "Next";
    next.setAttribute("aria-label", "Next page of matches");
    const range = document.createElement("span");
    range.className = "muted";
    range.setAttribute("role", "status");
    const pageContent = document.createElement("div");
    navigation.append(previous, range, next);
    container.replaceChildren(navigation, pageContent);

    let page = 0;
    function showPage() {
      const start = page * pageSize;
      const end = Math.min(start + pageSize, results.length);
      renderMatches(pageContent, results.slice(start, end));
      range.textContent = `Showing ${start + 1}–${end} of ${results.length} matches`;
      previous.disabled = start === 0;
      next.disabled = end === results.length;
    }
    previous.addEventListener("click", () => {
      page--;
      showPage();
      if (previous.disabled) next.focus();
    });
    next.addEventListener("click", () => {
      page++;
      showPage();
      if (next.disabled) previous.focus();
    });
    showPage();
  } catch {
    status.textContent = "The match history could not be loaded.";
    const retry = document.createElement("button");
    retry.type = "button";
    retry.textContent = "Retry match history";
    retry.addEventListener("click", loadMatchHistory, { once: true });
    container.replaceChildren(status, retry);
  }
})();
