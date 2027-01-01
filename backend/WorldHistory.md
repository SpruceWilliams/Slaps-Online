# World ranking history

The original workbook remains the authority for ratings and results. The history service writes a derived table and an event input sheet. The former `rankProgression` in the browser rejected the complete history for every player if it encountered a linked alias, a count mismatch or a break in the Elo chain. It also grouped play by day and skipped ties. A single alias was enough to hide all career records.

## Deployment

Keep the existing web app URL, the original Code.gs, the Sheets advanced service and the existing script lock. Add `WorldHistory.gs` and `RankStorage.gs` to the project that provides `openWorkbook`, `slapsLegacyAdminDigest` and `slapsLegacyEloV27`. In `doGet`, immediately after opening the workbook, include this route.

```js
if (action === "world_history") return slapsWorldHistoryResponse_(ss);
```

Run `refreshWorldRankings` in the editor. The two new tabs are created hidden, in a single Sheets batch. Existing tabs with unexpected headers stop the update. On a new workbook, use the event sheet to import any documented dated removals that predate the admin log, then refresh again. The old `removed` sheet gives terminal Elo and counts but has no date column. Use the recorded edit date of each move or an official decision, never infer removal from the last appearance.

Set up a time-driven trigger for `refreshWorldRankings` to process changes even without visitors. Publish a new version of the existing web app and check `?action=world_history` before releasing the Pages changes. The read action also checks for changes immediately. The trigger and reads share a lock with submissions and admin changes. No write hook is required on any scoring path.

For rollback, restore the preceding web app version and Pages commit and disable the ranking trigger. Keep the two new tabs, including the player ID registry and event evidence. They have no effect on the older code. A full rebuild with preserved IDs and observation history is available via `slapsRankRefresh_(openWorkbook(), true)` from a bound script function.

## Rules and evidence

* The retrospective series uses five rated matches throughout. Players with five to fifteen rated results become inactive on day 270 after their last recorded activity. This follows the public leaderboard's calendar convention. An unrated friendly can refresh the activity date. Its result, score and any predictor calculations never enter the Elo chain or count towards qualification.
* The server uses the original public day for legacy rows and the explicit played day where present. The old API's midnight serialization is a date, not an actual match timestamp. An optional `played_at` field must contain an ISO instant, and `sequence` is for verified order within a day.
* The official rating snapshots in the ledger are authoritative. For the 4 February 2026 deployment onward the validator checks both sides against the existing server routine, rolling official counts back from the standings. Earlier imports also contain older calculations. Applying the current routine to them would rewrite history. The predictor is never loaded. Diagnostics include mismatching deltas, breaks between matches, rule mismatches, and different terminal counts, ratings or positions.
* A date with multiple games is a graph of valid sets of completed games. Transitions must agree with both pre-match ratings, times, official sequences, and consistent competition stages. Contradictory stage labels are logged and the solver retries with the rating and timing constraints. Confirmed publication batches for new same-day results are retained. Match IDs label events and make a provisional path repeatable. They do not prove how an imported tournament was played.
* At every reachable step the engine ranks the entire eligible population by descending Elo. Ties use the observed physical order of the ratings rows, as in the live server. Before that order was observed, the solver includes both possible extremes. It combines the best and worst achievable career minima across feasible paths. A value is certified only when the bounds agree. The earliest certain date is labelled “First confirmed” if an earlier occurrence remains possible.
* Unresolvable dates and gaps are retained as provisional. A search cap of 5,000 distinct states per day falls back to conservative bounds. A confirmed end-of-day table can survive an uncertain order within the day. Historical ranks never come from comparing a peak Elo with the current list.

## Correcting evidence

`slaps_rank_events` has columns `type`, `date`, `player`, `match_id`, `sequence`, `elo`. Enter dates as ISO calendar dates. An `exclude` or `restore` row changes eligibility for the specified player from that date. An `adjust` row supplies a documented official Elo adjustment at the start of that day. A `match` row supplies a verified day and optional within-day sequence for a match ID. Automatic admin archive and restore events come from the audit trail. A spelling change reuses the registered ID. Linked accounts with separate standings retain separate rating chains.

Correct source results through the existing admin process. A changed input fingerprint refreshes the projection, reusing solved days only when their evidence and opening state still match. Uncertain days are solved anew. All changed rows and any obsolete suffix are replaced atomically. A repeat with identical inputs serves stored history. The refresh never changes an official count or rating.

## Reading the data

`slaps_rank_history` contains a revision, identity and evidence metadata, per-player summaries, update rows, and audit rows. A long JSON cell continues on the following `continued` rows. The public response contains only the as-of date, profiles, events and current standings. Use `Slaps.get('world_rankings_at', { date: 'YYYY-MM-DD' })` in the site's client or the date picker on the rankings page.

Each event includes the date, cause, ranked population, order certainty, end-of-day boundary and changes. Apply each change in order and carry all other players forward. Change columns are player ID, rank, prior rank, Elo, observed rated games, eligibility status and position certainty. A null rank means the player is outside the table. Movement equals prior rank minus rank when both exist. Use the last update on or before the chosen day and require its final flag plus the individual certainty flag. Durations and spells can be derived from the resulting intervals. For exact intraday comparisons require a certain event order as well. Provisional intervals must stay labelled.

Run `node --test tests/*.test.cjs` for the offline suite. Run `node tests/reconcile-live.cjs` against the deployed site to compare active and inactive lists, ratings and career summaries using both live read paths. It performs no result submissions.
