const byId = id => document.getElementById(id);
const card = byId("result-predictor");
const selects = [byId("predict-first"), byId("predict-second")];
const status = byId("predict-status");
const retry = byId("predict-retry");
const result = byId("predict-result");
const refreshMs = 60_000;
const dateFormat = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeZone: "UTC" });

let model;
let request;
let started = false;
let refreshAfterWrite = false;
let loadedAt = 0;

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function dateLabel(day) {
  return day ? dateFormat.format(new Date(day + "T00:00:00Z")) : "—";
}

function setPlayerOptions(players) {
  const options = players.filter(player => !player.archived).map(player =>
    [player.id, (player.label || player.name) + (player.inactive ? " (inactive)" : "")]);
  for (const select of selects) {
    const chosen = select.value;
    if (select.options.length === options.length + 1 && options.every(([id, label], index) =>
      select.options[index + 1].value === id && select.options[index + 1].text === label)) continue;
    select.replaceChildren(new Option("Choose a player", ""),
      ...options.map(([id, label]) => new Option(label, id)));
    select.value = options.some(([id]) => id === chosen) ? chosen : "";
  }
}

function showOdds(players, probability) {
  // Round one side and use the remainder so even the displayed values total 100%.
  const first = Math.round(probability * 1000);
  const shares = [first, 1000 - first];
  byId("predict-odds").replaceChildren(...players.map((player, index) => {
    const team = element("div", null, "predict-team");
    team.append(element("span", player.name, "predict-team-name"),
      element("strong", (shares[index] / 10).toFixed(1) + "%"));
    return team;
  }));
  byId("predict-bar-first").style.width = (first / 10) + "%";
}

function showFactors(forecast) {
  const [first, second] = forecast.players;
  const [overall, meetings, form] = forecast.drivers;
  const name = driver => forecast.players[driver.player - 1]?.name;
  const matters = driver => driver.player && Math.abs(driver.impact) >= 0.005;
  const factors = [Math.abs(overall.impact) < 0.01
    ? "Overall match history puts the players close to even."
    : "Overall match history favours " + name(overall) + "."];

  const head = forecast.headToHead;
  if (!head.played) {
    factors.push("These players have no recorded meetings.");
  } else {
    const record = head.played === 1
      ? (head.wins1 ? first.name : second.name) + " won their only recorded meeting."
      : "Across " + head.played + " meetings, " + first.name + " won " + head.wins1 + " and " + second.name + " won " + head.wins2 + ".";
    factors.push(record + (matters(meetings)
      ? " The matchup shifts the forecast towards " + name(meetings) + "."
      : " These results have little influence on the forecast."));
  }
  if (matters(form)) factors.push("Recent form against other opponents helps " + name(form) + ".");
  byId("predict-factors").replaceChildren(...factors.map(factor => element("li", factor)));
}

function showStats(forecast) {
  const [first, second] = forecast.players;
  const [firstForm, secondForm] = forecast.recentForm.players;
  const head = forecast.headToHead;
  const record = (wins, played) => played ? wins + "–" + (played - wins) : "—";
  const winShare = player => player.gameWinRate == null ? "—" : Math.round(player.gameWinRate * 100) + "%";
  const streak = form => form.streak?.length ? form.streak.length + " " + form.streak.result : "—";
  const table = element("table", null, "table predict-stat-table");
  const header = table.createTHead().insertRow();
  for (const name of [first.name, "Stat", second.name]) {
    const cell = element("th", name);
    cell.scope = "col";
    header.append(cell);
  }
  const body = table.createTBody();
  for (const [label, left, right] of [
    ["Matches W–L", record(first.wins, first.played), record(second.wins, second.played)],
    ["Head-to-head wins", head.played ? head.wins1 : "—", head.played ? head.wins2 : "—"],
    ["Underdog wins", head.played ? head.underdogWins1 : "—", head.played ? head.underdogWins2 : "—"],
    ["Recent W–L", record(firstForm.wins, firstForm.played), record(secondForm.wins, secondForm.played)],
    ["Recent streak", streak(firstForm), streak(secondForm)],
    ["Friendlies W–L", record(first.friendlyWins, first.friendlyPlayed), record(second.friendlyWins, second.friendlyPlayed)],
    ["Games won", winShare(first), winShare(second)],
    ["Last played", dateLabel(first.lastPlayed), dateLabel(second.lastPlayed)]
  ]) {
    const row = body.insertRow();
    const cell = element("th", label);
    cell.scope = "row";
    row.append(element("td", left), cell, element("td", right));
  }
  const notes = [
    head.lastPlayed ? "Last meeting " + dateLabel(head.lastPlayed) + "." : "",
    head.played ? "Underdog wins count meetings where the model favoured the opponent beforehand." : "",
    "Newer meetings carry more weight. Recent form uses up to 12 matches in the last 180 days against other opponents.",
    "Games won is the share of games won in matches with both scores recorded."
  ].filter(Boolean).join(" ");
  byId("predict-stats").replaceChildren(table, element("p", notes, "muted predict-notes"));
}

function showForecast() {
  if (!model) return;
  status.hidden = false;
  const [first, second] = selects.map(select => select.value);
  const forecast = model.forecast(first, second);
  result.hidden = !forecast;
  if (!forecast) {
    status.textContent = first && second ? "Choose two different players."
      : selects[0].options.length < 3 ? "Fewer than two players have recorded results." : "Select two players to get started.";
    return;
  }

  status.hidden = retry.hidden;
  showOdds(forecast.players, forecast.probability1);
  showFactors(forecast);
  showStats(forecast);
  byId("predict-comparison").href = "h2h.html?" + new URLSearchParams({ player1: first, player2: second });
}

async function refresh() {
  if (!started || document.hidden || request) return;
  const force = refreshAfterWrite;
  refreshAfterWrite = false;
  if (!model) status.textContent = "Loading recorded matches…";
  try {
    request = (async () => {
      const api = window.Slaps;
      if (force) await api.invalidateReads({ announce: false });
      const [{ createSlapsPredictor }, matches, players] = await Promise.all([
        import("./predictor-model.js?v=match-logger-1"),
        api.get("matches"),
        api.get("player_directory")
      ]);
      return createSlapsPredictor(matches, { players });
    })();
    model = await request;
    loadedAt = Date.now();
    retry.hidden = true;
    setPlayerOptions(model.players);
    showForecast();
  } catch {
    status.hidden = false;
    status.textContent = model
      ? "The latest matches could not be loaded. Showing the last forecast."
      : "Recorded matches could not be loaded.";
    retry.hidden = false;
  } finally {
    request = undefined;
    if (refreshAfterWrite) void refresh();
  }
}

function maybeRefresh() {
  if (refreshAfterWrite || Date.now() - loadedAt >= refreshMs) void refresh();
}

function start() {
  if (started) return;
  started = true;
  observer?.disconnect();
  void refresh();
  setInterval(() => {
    if (selects.every(select => select.value)) maybeRefresh();
  }, 15_000);
}

const observer = window.IntersectionObserver ? new IntersectionObserver(entries => {
  if (entries.some(entry => entry.isIntersecting)) start();
}, { rootMargin: "100px" }) : null;
if (observer) observer.observe(card);
else start();

for (const select of selects) {
  select.addEventListener("focus", () => { start(); maybeRefresh(); });
  select.addEventListener("change", () => { showForecast(); maybeRefresh(); });
}
retry.addEventListener("click", () => { refreshAfterWrite = true; void refresh(); });
window.addEventListener("slaps:results-changed", () => { refreshAfterWrite = true; void refresh(); });
window.addEventListener("storage", event => {
  if (event.key === "slaps:results-changed") {
    refreshAfterWrite = true;
    void refresh();
  }
});
window.addEventListener("pageshow", event => {
  if (started && event.persisted) {
    refreshAfterWrite = true;
    void refresh();
  }
});
document.addEventListener("visibilitychange", () => {
  if (!document.hidden && started) maybeRefresh();
});
