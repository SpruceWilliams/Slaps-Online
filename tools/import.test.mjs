import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createContext, runInContext } from "node:vm";

const context = createContext({});
for (const source of ["Core", "Competition", "History", "Import"]) {
  runInContext(readFileSync(new URL(`../backend/${source}.gs`, import.meta.url), "utf8"), context);
}
const hash = value => createHash("sha256").update(value).digest("hex");
const today = "2026-11-25";

function sourceRows() {
  return {
    matches: [
      ["Match ID", "Date", "Player 1", "Player 2", "Winner Name", "Match Type", "Elo Applied", "Ref Name", "Competition",
        "Player 1 Games", "Player 2 Games", "Player 1 Slaps", "Player 2 Slaps",
        "P1 Elo Before", "P2 Elo Before", "P1 Elo After", "P2 Elo After", "P1 Elo Delta", "P2 Elo Delta", "Player 2 Red"],
      [13, "2026-11-24", "Aoife McCarthy", "Nina Shah", "Aoife McCarthy", "Head-to-head", true, "Review referee", "City Open",
        3, 1, 2, 0, 1123, 927, 1137, 914, 14, -13, -2],
      [16, "2026-11-20", "Aoife McCarthy", "Ayo Mensah", "Ayo Mensah", "Friendly", false, "", "", 1, 3, "", "",
        "", "", "", "", "", "", ""]
    ],
    ratings: [
      ["player_name", "Elo", "Matches Played", "Flag", "Form 5"],
      ["Aoife McCarthy", 1249, 36, "IE", "WWLLW"], ["Nina Shah", 933, 5, "🇬🇧", "LLWWW"]
    ],
    players: [["Player Name", "Nationality"], ["Ayo Mensah", "GH"], ["Empty Profile", "JP"]],
    events: [["Event Name", "Date", "Venue"], ["Autumn Open", "2026-11-30", "Community club"]]
  };
}

function startService(initialState) {
  let state = initialState;
  const password = randomBytes(24).toString("hex");
  const service = context.createSlapsService({ read: () => state, write: next => { state = next; } }, {
    today: () => today, now: () => Date.parse(today), hash,
    token: () => randomBytes(32).toString("hex"), verifyPassword: candidate => candidate === password
  });
  const post = (action, payload) => {
    const response = service.post(action, payload);
    assert.equal(response.success, true, response.error);
    return response;
  };
  const { session } = post("admin_login", { password });
  return { state: () => state, post, session, service };
}

test("legacy import preserves match IDs, original scores and Elo snapshots, plus authoritative checkpoint counts", () => {
  const input = sourceRows();
  const original = structuredClone(input);
  const { state, summary } = context.slapsImportLegacy(input, { hash, today });
  const a = state.players.find(player => player.name === "Aoife McCarthy");
  const b = state.players.find(player => player.name === "Nina Shah");
  assert.deepEqual(input, original);
  assert.equal(summary.elo_mode, "checkpoint");
  assert.equal(summary.checkpoint_date, "2026-11-24");
  assert.equal(state.release_import.through, "2026-11-24");
  assert.equal(summary.highest_match_id, 16);
  assert.equal(summary.rated_matches, 1);
  assert.equal(summary.players, 4);
  assert.equal(summary.registered_players, 2);
  assert.equal(b.nationality, "GB");
  assert.equal(state.events[0].date, "2026-11-30");
  assert.equal(state.events[0].history_only, false);
  assert.equal(state.matches[0].p1_elo_before, 1123);
  assert.equal(state.matches[0].p2_elo_delta, -13);
  assert.equal(state.matches[0].player2_slaps, 0);
  assert.equal(state.matches[0].player2_red, -2);
  assert.equal(state.matches[1].player2_slaps, "");
  assert.equal(state.matches[1].p1_elo_after, "");
  assert.equal(state.baseline.ratings[a.id].elo, 1249);
  assert.equal(state.baseline.ratings[a.id].games_played, 36);
  assert.equal(state.baseline.ratings[a.id].form5, "WWLLW");
  assert.match(summary.warnings.join("\n"), /36 rated matches in Ratings, 1 in Matches/);
  assert.match(summary.warnings.join("\n"), /Match 13: player2_red is negative/);
  assert.notEqual(state.baseline.ratings[a.id], state.ratings[a.id]);
  assert.deepEqual(Array.from(state.applications), []);
  assert.equal(Object.keys(state.auth.sessions).length, 0);
});

test("legacy import reports missing authoritative ratings and inconsistent identity or match records", () => {
  function bad(change, message) {
    const input = sourceRows();
    change(input);
    assert.throws(() => context.slapsImportLegacy(input, { hash, today }), message);
  }
  bad(input => input.ratings.pop(), /missing authoritative Elo and rated match count for Nina Shah/);
  bad(input => { input.matches[1][2] = "Aoife Mccarthy"; }, /conflicts with “Aoife McCarthy”/);
  bad(input => { input.matches[1][4] = "Empty Profile"; }, /winner must be one of the two/);
  bad(input => { input.matches[2][0] = 13; }, /duplicate match ID 13/);
  bad(input => { input.matches[1][1] = "2026-02-30"; }, /real calendar date/);
  bad(input => { input.matches[1][6] = ""; }, /explicit TRUE or FALSE/);
  bad(input => { input.checkpoint_date = "2026-11-20"; }, /cannot predate/);
  bad(input => { input.checkpoint_date = "2026-11-26"; }, /cannot be in the future/);
});

test("workbook player aliases preserve old links and match associations", () => {
  const input = sourceRows();
  input.players = [
    ["player_name", "nationality", "aliases"],
    ["Aoife McCarthy", "IE", "A. McCarthy\nAoife M."]
  ];
  input.matches[1][2] = "A. McCarthy";
  input.matches[1][4] = "A. McCarthy";
  const { state } = context.slapsImportLegacy(input, { hash, today });
  const { service } = startService(state);
  assert.equal(service.get("player_profile", { player: "A. McCarthy" }).name, "Aoife McCarthy");
  const oldId = "import-player-" + hash("Aoife M.").slice(0, 24);
  assert.equal(service.get("player_profile", { player: oldId }).name, "Aoife McCarthy");
  assert.equal(service.get("matches", { player: "Aoife M." }).length, 2);
  input.players.push(["A. McCarthy", "GB", ""]);
  assert.throws(() => context.slapsImportLegacy(input, { hash, today }), /is already used/);
});

test("the next result uses the saved checkpoint and keeps the complete legacy ledger untouched", () => {
  const { state: imported } = context.slapsImportLegacy(sourceRows(), { hash, today });
  const { state, post, session, service } = startService(imported);
  const a = state().players.find(player => player.name === "Aoife McCarthy");
  const b = state().players.find(player => player.name === "Nina Shah");
  post("admin_save_event", { session, date: today, format: "round_robin", participant_ids: [a.id, b.id],
    name: "First live scorecard", reason: "Verify an isolated legacy import" });
  const event = service.get("competition", { name: "First live scorecard" });
  const before = JSON.stringify(state().matches);
  const receipt = post("submit_match", { submission_id: "isolated-import-1", event_id: event.id,
    fixture_id: event.fixtures[0].id, player1_id: a.id, player2_id: b.id, date: today, match_type: "tournament",
    winner_side: 1, player1_games: 3, player2_games: 1, player1_slaps: 2, player2_slaps: 0, referee: "Review referee" });
  const probability = 1 / (1 + 10 ** ((933 - 1249) / 400));
  assert.equal(receipt.elo_applied, true);
  assert.equal(receipt.match_id, 17);
  assert.equal(state().ratings[a.id].elo, Math.round(1249 + (8 / 2) * (1 - probability)));
  assert.equal(state().ratings[b.id].elo, Math.round(933 - 64 * (1 - probability)));
  assert.equal(state().ratings[a.id].games_played, 37);
  assert.equal(state().ratings[b.id].games_played, 6);
  assert.equal(JSON.stringify(state().matches.slice(0, -1)), before);
});

test("replay import ignores spreadsheet Elo, respects chronological order, and allows a historical deletion to recalculate", () => {
  const input = sourceRows();
  delete input.ratings;
  input.elo_mode = "replay";
  input.checkpoint_date = "2026-11-25";
  const [header, rated, friendly] = input.matches;
  const earlier = [99, "2026-11-22", ...rated.slice(2)];
  const sameDayFirst = [3, "2026-11-24", ...rated.slice(2)];
  sameDayFirst[4] = "Nina Shah";
  rated[13] = "#REF!";
  friendly[13] = 2000;
  input.matches = [header, rated, friendly, sameDayFirst, earlier];
  const { state: imported, summary } = context.slapsImportLegacy(input, { hash, today });
  assert.equal(summary.elo_mode, "replay");
  assert.equal(summary.through, "2026-11-24");
  assert.equal(summary.checkpoint_date, null);
  assert.equal(summary.rated_matches, 3);
  assert.equal(summary.ratings, 2);
  assert.equal(imported.baseline.verified, true);
  assert.equal(imported.baseline.through, null);
  assert.equal(Object.keys(imported.baseline.ratings).length, 0);
  assert.equal(imported.release_import.elo_mode, "replay");
  assert.equal(Array.from(imported.matches, row => row.match_id).join(","), "13,16,3,99");
  const byId = Object.fromEntries(imported.matches.map(row => [row.match_id, row]));
  assert.equal(byId[99].p1_elo_before, 1000);
  assert.equal(byId[99].p1_elo_after, 1016);
  assert.equal(byId[3].p1_elo_before, 1016);
  assert.equal(byId[3].p1_elo_after, 999);
  assert.equal(byId[13].p1_elo_before, 999);
  assert.equal(byId[13].p1_elo_after, 1015);
  assert.equal(byId[16].p1_elo_before, "");
  const a = byId[99].player1_id;
  assert.equal(imported.ratings[a].form5, "WLW");

  const { state, post, session } = startService(imported);
  const edits = { session, match_id: 99, remove: true, reason: "Remove an incorrect historic result" };
  const preview = post("admin_preview_match", edits);
  assert.equal(preview.removing, true);
  post("admin_commit_match", { ...edits, revision: preview.revision });
  assert.equal(state().ratings[a].games_played, 2);
  assert.equal(state().ratings[a].elo, 1001);
  assert.equal(state().matches.find(row => row.match_id === 3).p1_elo_before, 1000);
});
