import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const repo = fileURLToPath(new URL("../", import.meta.url));
const config = new URL("../js/config.js", import.meta.url);
const [action, ...args] = process.argv.slice(2);

function verifier() {
  const password = readFileSync(0, "utf8").replace(/\r?\n$/, "");
  if (!password || password !== password.trim() || password.length > 200 || /[\x00-\x1f\x7f]/.test(password)) {
    throw new Error("Enter one non-empty password on stdin without surrounding whitespace.");
  }
  const salt = randomBytes(16).toString("hex");
  const hash = createHash("sha256").update(salt + ":" + password).digest("hex");
  process.stdout.write(salt + ":" + hash + "\n");
}

async function configure(value) {
  if (typeof value !== "string" || !/^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec$/.test(value)) {
    throw new Error("Pass the public, versioned Google Apps Script web app URL ending in /exec.");
  }
  const lookup = new URL(value);
  lookup.searchParams.set("action", "release_status");
  const response = await fetch(lookup, { signal: AbortSignal.timeout(20000) });
  if (!response.ok) throw new Error("The new backend returned HTTP " + response.status + ".");
  const state = await response.json();
  const validOrigin = state?.elo_mode === "replay" ? state.checkpoint === null :
    state?.elo_mode === "checkpoint" && state.checkpoint === state.through;
  if (state?.environment !== "production" || state.state_ready !== true || state.admin_configured !== true ||
      !validOrigin || !/^\d{4}-\d{2}-\d{2}$/.test(state.through || "") ||
      !Number.isSafeInteger(state.match_count) || state.match_count < 1 ||
      !Number.isSafeInteger(state.rating_count) || state.rating_count < 1) {
    throw new Error("The production import and admin password must be ready before setting the live API URL.");
  }
  if (state.writes_paused === true) throw new Error("Resume writes on the new backend before setting the live API URL.");
  const source = readFileSync(config, "utf8");
  const line = /^  const productionApi = ".*";\r?$/m;
  if (!line.test(source)) throw new Error("Could not locate the production API setting.");
  writeFileSync(config, source.replace(line, current =>
    '  const productionApi = "' + value + '";' + (current.endsWith("\r") ? "\r" : "")));
  const ratingSource = state.elo_mode === "replay" ? "Elo rebuilt from match history" : "Elo checkpoint";
  console.log("Configured the shared backend with " + state.match_count + " matches and " +
    state.rating_count + " ratings. " + ratingSource + " through " + state.through + ".");
}

function git(...args) {
  return execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim();
}

function rollback(knownRelease) {
  if (typeof knownRelease !== "string" || !/^[a-f0-9]{40,64}$/i.test(knownRelease)) {
    throw new Error("Pass the full SHA of the release deployed to main.");
  }
  const release = git("rev-parse", knownRelease + "^{commit}");
  if (release !== git("rev-parse", "refs/remotes/origin/main")) {
    throw new Error("Fetch origin/main first. It must still be at the released commit.");
  }
  const prior = git("rev-parse", "--verify", "refs/tags/slaps-public-before-shared^{commit}");
  if (release === prior) throw new Error("Main is already at the public rollback target.");
  git("merge-base", "--is-ancestor", prior, release);
  const tree = git("rev-parse", prior + "^{tree}");
  const restored = git("commit-tree", tree, "-p", release, "-m", "Restore public Slaps Online before the shared release");
  const name = "rollback/slaps-" + release.slice(0, 10);
  git("branch", name, restored);
  console.log("Prepared " + name + " with the exact public site files from " + prior + ".");
  console.log("After pausing writes and reconciling the ledger changes, publish with: git push origin " + name + ":main");
}

try {
  if (action === "verifier" && !args.length) verifier();
  else if (action === "configure" && args.length === 1) await configure(args[0]);
  else if (action === "rollback" && args.length === 1) rollback(args[0]);
  else throw new Error("Use release.mjs verifier, configure <public /exec URL>, or rollback <full release SHA>.");
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
