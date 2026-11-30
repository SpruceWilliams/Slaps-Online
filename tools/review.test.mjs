import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createContext, runInContext } from "node:vm";

const context = createContext({});
for (const name of ["Core", "Competition", "History"]) {
  runInContext(readFileSync(new URL("../backend/" + name + ".gs", import.meta.url), "utf8"), context);
}
const today = "2026-11-25";
const hash = value => createHash("sha256").update(value).digest("hex");
const dayBefore = days => new Date(Date.parse(today) - days * 86400000).toISOString().slice(0, 10);

function fixture({ ratePublicResults = false } = {}) {
  let data = context.createSlapsState();
  let now = Date.parse(today);
  let serial = 0;
  const password = randomBytes(16).toString("hex");
  const service = context.createSlapsService({
    read: () => structuredClone(data),
    write: next => { data = structuredClone(next); }
  }, {
    today: () => new Date(now).toISOString().slice(0, 10), now: () => now, hash,
    token: () => randomBytes(32).toString("hex"),
    verifyPassword: candidate => candidate === password, ratePublicResults
  });
  const post = (action, payload) => {
    const result = service.post(action, payload);
    assert.ok(result.success, result.error);
    return result;
  };
  const signIn = () => post("admin_login", { password }).session;
  const session = signIn();
  const player = (name, nationality = "") => post("create_player", { session, name, nationality }).player;
  const draft = (a, b, changes = {}) => ({
    submission_id: "example-match-" + ++serial, player1_id: a.id, player2_id: b.id,
    date: today, player1_games: 3, player2_games: 1, player1_slaps: 2, player2_slaps: 0,
    ...(changes.match_type === "headtohead" ? { competition_name: "Singles review" } : {}),
    winner_side: 1, match_type: "friendly", ...changes
  });
  const correction = (match_id, changes) => {
    const args = { session, match_id, changes, reason: "Verify the staging result" };
    const preview = post("admin_preview_match", args);
    return { preview, commit: () => service.post("admin_commit_match", { ...args, revision: preview.revision }) };
  };
  const rated = (a, b, date) => {
    const result = post("submit_match", draft(a, b, { date, match_type: "headtohead", referee: "Demo referee" }));
    assert.equal(result.status, "pending");
    assert.ok(correction(result.match_id, { referee_verified: true }).commit().success);
    return result.match_id;
  };
  return { service, post, session, signIn, player, draft, correction, rated,
    snapshot: () => data, advance: ms => { now += ms; } };
}

test("player names and nationality survive friendly submission, rename and search", () => {
  const f = fixture();
  const player = f.player("A. McCarthy", "IE");
  const opponent = f.player("Nina Shah");
  f.post("submit_match", f.draft(player, opponent));
  const history = f.service.get("matches");
  assert.equal(history[0].player1, "A. McCarthy");
  assert.equal(history[0].competition_name, "");
  assert.equal(history[0].elo_applied, false);
  assert.equal(f.service.get("ratings").length, 0);
  assert.equal(f.service.get("player_profile", { player: "a. mccarthy" }).nationality, "IE");
  f.post("admin_update_player", { session: f.session, player_id: player.id, name: "Aoife McCarthy", nationality: "IE", reason: "Expand first name" });
  assert.equal(f.service.get("player_profile", { player: "A. McCarthy" }).name, "Aoife McCarthy");
  assert.equal(f.service.get("matches", { player: player.id }).length, 1);
});

test("a rated retry returns one receipt and rates once when accepted", () => {
  const f = fixture();
  const a = f.player("Amara Bell"), b = f.player("Finn O’Neill");
  const payload = f.draft(a, b, { match_type: "headtohead", referee: "Demo referee" });
  assert.match(f.service.post("submit_match", { ...payload, competition_name: "" }).error, /competition name/);
  const initial = f.post("submit_match", payload);
  assert.equal(f.post("submit_match", payload).match_id, initial.match_id);
  assert.equal(f.service.get("matches").length, 0);
  assert.equal(f.service.get("ratings").length, 0);
  assert.ok(f.correction(initial.match_id, { referee_verified: true }).commit().success);
  assert.equal(f.post("submit_match", payload).match_id, initial.match_id);
  assert.equal(f.service.get("matches").length, 1);
  assert.equal(f.service.get("player_profile", { id: a.id }).elo, 1016);
  assert.equal(f.service.get("player_profile", { id: b.id }).elo, 984);
  assert.notEqual(f.post("submit_match", f.draft(a, b)).match_id, initial.match_id);
});

test("production-rate public results immediately and only once", () => {
  const f = fixture({ ratePublicResults: true });
  const a = f.player("Amara Bell"), b = f.player("Finn O’Neill");
  const draft = f.draft(a, b, { match_type: "headtohead", referee: "Demo referee" });
  assert.match(f.service.post("submit_match", { ...draft, referee: "" }).error, /referee/);
  const receipt = f.post("submit_match", draft);
  assert.equal(receipt.status, "accepted");
  assert.equal(receipt.elo_applied, true);
  assert.equal(f.post("submit_match", draft).match_id, receipt.match_id);
  assert.equal(f.service.get("player_profile", { player: a.id }).elo, 1016);
  assert.equal(f.service.get("player_profile", { player: b.id }).elo, 984);
  const friendly = f.post("submit_match", f.draft(a, b));
  assert.equal(friendly.elo_applied, false);
  assert.equal(f.service.get("player_profile", { player: a.id }).elo, 1016);
});

test("Elo drops K after 5, 32 and 64 completed matches and applies BRA independently", () => {
  const cases = [
    [0, 0, 16, -16], [4, 4, 16, -16], [5, 4, 8, -32], [4, 5, 32, -8],
    [5, 5, 16, -16], [31, 5, 16, -16], [32, 5, 8, -16], [63, 5, 8, -16], [64, 5, 4, -16],
    [5, 31, 16, -16], [5, 32, 16, -8], [5, 63, 16, -8], [5, 64, 16, -4]
  ];
  for (const [firstGames, secondGames, firstChange, secondChange] of cases) {
    const state = context.createSlapsState();
    state.players = [{ id: "a", name: "Player A" }, { id: "b", name: "Player B" }];
    state.baseline = { verified: true, through: dayBefore(1), ratings: {
      a: { elo: 1000, games_played: firstGames, form5: "" },
      b: { elo: 1000, games_played: secondGames, form5: "" }
    } };
    state.matches = [{ match_id: 1, date: today, player1_id: "a", player2_id: "b", winner_id: "a", elo_applied: true }];
    context.slapsReplayRatings(state);
    assert.equal(state.matches[0].p1_elo_delta, firstChange, `P1 with ${firstGames} versus ${secondGames}`);
    assert.equal(state.matches[0].p2_elo_delta, secondChange, `P2 with ${secondGames} versus ${firstGames}`);
    assert.equal(state.ratings.a.games_played, firstGames + 1);
    assert.equal(state.ratings.b.games_played, secondGames + 1);
  }
});

test("rookie rankings show active rated players before their fifth match and exclude archived profiles", () => {
  const f = fixture();
  const [a, b, inactive, archived, newcomer] = ["Amara", "Ellis", "Dana", "Rory", "Ayo"].map(name => f.player(name));
  f.rated(inactive, archived, dayBefore(270));
  f.rated(archived, newcomer, dayBefore(1));
  f.post("admin_archive_player", { session: f.session, player_id: archived.id, archived: true, reason: "Archive test profile" });
  for (let round = 0; round < 4; round++) f.rated(a, b, today);
  const rookies = () => f.service.get("rookie_rankings");
  assert.equal(rookies().some(row => row.player_id === archived.id || row.player_id === inactive.id), false);
  assert.ok(rookies().some(row => row.player_id === a.id && row.games_played === 4 && !Object.hasOwn(row, "rank")));
  assert.equal(f.service.get("rookie_rankings", { limit: 1 }).length, 1);
  assert.equal(f.service.get("ratings").length, 0);
  f.post("submit_match", f.draft(inactive, newcomer));
  assert.ok(rookies().some(row => row.player_id === inactive.id));
  f.rated(a, b, today);
  assert.equal(rookies().some(row => row.player_id === a.id || row.player_id === b.id), false);
  assert.ok(f.service.get("ratings").every(row => row.games_played === 5));
  assert.equal(f.service.get("ratings").length, 2);
});

test("daily history ends with the last rated result of each day", () => {
  const f = fixture();
  const a = f.player("Amara Bell"), b = f.player("Ayo Mensah");
  const earlier = f.rated(a, b, dayBefore(1));
  const late = f.rated(b, a, dayBefore(1));
  const last = f.rated(a, b, today);
  f.post("submit_match", f.draft(a, b));
  const history = f.service.get("player_history", { id: a.id });
  assert.equal(history.points.filter(point => point.phase === "after").map(point => point.match_id).join(), [earlier, late, last].join());
  assert.equal(history.days.map(point => point.date).join(), [dayBefore(1), today].join());
  assert.equal(history.days.map(point => point.match_id).join(), [late, last].join());
  assert.equal(history.days.at(-1).elo, f.service.get("player_profile", { id: a.id }).elo);
});

test("manual tournament stages are required on entry and remain editable on older results", () => {
  const f = fixture();
  const a = f.player("Amara Bell"), b = f.player("Ayo Mensah");
  const draft = f.draft(a, b, { match_type: "tournament", competition_name: "Example Open", referee: "Demo referee" });
  assert.equal(f.service.post("submit_match", draft).code, "invalid_request");
  assert.equal(f.service.post("submit_match", { ...draft, stage: "practice" }).code, "invalid_request");
  const payload = { ...draft, stage: "quarter_final" };
  const result = f.post("submit_match", payload);
  assert.equal(result.status, "pending");
  assert.equal(f.post("admin_state", { session: f.session }).matches[0].stage, "quarter_final");
  assert.ok(f.correction(result.match_id, { referee_verified: true }).commit().success);
  assert.equal(f.post("submit_match", payload).match_id, result.match_id);
  const saved = () => f.service.get("matches").find(match => match.match_id === result.match_id);
  assert.equal(saved().stage, "quarter_final");
  assert.ok(f.service.get("download_matches").csv.includes('"quarter_final"'));
  assert.equal(saved().p1_elo_after, 1016);

  delete f.snapshot().matches[0].stage;
  assert.equal(saved().stage, "");
  assert.ok(f.correction(result.match_id, { player1_games: 4 }).commit().success);
  assert.equal(saved().stage, "");
  assert.ok(f.correction(result.match_id, { stage: "semi_final" }).commit().success);
  assert.equal(saved().stage, "semi_final");
  assert.equal(saved().p1_elo_after, 1016);
});

test("an admin can tag an existing historical match without changing its type, scores or Elo", () => {
  const f = fixture();
  const a = f.player("Amara Bell"), b = f.player("Ayo Mensah");
  const result = f.post("submit_match", f.draft(a, b, { date: dayBefore(3), match_type: "headtohead",
    competition_name: "Historical Championship", referee: "Demo referee" }));
  assert.ok(f.correction(result.match_id, { referee_verified: true }).commit().success);
  const tag = { match_id: result.match_id, stage: "final" };
  const before = structuredClone(f.snapshot().matches[0]);
  const ratings = structuredClone(f.snapshot().ratings);
  assert.equal(f.post("admin_state", { session: f.session }).matches[0].stage_editable, true);
  assert.equal(f.service.post("admin_set_match_stage", tag).code, "unauthorised");
  assert.equal(f.service.post("admin_set_match_stage", { ...tag, stage: "unrecognised", session: f.session }).success, false);
  assert.ok(f.post("admin_set_match_stage", { ...tag, session: f.session }).success);
  assert.deepEqual(f.snapshot().matches[0], { ...before, stage: "final" });
  assert.deepEqual(f.snapshot().ratings, ratings);
  assert.equal(f.service.get("matches")[0].stage, "final");
  assert.ok(f.correction(result.match_id, { player1_games: 4 }).commit().success);
  assert.equal(f.service.get("matches")[0].stage, "final");
  assert.ok(f.post("admin_set_match_stage", { ...tag, stage: "", session: f.session }).success);
  assert.equal(f.service.get("matches")[0].stage, "");
  assert.deepEqual(f.snapshot().ratings, ratings);
});

test("an archived tournament uses its existing matches for playoffs and player honours", () => {
  const f = fixture();
  const [a, b, c, d] = ["Amara", "Ayo", "Inez", "Mina"].map(name => f.player(name));
  const championship = "Historical World Championships";
  function recorded(first, second, date, name = championship) {
    const save = f.post("submit_match", f.draft(first, second, { date, competition_name: name,
      match_type: "tournament", stage: "league", referee: "Review referee" }));
    assert.ok(f.correction(save.match_id, { referee_verified: true }).commit().success);
    return save.match_id;
  }
  const group = recorded(a, b, dayBefore(8));
  const semi1 = recorded(a, b, dayBefore(7));
  const semi2 = recorded(c, d, dayBefore(7));
  const final = recorded(a, c, dayBefore(6));
  const third = recorded(d, b, dayBefore(6));
  const wrongFinalists = recorded(b, d, dayBefore(6));
  const otherCompetition = recorded(a, c, dayBefore(6), "A different tournament");
  const row = f.service.get("competition_options").find(item => item.name === championship);
  assert.equal(row.historical_bracket_eligible, true);
  const existingMatches = structuredClone(f.snapshot().matches);
  const existingRatings = structuredClone(f.snapshot().ratings);
  const brackets = { competition: row.id, semifinal_ids: [semi1, semi2], final_id: final, third_place_id: third,
    world_championship: true };
  assert.equal(f.service.post("admin_save_historical_bracket", brackets).code, "unauthorised");
  for (const badFinal of [semi1, wrongFinalists, otherCompetition]) {
    assert.equal(f.service.post("admin_save_historical_bracket", { ...brackets, session: f.session, final_id: badFinal }).success, false);
  }
  f.post("admin_save_historical_bracket", { ...brackets, session: f.session });
  const get = () => f.service.get("competition", { id: row.id }).historical_bracket;
  assert.equal(get().semifinals.map(match => match.match_id).join(), [semi1, semi2].join());
  assert.equal(get().final.match_id, final);
  assert.equal(get().third_place.match_id, third);
  assert.ok(!get().excluded_match_ids.includes(group));
  assert.equal(get().placements.map(place => place.player_id).join(), [a.id, c.id, d.id].join());
  assert.equal(f.service.get("matches", { competition: row.id }).find(match => match.match_id === final).stage, "final");
  const honour = player => f.service.get("player_profile", { id: player.id }).honours[0];
  assert.equal(honour(a).title, "World Champion");
  assert.equal(honour(a).event_id, row.id);
  assert.equal(honour(c).place, 2);
  assert.equal(honour(d).place, 3);
  f.post("admin_save_historical_bracket", { ...brackets, world_championship: false, session: f.session });
  assert.equal(honour(a).world_championship, false);
  f.post("admin_save_historical_bracket", { ...brackets, third_place_id: "", session: f.session });
  assert.equal(get().third_place, null);
  assert.equal(honour(d), undefined);
  assert.deepEqual(f.snapshot().matches, existingMatches);
  assert.deepEqual(f.snapshot().ratings, existingRatings);

  const edits = { session: f.session, match_id: semi1, reason: "Correct the historical semi-final winner",
    changes: { winner_side: 2 } };
  const safe = f.post("admin_preview_match", { ...edits, changes: { player1_games: 4 } });
  assert.equal(safe.historical_brackets_affected.length, 0);
  const preview = f.post("admin_preview_match", edits);
  assert.equal(preview.historical_brackets_affected[0].id, row.id);
  assert.equal(f.service.post("admin_commit_match", { ...edits, revision: preview.revision }).code, "historical_bracket_conflict");
  assert.ok(get());
  f.post("admin_commit_match", { ...edits, revision: preview.revision, resolve_historical_brackets: true });
  assert.equal(get(), null);
  assert.equal(honour(a), undefined);
  assert.equal(f.post("admin_state", { session: f.session }).historical_brackets.length, 1);
});

test("renaming an imported competition preserves its links, results and ratings", () => {
  const f = fixture();
  const a = f.player("Amara"), b = f.player("Ayo");
  const name = "Original Open";
  const result = f.post("submit_match", f.draft(a, b, { date: dayBefore(8), competition_name: name,
    match_type: "tournament", stage: "league", referee: "Review referee" }));
  assert.ok(f.correction(result.match_id, { referee_verified: true }).commit().success);
  f.snapshot().matches[0].event_id = "";
  f.snapshot().events = [];
  const [competition] = f.service.get("competition_options");
  const before = structuredClone(f.snapshot());
  const rename = { competition: competition.id, name: "Official Open" };
  assert.equal(f.service.post("admin_rename_competition", rename).code, "unauthorised");
  assert.equal(f.post("admin_rename_competition", { ...rename, session: f.session }).competition_id, competition.id);
  const options = f.service.get("competition_options");
  assert.deepEqual(Array.from(options, event => event.name), ["Official Open"]);
  for (const identifier of [name, rename.name, competition.id]) {
    assert.equal(f.service.get("competition", { id: identifier }).name, rename.name);
    const [match] = f.service.get("matches", { competition: identifier });
    assert.equal(match.match_id, result.match_id);
    assert.equal(match.competition_name, rename.name);
  }
  assert.equal(f.service.get("events").past[0].name, rename.name);
  assert.ok(f.service.get("download_matches").csv.includes('"Official Open"'));
  const [point] = f.service.get("player_history", { player: a.id }).points;
  assert.equal(point.event_id, competition.id);
  assert.equal(point.competition_name, rename.name);
  assert.deepEqual(f.snapshot().matches, before.matches);
  assert.deepEqual(f.snapshot().ratings, before.ratings);
  const later = f.post("submit_match", f.draft(a, b, { competition_name: name,
    match_type: "tournament", stage: "league", referee: "Review referee" }));
  assert.ok(f.correction(later.match_id, { referee_verified: true }).commit().success);
  assert.equal(f.service.get("competition_options").length, 1);
  assert.equal(f.service.get("matches", { competition: competition.id }).length, 2);
});

test("merging into a named destination moves a historical bracket and preserves original results", () => {
  const f = fixture();
  const [a, b, c, d] = ["Amara", "Ayo", "Inez", "Mina"].map(name => f.player(name));
  const record = (first, second, name, played) => {
    const receipt = f.post("submit_match", f.draft(first, second, { date: played, competition_name: name,
      match_type: "tournament", stage: "league", referee: "Review referee" }));
    assert.ok(f.correction(receipt.match_id, { referee_verified: true }).commit().success);
    return receipt.match_id;
  };
  const sourceName = "Championship playoffs";
  const targetName = "World Championship";
  const [semi1, semi2, final] = [record(a, b, sourceName, dayBefore(6)), record(c, d, sourceName, dayBefore(6)),
    record(a, c, sourceName, dayBefore(5))];
  const group = record(b, c, targetName, dayBefore(7));
  const [source, target] = [sourceName, targetName].map(name => f.service.get("competition_options").find(event => event.name === name));
  f.post("admin_save_historical_bracket", { session: f.session, competition: source.id, semifinal_ids: [semi1, semi2],
    final_id: final, world_championship: true });
  const request = { session: f.session, source: source.id, target: target.id };
  const firstPreview = f.post("admin_preview_competition_merge", request);
  assert.equal(firstPreview.matches_moved, 3);
  assert.equal(firstPreview.combined_match_count, 4);
  assert.equal(f.service.get("competition_options").length, 2);
  f.player("Quinn");
  const before = structuredClone(f.snapshot());
  assert.equal(f.service.post("admin_merge_competitions", { ...request, revision: firstPreview.revision }).success, false);
  assert.deepEqual(f.snapshot(), before);
  const preview = f.post("admin_preview_competition_merge", request);
  assert.equal(f.post("admin_merge_competitions", { ...request, revision: preview.revision }).competition_id, target.id);
  assert.deepEqual(Array.from(f.service.get("competition_options"), event => event.id), [target.id]);
  for (const identifier of [source.id, sourceName, target.id, targetName]) {
    assert.equal(f.service.get("competition", { id: identifier }).historical_bracket.final.match_id, final);
    const rows = f.service.get("matches", { competition: identifier });
    assert.deepEqual(Array.from(rows, match => match.match_id), [semi1, semi2, final, group]);
    assert.ok(rows.every(match => match.competition_name === targetName));
  }
  const [honour] = f.service.get("player_profile", { player: a.id }).honours;
  assert.equal(honour.event_id, target.id);
  assert.equal(honour.event_name, targetName);
  assert.equal(honour.title, "World Champion");
  assert.deepEqual(f.snapshot().matches, before.matches);
  assert.deepEqual(f.snapshot().ratings, before.ratings);
});

test("a date correction previews downstream changes and rejects a stale preview", () => {
  const f = fixture();
  const a = f.player("Ellis McCarthy"), b = f.player("Ayo Mensah"), c = f.player("Nina Shah");
  const moved = f.rated(a, b, dayBefore(3));
  const later = f.rated(b, c, dayBefore(2));
  const before = f.snapshot().ratings[c.id].elo;
  const first = f.correction(moved, { date: dayBefore(1) });
  assert.ok(first.preview.changes.some(row => row.match_id === later));
  assert.equal(f.snapshot().ratings[c.id].elo, before);
  f.player("Quinn Silva");
  assert.equal(first.commit().code, "stale_preview");
  assert.ok(f.correction(moved, { date: dayBefore(1) }).commit().success);
  assert.equal(f.service.get("matches").find(row => row.match_id === moved).date, dayBefore(1));
  assert.notEqual(f.snapshot().ratings[c.id].elo, before);
  const original = f.snapshot().audit.at(-1).before;
  assert.equal(original.date, dayBefore(3));
});

test("deleting a rated result previews the replay and keeps the original in the audit", () => {
  const f = fixture();
  const [a, b, c] = ["Amara", "Ellis", "Dara"].map(name => f.player(name));
  const removed = f.rated(a, b, dayBefore(3));
  const later = f.rated(a, c, dayBefore(1));
  const request = { session: f.session, match_id: removed, reason: "Duplicate submission", remove: true };
  const before = structuredClone(f.snapshot());
  assert.equal(f.service.post("admin_preview_match", { ...request, session: "" }).code, "unauthorised");
  const preview = f.post("admin_preview_match", request);
  assert.equal(preview.removing, true);
  assert.equal(preview.match.status, "void");
  assert.ok(preview.changes.some(row => row.match_id === later));
  assert.deepEqual(f.snapshot(), before);
  assert.equal(f.service.post("admin_commit_match", request).code, "stale_preview");

  f.snapshot().baseline.through = dayBefore(2);
  assert.equal(f.service.post("admin_preview_match", request).code, "unverified_history");
  f.snapshot().baseline.through = null;
  f.post("admin_commit_match", { ...request, revision: preview.revision });
  assert.deepEqual(Array.from(f.service.get("matches"), row => row.match_id), [later]);
  assert.equal(f.service.get("player_profile", { id: a.id }).elo, 1016);
  assert.equal(f.service.get("player_profile", { id: b.id }).elo, null);
  const audit = f.snapshot().audit.at(-1);
  assert.equal(audit.action, "admin_delete_result");
  assert.equal(audit.before.p1_elo_after, 1016);
  assert.equal(audit.after.match.status, "void");
});

test("the 270-day cutoff hides up to 15 rated matches and a friendly restores visibility", () => {
  const f = fixture();
  const fresh = f.player("A"), inactive = f.player("B"), established = f.player("C"), opponent = f.player("D");
  for (let i = 0; i < 16; i++) {
    f.rated(established, opponent, dayBefore(271));
    if (i < 15) f.rated(inactive, opponent, dayBefore(270));
  }
  for (let i = 0; i < 5; i++) f.rated(fresh, opponent, dayBefore(269));
  const ranking = id => f.service.get("ratings").some(row => row.player_id === id);
  assert.ok(ranking(fresh.id));
  assert.ok(ranking(established.id));
  assert.ok(!ranking(inactive.id));
  const old = f.service.get("player_profile", { id: inactive.id });
  assert.ok(old.inactive);
  assert.equal(old.games_played, 15);
  f.post("submit_match", f.draft(inactive, opponent));
  assert.ok(ranking(inactive.id));
  assert.equal(f.service.get("player_profile", { id: inactive.id }).elo, old.elo);
});

test("archive keeps the history and rating of the opponent", () => {
  const f = fixture();
  const a = f.player("A"), b = f.player("B");
  const match = f.rated(a, b, today);
  const old = f.service.get("player_profile", { id: b.id }).elo;
  const args = { session: f.session, player_id: a.id, reason: "Inactive account requested removal" };
  f.post("admin_archive_player", { ...args, archived: true });
  assert.ok(!f.service.get("player_directory").some(row => row.id === a.id));
  assert.equal(f.service.get("matches")[0].match_id, match);
  assert.equal(f.service.get("player_profile", { id: b.id }).elo, old);
  f.post("admin_archive_player", { ...args, archived: false });
  assert.ok(f.service.get("player_directory").some(row => row.id === a.id));
});

test("event applications are private until approved, and admin expiry is enforced", () => {
  const f = fixture();
  assert.equal(f.service.post("admin_state", {}).code, "unauthorised");
  f.post("admin_save_event", { session: f.session, name: "Open tournament", date: today, reason: "Create fixture" });
  const event = f.service.get("events").upcoming[0];
  f.post("tournament_apply", { event_id: event.id, name: "Amara Bell" });
  f.post("tournament_apply", { event_id: event.id, name: "amara bell" });
  assert.equal(f.service.get("events").upcoming[0].approved.length, 0);
  const { applications } = f.post("admin_state", { session: f.session });
  assert.equal(applications.length, 1);
  f.post("admin_save_event", { session: f.session, event_id: event.id, name: "Spring Open", date: today, reason: "Rename fixture" });
  f.post("admin_review_application", { session: f.session, application_id: applications[0].id, status: "approved", reason: "Approve fixture" });
  assert.equal(f.service.get("competition", { id: event.id }).approved[0].name, "Amara Bell");
  f.advance(9 * 60 * 60 * 1000);
  assert.equal(f.service.post("admin_state", { session: f.session }).code, "unauthorised");
});

function competition(f, names, settings = {}) {
  const players = Object.fromEntries([...names].map(name => [name, f.player(name)]));
  f.post("admin_save_event", {
    session: f.session, reason: "Set up the competition test", name: "Fixture Test", date: today,
    participant_ids: Object.values(players).map(player => player.id),
    format: "groups_knockout", group_count: 1, qualify_per_group: 4, win_points: 1, loss_points: 0,
    tiebreak: ["differential"], third_place: true, scorecard: false, elo_eligible: false, ...settings
  });
  const id = f.service.get("competition_options")[0].id;
  const view = () => f.service.get("competition", { id });
  const result = (game, winner, rounds1 = 2, rounds2 = 1, slaps1 = 0, slaps2 = 0) =>
    f.draft(players[game.player1], players[game.player2], {
      event_id: id, fixture_id: game.id, match_type: "tournament",
      winner_side: game.player1 === winner ? 1 : 2, player1_games: rounds1, player2_games: rounds2,
      player1_slaps: slaps1, player2_slaps: slaps2
    });
  return { id, view, result, players };
}

test("a completed managed tournament awards a podium and only explicitly marked winners are World Champion", () => {
  const f = fixture();
  const cup = competition(f, "ABCD", { format: "knockout", scorecard: true, world_championship: true });
  const honour = name => f.service.get("player_profile", { id: cup.players[name].id }).honours[0];
  assert.equal(cup.view().world_championship, true);
  for (const game of cup.view().fixtures.filter(item => item.stage === "semi_final")) {
    f.post("submit_match", cup.result(game, game.player1));
  }
  const final = cup.view().fixtures.find(item => item.stage === "final");
  f.post("submit_match", cup.result(final, final.player1));
  assert.equal(honour(final.player1), undefined);
  const bronze = cup.view().fixtures.find(item => item.stage === "third_place");
  f.post("submit_match", cup.result(bronze, bronze.player1));
  assert.equal(cup.view().status, "completed");
  assert.equal(honour(final.player1).title, "World Champion");
  assert.equal(honour(final.player2).place, 2);
  assert.equal(honour(bronze.player1).place, 3);
  assert.equal(honour(bronze.player2), undefined);
  f.post("admin_save_event", { session: f.session, event_id: cup.id, name: "Fixture Test", date: today,
    reason: "Correct the competition designation", world_championship: false });
  assert.equal(honour(final.player1).title, "Winner");

  const other = fixture();
  const bye = competition(other, "EF", { format: "knockout", scorecard: true, world_championship: true, third_place: false });
  other.post("admin_withdraw_player", { session: other.session, event_id: bye.id, player_id: bye.players.F.id,
    withdrawn: true, reason: "One entrant withdrew before play" });
  assert.equal(other.service.get("player_profile", { id: bye.players.E.id }).honours.length, 0);
});

test("the championship workbook's standings and all four knockout results are reproduced", () => {
  const f = fixture();
  const cup = competition(f, "ABCDEFG");
  const workbook = [
    ["E","G","G",2,4,2,3], ["A","D","A",1,2,2,0], ["C","F","C",2,0,0,0],
    ["B","E","B",3,1,1,2], ["G","A","A",2,4,0,2], ["D","C","C",1,3,4,1],
    ["F","D","F",2,2,1,0], ["C","G","C",2,1,2,1], ["A","B","B",2,2,0,2],
    ["G","F","F",0,2,0,0], ["B","C","C",0,0,0,0], ["E","A","A",0,2,0,0],
    ["C","E","E",2,5,3,1], ["F","B","B",0,2,0,0], ["D","G","D",2,1,2,0],
    ["E","F","E",4,4,3,1], ["B","D","B",3,0,0,0], ["A","C","A",4,0,1,1],
    ["F","A","A",0,2,0,2], ["D","E","D",3,1,1,2], ["G","B","B",4,1,3,1]
  ];
  const scheduled = cup.view().fixtures.filter(game => game.phase === "group");
  assert.equal(scheduled.length, 21);
  for (const [index, [a, b, winner, r1, r2, s1, s2]] of workbook.entries()) {
    const game = scheduled.find(game => [game.player1, game.player2].sort().join("") === [a, b].sort().join(""));
    const payload = cup.result(game, winner, ...(game.player1 === a ? [r1, r2, s1, s2] : [r2, r1, s2, s1]));
    const saved = f.post("submit_match", payload);
    if (index === 0) {
      assert.equal(f.post("submit_match", payload).match_id, saved.match_id);
      assert.equal(f.service.post("submit_match", { ...payload, submission_id: "another-fixture-request" }).code, "fixture_unavailable");
    }
    if (index < 20) assert.equal(cup.view().fixtures.find(game => game.id === "k-1-1").status, "waiting");
  }
  assert.equal(cup.view().groups[0].standings.map(row => [row.name, row.points, row.tiebreak].join(":")).join(","),
    "A:5:13,B:5:3,C:4:-2,D:2:0,E:2:-4,F:2:-7,G:1:-3");
  const play = (id, pair, winner, ...scores) => {
    const game = cup.view().fixtures.find(game => game.id === id);
    assert.equal(game.player1 + game.player2, pair);
    return f.post("submit_match", cup.result(game, winner, ...scores)).match_id;
  };
  const semi = play("k-1-1", "AD", "A", 3, 1, 3, 1);
  play("k-1-2", "BC", "B", 6, 2, 5, 4);
  const final = play("k-2-1", "AB", "B", 0, 2, 0, 2);
  const playoff = play("third-place", "DC", "C", 5, 7, 3, 5);
  assert.equal(cup.view().winner.name, "B");
  assert.equal(cup.view().status, "completed");
  assert.equal(cup.view().final_standings.map(row => row.name + row.rank).join(","), "B1,A2,C3,D4,E5,F6,G7");
  assert.equal(f.service.get("matches", { competition: cup.id }).length, 25);
  assert.equal(f.service.get("matches", { competition: cup.id }).find(match => match.match_id === playoff).stage, "third_place");
  assert.equal(f.service.get("matches", { player: cup.players.A.id }).length, 8);
  assert.equal(f.service.get("ratings").length, 0);

  const args = { session: f.session, match_id: semi, changes: { winner_side: 2 }, reason: "Correct a semi-final" };
  const preview = f.post("admin_preview_match", args);
  assert.ok(preview.competition_conflicts.some(item => item.match_id === final));
  assert.equal(f.service.post("admin_commit_match", { ...args, revision: preview.revision }).code, "fixture_conflict");
  assert.equal(cup.view().winner.name, "B");
  const replacement = { ...args, resolve_conflicts: true };
  const resolved = f.post("admin_preview_match", replacement);
  f.post("admin_commit_match", { ...replacement, revision: resolved.revision });
  assert.equal(cup.view().fixtures.find(game => game.id === "k-2-1").player1, "D");
  assert.equal(cup.view().winner, null);
  assert.equal(f.service.get("matches", { competition: cup.id }).length, 23);
  assert.equal(f.snapshot().matches.find(row => row.match_id === final).status, "void");
  assert.equal(f.snapshot().audit.at(-1).after.voided.length, 2);
});

test("group ties leave seeds undecided, and the playoff handles a bye", () => {
  const f = fixture();
  const cup = competition(f, "ABC", { qualify_per_group: 2 });
  const league = cup.view().fixtures.filter(game => game.phase === "group");
  for (const [index, fixture] of league.entries()) {
    f.post("submit_match", cup.result(fixture, ["A", "C", "B"][index], 1, 1));
  }
  assert.ok(cup.view().issues.some(issue => issue.includes("tie")));
  assert.equal(cup.view().fixtures.find(game => game.label === "Final").status, "waiting");

  const other = fixture();
  const knockout = competition(other, "ABCDE", { format: "knockout", third_place: false });
  assert.equal(knockout.view().fixtures.filter(game => game.round === 1 && game.status === "bye").length, 3);
  const ready = knockout.view().fixtures.find(game => game.round === 1 && game.status === "ready");
  other.post("admin_manage_fixture", { session: other.session, event_id: knockout.id, fixture_id: ready.id,
    cancelled: true, reason: "Venue unavailable" });
  assert.equal(other.service.post("submit_match", knockout.result(ready, ready.player1)).code, "fixture_unavailable");
  other.post("admin_manage_fixture", { session: other.session, event_id: knockout.id, fixture_id: ready.id,
    cancelled: false, reason: "Rescheduled" });
  other.post("admin_withdraw_player", { session: other.session, event_id: knockout.id,
    player_id: ready.player2_id, withdrawn: true, reason: "Player withdrawal" });
  assert.equal(knockout.view().fixtures.find(game => game.id === ready.id).status, "bye");
});

test("an organiser can resolve an exact seeding tie without changing recorded results", () => {
  const f = fixture();
  const cup = competition(f, "ABC", { qualify_per_group: 2 });
  const groupMatches = cup.view().fixtures.filter(game => game.phase === "group");
  for (const [index, game] of groupMatches.entries()) {
    f.post("submit_match", cup.result(game, ["A", "C", "B"][index], 1, 1));
  }
  const group = cup.view().groups[0];
  const { A, B, C } = cup.players;
  assert.deepEqual(Array.from(group.seeding_ties[0].player_ids), [A.id, B.id, C.id]);
  assert.equal(group.seeding_ties[0].rank, 1);
  assert.equal(cup.view().fixtures.find(game => game.stage === "final").status, "waiting");

  const action = "admin_resolve_group_tie";
  const order = { event_id: cup.id, group: group.name, player_ids: [C.id, B.id, A.id], reason: "Recorded playoff order" };
  assert.equal(f.service.post(action, order).code, "unauthorised");
  assert.equal(f.service.post(action, { ...order, session: f.session, player_ids: [C.id, B.id, B.id] }).success, false);
  const before = JSON.stringify(f.snapshot().matches);
  f.post(action, { ...order, session: f.session });
  assert.deepEqual(Array.from(cup.view().groups[0].standings, row => [row.id, row.rank]), [[C.id, 1], [B.id, 2], [A.id, 3]]);
  assert.equal(cup.view().groups[0].seeding_ties.length, 0);
  const final = cup.view().fixtures.find(game => game.stage === "final");
  assert.equal(final.status, "ready");
  assert.deepEqual([final.player1_id, final.player2_id], [C.id, B.id]);
  assert.equal(JSON.stringify(f.snapshot().matches), before);
  assert.equal(f.snapshot().audit.at(-1).action, action);
});

test("a rated fixture waits for verification and updates Elo and standings once", () => {
  const f = fixture();
  const cup = competition(f, "AB", { format: "knockout", elo_eligible: true });
  const game = cup.view().fixtures[0];
  const pending = f.post("submit_match", { ...cup.result(game, "A"), referee: "Fixture referee" });
  assert.equal(cup.view().fixtures[0].status, "pending");
  assert.equal(cup.view().fixtures[0].result, null);
  assert.equal(cup.view().stats.played, 0);
  assert.equal(f.service.get("matches").length, 0);
  assert.ok(f.correction(pending.match_id, { referee_verified: true }).commit().success);
  assert.equal(cup.view().winner.name, "A");
  assert.equal(cup.view().stats.rated, 1);
  assert.equal(f.service.get("player_profile", { id: cup.players.A.id }).elo, 1016);
});

test("uneven groups use the configured qualifying count after a withdrawal", () => {
  const f = fixture();
  const cup = competition(f, "ABCDE", { group_count: 2, qualify_per_group: 2 });
  f.post("admin_withdraw_player", { session: f.session, event_id: cup.id, player_id: cup.players.E.id,
    withdrawn: true, reason: "Withdrawal before play" });
  const remaining = cup.view().fixtures.filter(game => game.phase === "group" && game.status === "ready");
  assert.equal(remaining.length, 2);
  f.post("submit_match", cup.result(remaining[0], remaining[0].player1));
  assert.equal(cup.view().fixtures.find(game => game.label === "Semifinal 1").status, "waiting");
  f.post("submit_match", cup.result(remaining[1], remaining[1].player1));
  const semifinalists = cup.view().fixtures.filter(game => game.round === 1 && game.phase === "knockout");
  assert.equal(semifinalists.map(game => game.player1 + game.player2).join(","), "AD,BC");
  assert.equal(cup.view().groups[0].standings.find(row => row.name === "E").qualified, false);
});

test("historical and differently-cased competition names share a stable identifier", () => {
  const f = fixture();
  const a = f.player("A"), b = f.player("B");
  f.post("submit_match", f.draft(a, b, { competition_name: "Green Table Open" }));
  const [event] = f.service.get("competition_options");
  f.post("submit_match", f.draft(b, a, { competition_name: "  GREEN   TABLE Open  " }));
  assert.equal(f.service.get("competition_options").length, 1);
  const rows = f.service.get("matches", { competition: event.id });
  assert.equal(rows.length, 2);
  assert.ok(rows.every(row => row.event_id === event.id && row.competition_name === "Green Table Open"));
});

test("the fifth rated result qualifies a player, and calendar ranks include days without their own result", () => {
  const f = fixture();
  const [a, b, c, d] = ["A", "B", "C", "D"].map(name => f.player(name));
  const earlier = f.rated(a, b, dayBefore(3));
  const profile = () => f.service.get("player_profile", { player: a.id });
  assert.equal(profile().elo, 1016);
  for (let i = 0; i < 3; i++) f.rated(a, b, dayBefore(3));
  assert.equal(profile().games_played, 4);
  assert.equal(profile().rank_status, "unranked");
  assert.equal(f.service.get("ratings", { includeInactive: "1" }).length, 0);
  assert.ok(f.service.get("player_directory").some(player => player.id === a.id && player.elo === profile().elo));
  f.rated(a, b, dayBefore(2));
  assert.equal(profile().rank_status, "ranked");
  assert.equal(f.service.get("ratings")[0].player_id, a.id);
  for (let i = 0; i < 6; i++) f.rated(c, d, dayBefore(1));
  const view = () => f.service.get("player_history", { player: a.id });
  const first = view().points.find(point => point.match_id === earlier && point.phase === "after");
  assert.equal(first.rank, null);
  assert.equal(first.rank_status, "unranked");
  assert.equal(first.elo, 1016);
  assert.equal(view().days.at(-1).rank, 1);
  assert.equal(view().rank_timeline.at(-1).date, dayBefore(1));
  assert.equal(view().rank_timeline.at(-1).rank, 2);
  assert.equal(view().rank_timeline.at(-1).elo, profile().elo);
  assert.equal(view().best_rank.rank, 1);
  assert.equal(view().best_rank.date, dayBefore(2));
  f.snapshot().baseline.verified = false;
  const unverified = view().points.find(point => point.match_id === earlier && point.phase === "after");
  assert.equal(unverified.elo, 1016);
  assert.equal(unverified.rank, null);
  assert.equal(unverified.rank_status, "unavailable");
  assert.match(unverified.rank_reason, /baseline/);
});

test("merging duplicate players resolves conflicts then reproduces a clean Elo sequence", () => {
  const f = fixture();
  const control = fixture();
  const enroll = fixture => ["Joe", "Joseph", "Amara", "Dara"].map(name => fixture.player(name));
  const [source, target, a, b] = enroll(f);
  const [, canonical, ca, cb] = enroll(control);
  const keep = f.rated(source, a, dayBefore(5));
  f.rated(target, a, dayBefore(5));
  f.rated(source, target, dayBefore(4));
  f.rated(a, b, dayBefore(3));
  for (let i = 0; i < 4; i++) f.rated(b, target, dayBefore(1));
  control.rated(canonical, ca, dayBefore(5));
  control.rated(ca, cb, dayBefore(3));
  for (let i = 0; i < 4; i++) control.rated(cb, canonical, dayBefore(1));

  const args = { session: f.session, source: source.id, target: target.id };
  const before = structuredClone(f.snapshot());
  assert.equal(f.service.post("admin_preview_player_merge", { ...args, session: "" }).code, "unauthorised");
  const incomplete = f.post("admin_preview_player_merge", args);
  assert.equal(incomplete.can_commit, false);
  assert.equal(incomplete.conflicts.length, 2);
  const resolutions = Object.fromEntries(incomplete.conflicts.map(conflict =>
    [conflict.id, conflict.type === "self_match" ? "void" : `keep:${keep}`]));
  assert.equal(f.service.post("admin_merge_players", { ...args, revision: incomplete.revision }).code, "player_merge_conflict");
  assert.deepEqual(f.snapshot(), before);
  const preview = f.post("admin_preview_player_merge", { ...args, resolutions });
  assert.equal(preview.can_commit, true);
  assert.equal(preview.merged_player.games_played, 5);
  assert.ok(preview.ratings.some(row => row.player_id === b.id));
  const merged = f.post("admin_merge_players", { ...args, resolutions, revision: preview.revision });
  assert.equal(merged.player_id, target.id);
  assert.deepEqual(f.snapshot().ratings, control.snapshot().ratings);
  for (const reference of [source.id, source.name, target.id]) {
    const view = f.service.get("player_profile", { player: reference });
    assert.equal(view.id, target.id);
    assert.equal(view.rank_status, "ranked");
    assert.ok(f.service.get("player_history", { player: reference }).best_rank);
  }
  assert.equal(f.service.get("matches").length, 6);
  assert.equal(f.snapshot().matches.filter(row => row.status === "void").length, 2);
});

test("an unconfigured preview returns a setup error without opening an admin session", () => {
  const state = context.createSlapsState();
  const service = context.createSlapsService({ read: () => state, write: () => assert.fail("Unexpected auth write") },
    { adminConfigured: false, verifyPassword: () => assert.fail("Unexpected password check") });
  assert.equal(service.post("admin_login", { password: "sample" }).code, "admin_unconfigured");
});

test("the scheduled scorecard opens on the tournament date and immediately rates a public result", () => {
  const f = fixture();
  const a = f.player("A"), b = f.player("B");
  const scheduled = dayBefore(-1);
  f.post("admin_save_event", {
    session: f.session, reason: "Schedule the official test tournament", name: "Scheduled Cup",
    date: scheduled, participant_ids: [a.id], format: "groups_knockout", group_count: 1,
    qualify_per_group: 4, meetings_per_pair: 2, include_approved: true
  });
  const id = f.service.get("competition_options")[0].id;
  const view = () => f.service.get("competition", { id });
  assert.equal(view().format_rules.scorecard, true);
  assert.equal(view().format_rules.elo_eligible, true);
  for (const name of ["B", "C", "D", "Still pending"])
    f.post("tournament_apply", { event_id: id, name });
  const { applications } = f.post("admin_state", { session: f.session });
  for (const application of applications.slice(0, 3)) {
    f.post("admin_review_application", { session: f.session, application_id: application.id,
      status: "approved", reason: "Confirm a registered entrant" });
  }
  const firstFixture = view().fixtures.find(game => game.phase === "group");
  assert.equal(firstFixture.stage, "league");
  assert.equal(view().participants.map(row => row.name).join(","), "A,B,C,D");
  assert.equal(firstFixture.status, "scheduled");
  assert.equal(f.service.get("events").upcoming[0].id, id);
  assert.equal(f.service.get("events").upcoming[0].has_league_scorecard, true);
  assert.equal(f.service.get("events").upcoming[0].registration_open, true);
  const draft = f.draft(a, b, { match_type: "tournament", event_id: id, fixture_id: firstFixture.id, referee: "Cup referee" });
  assert.equal(f.service.post("submit_match", draft).code, "fixture_not_open");

  f.advance(86400000);
  const session = f.signIn();
  const result = { ...draft, date: scheduled };
  assert.equal(view().status, "in_progress");
  assert.equal(view().as_of, scheduled);
  assert.equal(f.service.get("events").in_progress[0].id, id);
  assert.equal(f.service.get("events").in_progress[0].registration_open, false);
  assert.equal(f.service.post("tournament_apply", { event_id: id, name: "Late applicant" }).success, false);
  assert.equal(view().fixtures.find(game => game.id === firstFixture.id).status, "ready");
  assert.equal(f.service.post("submit_match", { ...result, date: today }).code, "fixture_not_open");
  assert.equal(f.service.post("submit_match", { ...result, referee: "" }).code, "invalid_request");
  f.snapshot().baseline.verified = false;
  assert.equal(f.service.post("submit_match", result).code, "unverified_history");
  assert.equal(f.service.get("matches", { competition: id }).length, 0);
  assert.equal(view().fixtures.find(game => game.id === firstFixture.id).status, "ready");
  f.snapshot().baseline.verified = true;

  const saved = f.post("submit_match", result);
  assert.equal(saved.status, "accepted");
  assert.equal(saved.elo_applied, true);
  assert.equal(f.service.get("player_profile", { id: a.id }).elo, 1016);
  assert.equal(f.service.get("matches", { competition: id })[0].match_id, saved.match_id);
  assert.equal(f.service.get("matches", { competition: id })[0].stage, "league");
  assert.equal(view().groups[0].standings[0].wins, 1);
  assert.equal(view().stats.rated, 1);
  assert.equal(view().fixtures.find(game => game.id === firstFixture.id).status, "complete");
  assert.ok(f.service.get("player_history", { id: a.id }).points.some(point => point.match_id === saved.match_id && point.elo === 1016));

  const retry = f.post("submit_match", result);
  assert.equal(retry.replayed, true);
  assert.equal(retry.match_id, saved.match_id);
  assert.equal(f.service.post("submit_match", { ...result, submission_id: "duplicate-cup-fixture" })
    .code, "fixture_unavailable");
  assert.equal(f.service.get("matches", { competition: id }).length, 1);
  assert.equal(f.service.post("admin_preview_match", { match_id: saved.match_id, changes: { winner_side: 2 },
    reason: "Try correcting the fixture without a session" }).code, "unauthorised");
  const { events } = f.post("admin_state", { session });
  assert.ok(events[0].roster_locked);
  assert.equal(events[0].participant_ids.length, 4);
  assert.equal(f.service.post("admin_save_event", { session, event_id: id, name: events[0].name, date: scheduled,
    meetings_per_pair: 3, reason: "Try changing the schedule" }).code, "roster_locked");
});

test("an explicitly unrated League scorecard still updates tournament standings", () => {
  const f = fixture();
  const a = f.player("A"), b = f.player("B");
  const settings = { session: f.session, reason: "Test an unrated scorecard", name: "Unrated League", date: today,
    format: "round_robin", participant_ids: [a.id, b.id], elo_eligible: false };
  f.post("admin_save_event", settings);
  const id = f.service.get("competition_options")[0].id;
  const view = () => f.service.get("competition", { id });
  assert.equal(view().format_rules.scorecard, true);
  assert.equal(view().format_rules.elo_eligible, false);
  const game = view().fixtures[0];
  const receipt = f.post("submit_match", f.draft(a, b, { event_id: id, fixture_id: game.id, match_type: "tournament" }));
  assert.equal(receipt.status, "accepted");
  assert.equal(receipt.elo_applied, false);
  assert.equal(f.service.get("player_profile", { id: a.id }).elo, null);
  assert.equal(view().fixtures[0].status, "complete");
  assert.equal(view().groups[0].standings[0].wins, 1);
});

test("public knockout scores rate once and immediately fill the final", () => {
  const f = fixture();
  const cup = competition(f, "ABCD", { scorecard: true, elo_eligible: true });
  const play = game => {
    const draft = { ...cup.result(game, game.player1), referee: "Cup referee" };
    const saved = f.post("submit_match", draft);
    assert.equal(saved.elo_applied, true);
    assert.equal(f.post("submit_match", draft).match_id, saved.match_id);
    return saved.match_id;
  };
  for (const game of cup.view().fixtures.filter(item => item.phase === "group")) play(game);

  const semifinals = cup.view().fixtures.filter(game => game.phase === "knockout" && game.round === 1);
  assert.equal(semifinals.length, 2);
  assert.ok(semifinals.every(game => game.stage === "semi_final"));
  const semifinalIds = semifinals.map(play);
  const final = cup.view().fixtures.find(game => game.phase === "knockout" && game.round === 2);
  assert.equal(final.status, "ready");
  assert.equal(final.stage, "final");
  assert.equal([final.player1, final.player2].join(","), semifinals.map(game => game.player1).join(","));
  const matches = f.service.get("matches", { competition: cup.id });
  assert.equal(matches.length, 8);
  assert.ok(semifinalIds.every(id => matches.some(match => match.match_id === id && match.elo_applied)));
  assert.ok(semifinalIds.every(id => matches.find(match => match.match_id === id).stage === "semi_final"));
});

test("deleting a semi-final requires confirming the affected final and reopens its fixture", () => {
  const f = fixture();
  const cup = competition(f, "ABCD", { format: "knockout", scorecard: true, elo_eligible: true });
  const play = game => f.post("submit_match", { ...cup.result(game, game.player1), referee: "Cup referee" });
  const opening = cup.view().fixtures.filter(fixture => fixture.stage === "semi_final");
  const semi = play(opening[0]);
  play(opening[1]);
  const final = play(cup.view().fixtures.find(fixture => fixture.stage === "final"));
  const payload = { session: f.session, match_id: semi.match_id, reason: "Incorrect fixture score", remove: true };
  const preview = f.post("admin_preview_match", payload);
  assert.ok(preview.competition_conflicts.some(row => row.match_id === final.match_id));
  assert.equal(f.service.post("admin_commit_match", { ...payload, revision: preview.revision }).code, "fixture_conflict");
  const resolved = { ...payload, resolve_conflicts: true };
  const ready = f.post("admin_preview_match", resolved);
  f.post("admin_commit_match", { ...resolved, revision: ready.revision });
  assert.equal(cup.view().fixtures.find(fixture => fixture.id === opening[0].id).status, "ready");
  assert.equal(cup.view().fixtures.find(fixture => fixture.stage === "final").status, "waiting");
  assert.equal(f.service.get("matches", { competition: cup.id }).length, 1);
});

test("a 16-player knockout distinguishes early knockouts from the named rounds", () => {
  const f = fixture();
  const participants = [..."ABCDEFGHIJKLMNOP"].map(name => f.player(name).id);
  f.post("admin_save_event", { session: f.session, name: "Knockout Cup", date: today,
    reason: "Verify the full bracket", format: "knockout", scorecard: true, third_place: true, participant_ids: participants });
  const id = f.service.get("competition_options")[0].id;
  const counts = {};
  for (const game of f.service.get("competition", { id }).fixtures) counts[game.stage] = (counts[game.stage] || 0) + 1;
  assert.deepEqual(counts, { knockout: 8, quarter_final: 4, semi_final: 2, final: 1, third_place: 1 });
});

test("the league can schedule 20 players twice or eight players three times", () => {
  for (const [size, meetings] of [[20, 2], [8, 3]]) {
    const f = fixture();
    const names = "ABCDEFGHIJKLMNOPQRST".slice(0, size);
    const cup = competition(f, names, { scorecard: true, meetings_per_pair: meetings });
    const scheduled = cup.view().fixtures.filter(game => game.phase === "group");
    assert.equal(scheduled.length, size * (size - 1) / 2 * meetings);
    assert.equal(new Set(scheduled.map(game => game.id)).size, scheduled.length);
    const rivals = scheduled.filter(game => [game.player1, game.player2].sort().join("") === "AB");
    assert.equal(rivals.map(game => game.meeting).join(","), Array.from({ length: meetings }, (_, i) => i + 1).join(","));
    assert.equal(rivals[1].player1, "B");
  }
});

test("the scorecard uses the requested four or eight seeds and supports custom opening pairings", () => {
  for (const [qualifiers, pairings, expected] of [
    [4, [], "AC,BD"], [8, [], "AH,BG,CF,DE"], [4, [[1, 4], [2, 3]], "AD,BC"]
  ]) {
    const f = fixture();
    const cup = competition(f, "ABCDEFGH", { scorecard: true, qualify_per_group: qualifiers, seed_pairs: pairings });
    for (const game of cup.view().fixtures.filter(item => item.phase === "group"))
      f.post("submit_match", cup.result(game, game.player1));
    assert.equal(cup.view().groups[0].standings.filter(row => row.qualified).length, qualifiers);
    const round = cup.view().fixtures.filter(game => game.phase === "knockout" && game.round === 1);
    assert.equal(round.map(game => game.player1 + game.player2).sort().join(","), expected);
    assert.ok(round.every(game => game.stage === (qualifiers === 8 ? "quarter_final" : "semi_final")));
  }
});
