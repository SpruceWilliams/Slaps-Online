# Admin on the original Slaps ledger

The Admin page uses the same Apps Script URL and spreadsheet as the public site. It reads the original `matches` and `ratings` sheets without importing or replaying history. The new public save path keeps the version 27 Elo formula and updates those same sheets. Existing clients can continue using the original handler.

## Apps Script setup

Keep a versioned copy of the untouched original deployment (version 27). Add the `.gs` files here to the same Apps Script project and enable the Google Sheets advanced service, v4. For `Code.gs`, use the following hooks in the existing handlers.

- In `doGet`, after defining `action`, return `slapsLegacyAdminStatus()` for `admin_status`.
- In `doGet`, after opening the original workbook, return `slapsLegacyPublicPlayers(ss)` for `player_details` and `slapsLegacyPublicCompetitionAliases(ss)` for `competition_aliases`.
- In `doGet`, after opening the workbook, return `slapsLegacyMatchRecording(ss)` for `match_recording`. For `managed_events` and `managed_competition`, return `slapsManagedTournamentGet(action, ss, e.parameter)`.
- At the beginning of `doPost`, if the request contains `admin_payload`, return `slapsLegacyAdminPost(e, openWorkbook)`. Pass a function for `openWorkbook` that opens the same spreadsheet as the original handler.
- In the same place, before acquiring the original submission lock, return `slapsLegacySubmit(e, openWorkbook)` when `e.parameter.slaps_result_api === '1'`, and `slapsManagedTournamentPost(e, openWorkbook)` when `e.parameter.slaps_tournament_api === '1'`. Both functions acquire the same script lock themselves.
- Keep the original `LockService.getScriptLock()` around the entire original public save, including its request lookup, Elo updates and row append. After opening the workbook while holding this lock, call `slapsLegacyRecordedSubmission(ss, data.request_id)` and return its response when it finds a receipt. Then call `slapsLegacyResolveSubmissionAliases(ss, data)` before handling Elo or appending the row. The receipt check covers a browser retry that reaches the old handler after the new handler committed.
- In `getNextMatchId`, include `slapsLegacyLastAssignedMatchId()` when finding the highest ID, including when there are no matches. This keeps deleted result IDs reserved.

Set the `SLAPS_ADMIN_VERIFIER` Script Property to the existing verifier format, 16 random bytes as lowercase hex, followed by `:` and the lowercase hex SHA-256 of `salt:password`. Enter the password in the admin setup helper to generate this value. Keep both the password and verifier out of Git and the Sheet. Replacing the verifier invalidates existing admin sessions.

Update the existing web app deployment to a new version. Check `?action=admin_status` for `admin_configured: true` before signing in. The existing URL stays in `js/config.js`.

Rehearse on a separate restricted copy of the original workbook and project before updating the live deployment. Point the rehearsal site's `js/config.js` at that deployment and workbook. Set `MATCH_PLAYED_DATE: true` in its `API` settings. The new save path keeps the selected calendar date in the `played_date` column alongside the original Sheets date. Rows from the old handler retain their existing public dates.

Include `Competition.gs` and `ManagedTournaments.gs` if enabling managed tournaments. Set `SLAPS_MANAGED_TOURNAMENTS=true` and set `SLAPS_MANAGED_TOURNAMENT_BOOK` to that rehearsal workbook's ID. Set `MANAGED_TOURNAMENTS: true` in the rehearsal site's `API` settings. Keep those settings off on the live project until the owner has tested the schedule, applications and fixture writes against the copy.

The `slaps_tournaments` sheet stores the schedule, approved roster and fixture results. Pending and declined applications and their decision reasons use the private `SLAPS_MANAGED_APPLICATION:*` Script Properties. Keep those properties in a private owner backup when copying or replacing the Apps Script project.

For the tournament rollout, the previous live deployment was Apps Script version 32 and the Pages commit was `bad75fc`. To pause managed scheduling and scoring, set `SLAPS_MANAGED_TOURNAMENTS` to `false`. The updated endpoint can still recognize saved submission receipts while you check any pending drafts. Keep the worksheet and its match records when restoring an earlier site version.

## Rehearsal checks

1. Confirm `match_recording` advertises the capabilities supported by the rehearsal workbook. Verify the original public match count, IDs and ratings before writing a test result.
2. Submit a rated match using the new form. Compare both saved Elo changes with the version 27 formula and check the next match ID. Repeat the same request ID and payload. The receipt, match count and both players' Elo and rated counts must remain the same. Send the original request ID through the old handler and verify it returns the same receipt. Change the score with the same ID to verify rejection, then use a new ID to record a genuine rematch.
3. Check a friendly with blank competition and a new optional nationality, plus a rated tournament result with its stage. Verify the friendly leaves ratings unchanged, a named stage stays attached to its original match ID, and the chosen day agrees across the workbook, match history and player profile.
4. Check that a signed-out request cannot read Admin data, and that logout revokes the session. Preview a correction and confirm the before-and-after Elo, downstream snapshots and audit record on a provable example. Archive and restore a player without changing the ratings or result tabs. Verify their profile link still works and that they cannot be selected for a new result while archived.
5. When managed tournaments are enabled on the copy, confirm pending names remain private, approve a roster and record a ready fixture anonymously. Verify one receipt, one ledger row, the correct Elo policy and the resulting standings or knockout changes. Check that the ordinary match form cannot bypass a managed fixture.

The new submission path stores a hashed draft ID and its receipt in `slaps_submission_receipts`. The receipt, match, rating changes and fixture link are applied in one Sheets batch. Retrying the same draft returns the saved match ID. A new draft can record a rematch with the same score. The original ledger still has no new request IDs in its public match columns. Keep the receipt tab with the workbook so retries of deleted results stay reserved.

## Match logger release

The logger lives at `/Slaps-Online/log-match.html` in this Pages project. Links on the homepage and ready fixtures keep the existing entry form and scorecard available. The logger submits through `slapsLegacySubmit`, with the original match, ratings, directory, and tournament tabs updated in the same Sheets batch as the receipt. The deployed eligible-result rule applies Elo after a successful save. The receipt UI also supports a backend response of `pending` or `awaiting_referee_verification`.

### Rehearse the upgrade

1. From the original spreadsheet, make a restricted copy of the workbook with its existing tabs and spreadsheet time zone. Copy the active Apps Script project, point its workbook-opening function at the copy, and enable the Google Sheets v4 advanced service there. Use a rehearsal admin verifier. Set `SLAPS_MANAGED_TOURNAMENT_BOOK` to the copy ID and `SLAPS_MANAGED_TOURNAMENTS=true`. Keep the existing `Code.gs` hooks listed above and replace the repository's `.gs` modules together, including `LegacyIdentities.gs`.
2. Set the Script Property `SLAPS_MATCH_IDENTITIES_BOOK` to the copy ID. Run `slapsPreviewIdentityMigration` from the Apps Script editor and review its execution log. `review` identifies historical match IDs that need a decision about the players or winner. Run `slapsApplyIdentityMigration` after reviewing the report. The batch adds the headers, directory identities, and backfill without changing the existing name, date, score, or Elo cells. Run the preview again to confirm a repeat would write no additional identities. Resolve any flagged records through review of the original evidence and record the verified side IDs and winner ID before clearing `identity_review`.
3. Create a test **web app** deployment for the copy, using the access needed by the intended testers. Check `?action=match_recording` on its `/exec` endpoint for `atomic_results`, `player_identities`, `match_logger`, and `fixture_scoring`. Confirm `?action=matches` includes `player1_id`, `player2_id`, `winner_id`, and `duration_seconds`, and `?action=player_details` includes `player_id` and `player_code`. The `matches` response should continue emitting its named header fields. This supports browsers without access to the direct Sheets projection.
4. Use a preview location in this Pages project with the candidate files and a preview-only `js/config.js` pointing to the test `/exec` and copied sheet. Load that preview on a phone and use the steps below. Any shared preview must be able to reach the test deployment. The production config should retain the existing production endpoint and workbook ID.

### Ledger additions

| Location | Added data |
| --- | --- |
| `matches`, AA–AF | `player1_id`, `player2_id`, `winner_id`, `duration_seconds`, `competition_id`, `identity_review`. Duration is a whole number of seconds for live results and empty for past results. The existing player and winner columns remain the unique ledger names. |
| `ratings` | `player_id` appended after the existing fields. Elo snapshots and match counts use the existing calculation and minimum of five rated matches for leaderboard eligibility. |
| `slaps_directory` | The player metadata in `aliases` also stores `player_id`, `player_code`, `display_name`, optional `nickname`, and previous IDs after a merge. Existing aliases and archive metadata remain readable. Explicitly added profiles have a unique ledger name that includes the public code. The site displays the chosen spelling and labels identical names by code. |
| `slaps_tournaments` | Fixtures keep their existing schedule IDs and match links. The public fixture exposes the corresponding durable player profile IDs. Players approved before recording their first match can receive an ID as part of that save. |
| `slaps_submission_receipts` | The existing digest and receipt columns remain in use. Retain this tab with every backup and rollback. |

The legacy `/exec` handler for clients that omit `slaps_result_api` must keep its `slapsLegacyRecordedSubmission` lookup under the same script lock. New site versions, including `gameform.html`, use the atomic endpoint advertised by `match_recording`. Keep the atomic path enabled throughout rollout. Results appended by an older client during the release window can be picked up by running the migration again.

### Verify and publish

1. In the copy, save a live friendly and check that duration, the explicit winner, match activity, and the predictor update without official Elo. Save a backdated rated one-off result and compare the affected snapshots and ratings in played-date order. The verified-history planner reports an error if it cannot reconcile the existing rating chain.
2. Record a ready fixture using the logger link, verify the single main-ledger row, and check the applicable standings, progression, and Elo. Edit the score in Admin and check that the same fixture reflects the correction. Check that two matching display names resolve to separate profile links and appear separately in the predictor and head-to-head history.
3. Simulate a lost response after a write and retry the unchanged draft ID. Check that the same receipt returns and that the match, profiles, Elo, and fixture are written once. Then intentionally start another match and confirm a new ID. Submit from the original `gameform.html` as well. Check the logo, favicon, navigation and result links under `/Slaps-Online/` in both themes.
4. Record the production deployment version and Pages commit, and back up the full workbook. Install the updated Apps Script code and backfill production using the same editor steps. Verify the existing production `/exec` deployment and update that deployment to the approved version before merging or publishing the Pages change. Repeat the migration preview after the switch to catch any old-format rows written during cutover. Verify the permanent route with a phone and coordinate a clean real result or another owner-approved production write for the final check.
5. After production verification, generate a QR for `https://sprucewilliams.github.io/Slaps-Online/log-match.html`. Supply print-ready vector artwork with a four-module quiet zone. Scan an actual-size proof with a phone from the normal viewing distance and verify the full flow opens at that URL before approving mat production.

### Roll back after launch

1. Set `SLAPS_MATCH_LOGGER_PAUSED=true` in the current Apps Script project. The same backend still checks existing receipts before rejecting a new logger write. Save a fresh backup of the live workbook and record the Pages commit and deployment version at the time of the pause.
2. Reconcile any unconfirmed drafts against the live receipt tab and matches. Keep all newly accepted matches and their player IDs, profile rows, fixture links, scores, and ratings. Keep the identity-aware backend and public readers serving these rows. Restore the previous UI through a Pages change that keeps those readers and, if needed, hides only the logger entry links. Keep the endpoint and workbook IDs unchanged.
3. If a script change also needs reverting, release a compatibility version with the current directory reader, ID-aware writer, and receipt lookup retained. Test it on a fresh copy of the current workbook before switching deployment. If re-enabling the logger, verify the paused drafts and set `SLAPS_MATCH_LOGGER_PAUSED=false`.

### Automated rehearsal

Run `node --test tests/match-logger.test.cjs`. To also verify a public snapshot, set `SLAPS_REHEARSAL_SNAPSHOT` to a private folder containing `matches.json` from the public `/exec?action=matches` endpoint and `ratings.gviz` and `slaps_directory.gviz` from the public Sheets Visualization feed. The tests run the Apps Script modules against an in-memory Sheets adapter. They never submit to the live service. The separate Google Sheets deployment and phone proof are release checks.

## Corrections and recovery

An admin previews each edit or deletion before applying it. The preview lists the affected players' before-and-after Elo and any other match snapshots that will change. It expires if results or ratings change. Metadata edits preserve saved ratings. Elo changes use played date and match ID order when the affected sequence can be verified against the original saved counts and snapshots. A date move that cannot be verified leaves the saved result unchanged.

**Players** edits names and nationality, archives or restores players, and merges profiles. Archiving keeps the original ratings and matches and prevents new results for that player until restored. **Competitions** renames events or combines multiple events into one. Old names continue to work as aliases in the `slaps_directory` sheet. The player merge preview requires a choice for any duplicate or self-match and reports when the original history cannot verify the recalculated ratings. Tournament stages are editable from **Results**.

When replay cannot verify the original Elo and there are no unresolved conflicts, a merge can link the two profiles while preserving the kept player's saved Elo and rated match count. The public site groups results under that profile and keeps the original Elo chart separate. The sheet preserves the source match and rating rows. Future submissions use the kept name. The audit records the directory change as `player_link`.

In **Competitions**, choose an existing event to edit its format and assign stored results to rounds. Use the World Championship setting for events that award a world title. Placements and honours come from recorded playoff results. The directory stores competition settings alongside name aliases, and the match ledger keeps its original scores and Elo snapshots.

Sheets applies each approved correction as one batch. Previous match and rating values are saved in the hidden `slaps_admin_history` sheet alongside the affected IDs. It contains result data from the workbook and no login credentials. Keep the workbook backup and the archive when reviewing or reversing a correction.

For rollback, save the current deployment version, Pages commit and a private copy of the current workbook, including the receipt, directory and tournament tabs. Reconcile any unconfirmed drafts against the match IDs and receipts before reopening submissions. Restore the previously deployed site and Apps Script version using the same endpoint and live workbook. Keep successful results and their Elo in that workbook. If the older script lacks the receipt hook, pause submissions until unresolved retries have been checked, or retain the hook in a compatibility version. A version that rejects archived-player directory objects also needs the current directory reader, or a reviewed conversion of the affected catalogue cells back to their original alias arrays after archiving the metadata. To reverse an individual correction, review the archived values separately.
