import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { extname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createContext, runInContext } from "node:vm";
import { setTimeout as delay } from "node:timers/promises";

const root = fileURLToPath(new URL("..", import.meta.url));
const baseline = process.env.SLAPS_PREVIEW_BASELINE;
const port = Number(process.env.SLAPS_PREVIEW_PORT || 4180);
const previewPassword = process.env.SLAPS_PREVIEW_ADMIN || "";
const hash = value => createHash("sha256").update(String(value)).digest("hex");
const configuredPassword = hash(previewPassword);
const context = createContext({});
for (const name of ["Core", "Competition", "History"]) {
  runInContext(readFileSync(resolve(root, "backend", name + ".gs"), "utf8"), context);
}

function localDay(daysAgo = 0) {
  const date = new Date();
  date.setDate(date.getDate() - daysAgo);
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, "0"), String(date.getDate()).padStart(2, "0")].join("-");
}

let state = context.createSlapsState();
const store = {
  read: () => structuredClone(state),
  write: value => { state = structuredClone(value); }
};
const clock = {
  now: () => Date.now(),
  today: localDay,
  adminConfigured: Boolean(previewPassword),
  token: () => randomBytes(32).toString("base64url"),
  hash,
  verifyPassword: value => Boolean(previewPassword) && timingSafeEqual(
    Buffer.from(hash(value), "hex"), Buffer.from(configuredPassword, "hex")
  )
};
const service = context.createSlapsService(store, clock);

// Demo fixtures are intentionally fictional and never copied into Sheets.
function seedPreview() {
  const seedSecret = randomBytes(24).toString("hex");
  const seed = context.createSlapsService(store, {
    ...clock, adminConfigured: true, verifyPassword: value => value === seedSecret
  });
  const post = (action, payload) => {
    const result = seed.post(action, payload);
    if (!result.success) throw new Error("Preview fixture could not be seeded: " + result.error);
    return result;
  };
  const session = post("admin_login", { password: seedSecret }).session;
  const players = [
    ["Ellis McCarthy", "GB"], ["Amara Bell", "IE"], ["Ayo Mensah", "GH"],
    ["Nina Shah", "IN"], ["Inez Laurent", "FR"], ["Finn O’Neill", "IE"],
    ["Jules Okafor", "NG"], ["Mina Park", "KR"], ["Remy Clark", "CA"],
    ["Harper Ali", "GB"], ["Dev Singh", "IN"], ["Rory Martin", "AU"],
    ["Noor van Dijk", "NL"], ["Lea Berger", "DE"], ["Sam Taylor", ""],
    ["Alex Rivera", "ES"]
  ].map(([name, nationality]) => post("create_player", { session, name, nationality }).player.id);
  const inactive = post("create_player", { session, name: "Casey Stone", nationality: "NZ" }).player.id;
  const friendlyOnly = post("create_player", { session, name: "Quinn Silva", nationality: "PT" }).player.id;
  const reason = "Seed the fictional review fixture";
  post("admin_save_event", {
    session, name: "ISF Autumn Open", date: localDay(-18), reason, format: "groups_knockout",
    scorecard: true, include_approved: true, participant_ids: players.slice(0, 6),
    group_count: 1, qualify_per_group: 4, meetings_per_pair: 2, elo_eligible: true
  });
  const event = post("admin_state", { session }).events[0];
  for (const name of ["Amara Bell", "Ayo Mensah"]) post("tournament_apply", { event_id: event.id, name });
  const application = post("admin_state", { session }).applications[0];
  post("admin_review_application", { session, application_id: application.id, status: "approved", reason });

  function match(index, player1_id, player2_id, daysAgo, match_type) {
    const result = post("submit_match", {
      submission_id: "preview-seed-" + index, date: localDay(daysAgo), player1_id, player2_id,
      winner_side: index % 5 ? 1 : 2, match_type, referee: "Review referee",
      ...(match_type === "tournament" ? { stage: "league" } : {}),
      competition_name: match_type === "friendly" ? "" : ["Green Table League", "Open Table Series"][index % 2],
      player1_games: 2 + index % 5, player2_games: 1 + index % 4,
      player1_slaps: 2 + index % 4, player2_slaps: 1 + index % 3
    });
    if (result.status === "pending") {
      const correction = { session, match_id: result.match_id, changes: { referee_verified: true }, reason };
      const forecast = post("admin_preview_match", correction);
      post("admin_commit_match", { ...correction, revision: forecast.revision });
    }
  }

  match(0, inactive, players[0], 310, "headtohead");
  for (let i = 1; i < 497; i++) {
    const opponent = (i + 1 + Math.floor(i / players.length) % (players.length - 1)) % players.length;
    match(i, players[i % players.length], players[opponent],
      Math.floor((497 - i) / 3), i <= 88 && i % 7 === 0 ? "tournament" : i <= 88 ? "headtohead" : "friendly");
  }
  match(497, friendlyOnly, players[1], 1, "friendly");
  post("admin_save_event", {
    session, name: "ISF Review Cup", date: localDay(), location: "The Green Table",
    participant_ids: players.slice(0, 8), format: "groups_knockout", group_count: 1, scorecard: true,
    qualify_per_group: 4, win_points: 1, loss_points: 0, tiebreak: ["differential"],
    match_rules: "One match per fixture. Record the actual match winner.",
    third_place: true, elo_eligible: true, reason
  });
  const cup = post("admin_state", { session }).events.find(item => item.name === "ISF Review Cup");
  const schedule = seed.get("competition", { id: cup.id });
  for (const game of schedule.fixtures.filter(item => item.phase === "group").slice(0, -1)) {
    post("submit_match", {
      submission_id: "preview-cup-" + game.id, event_id: cup.id, fixture_id: game.id, date: localDay(),
      player1_id: game.player1_id, player2_id: game.player2_id, winner_side: 1, match_type: "tournament",
      player1_games: 3, player2_games: 1, player1_slaps: 4, player2_slaps: 2, referee: "Review referee"
    });
  }
  post("admin_logout", { session });
  state.audit = [];
}
seedPreview();

const types = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webp": "image/webp"
};
const publicFile = /^(?:[a-z0-9-]+\.html|(?:styles|forms|profile|competition)\.css|js\/[a-z0-9-]+\.js|[a-z0-9_-]+\.(?:svg|png)|assets\/flags\/[a-z]{2}\.webp)$/i;

async function bodyParams(request) {
  const chunks = [];
  let length = 0;
  for await (const chunk of request) {
    length += chunk.length;
    if (length > 32768) throw new Error("The preview request is too large.");
    chunks.push(chunk);
  }
  return new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
}

function route(pathname) {
  const pieces = pathname.split("/").filter(Boolean);
  const prefix = [];
  if (pieces[0] === "Slaps-Online") prefix.push(pieces.shift());
  const slowed = pieces[0] === "slow";
  if (slowed) prefix.push(pieces.shift());
  const original = pieces[0] === "baseline";
  if (original) prefix.push(pieces.shift());
  return { slowed, original, prefix: prefix.length ? "/" + prefix.join("/") : "", file: pieces.join("/") || "index.html" };
}

async function send(response, status, type, body, slowed, extra = {}) {
  const bytes = Buffer.isBuffer(body) ? body : Buffer.from(body);
  response.writeHead(status, {
    "Cache-Control": "no-store",
    "Content-Type": type,
    "Content-Length": bytes.length,
    "X-Content-Type-Options": "nosniff",
    ...extra
  });
  if (!slowed) return response.end(bytes);
  // Fixed 150 ms latency and roughly 1.6 Mbit/s per response to model a slower link.
  await delay(150);
  for (let offset = 0; offset < bytes.length && !response.destroyed; offset += 4000) {
    response.write(bytes.subarray(offset, offset + 4000));
    if (offset + 4000 < bytes.length) await delay(20);
  }
  response.end();
}

const json = (response, data, slow) =>
  send(response, 200, "application/json; charset=utf-8", JSON.stringify(data), slow);

createServer(async (request, response) => {
  try {
    const origin = "http://" + request.headers.host;
    const url = new URL(request.url, origin);
    const target = route(url.pathname);
    const get = request.method === "GET";
    const write = request.method === "POST" && target.file === "api" && !target.original;
    if (!["127.0.0.1", "localhost"].includes(url.hostname) || (!get && !write) ||
        (write && request.headers.origin && request.headers.origin !== origin)) {
      return send(response, 403, "text/plain", "Request is outside the local preview.", target.slowed);
    }
    if (target.file === "api") {
      if (write) {
        const params = await bodyParams(request);
        return json(response, service.post(params.get("action"), JSON.parse(params.get("payload") || "{}")), target.slowed);
      }
      const action = url.searchParams.get("action");
      const params = Object.fromEntries(url.searchParams);
      const data = service.get(action, params);
      if (data?.csv && action?.startsWith("download_")) {
        return send(response, 200, "text/csv; charset=utf-8", data.csv, target.slowed, {
          "Content-Disposition": "attachment; filename=" + data.filename
        });
      }
      return json(response, data, target.slowed);
    }
    if (target.file === "js/config.js") {
      const code = "window.API = { BASE: new URL(" + JSON.stringify(target.prefix + "/api") + ", location.origin).href };";
      return send(response, 200, types[".js"], code, target.slowed);
    }
    const directory = target.original ? baseline : root;
    if (directory && publicFile.test(target.file)) {
      const path = resolve(directory, target.file);
      if (existsSync(path)) {
        return send(response, 200, types[extname(path)] || "application/octet-stream", readFileSync(path), target.slowed);
      }
    }
    return send(response, 404, "text/plain", "Preview page not found.", target.slowed);
  } catch {
    if (!response.headersSent) await send(response, 400, "application/json", '{"success":false,"error":"The preview could not process that request."}', false);
    else response.end();
  }
}).listen(port, "127.0.0.1", () => {
  console.log("Slaps-Online preview: http://127.0.0.1:" + port + "/");
  console.log("Preview changes are held in memory. Restart to reset the sample data.");
  if (!previewPassword) console.log("Set SLAPS_PREVIEW_ADMIN before starting to enable demo admin sign-in.");
});
