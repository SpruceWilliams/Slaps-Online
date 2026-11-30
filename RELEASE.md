# Release the shared Slaps Online backend

The public site is served by GitHub Pages. The new Apps Script web app stores matches, calculates Elo and verifies admin sign-in. Agree who will own the new Google deployment before proceeding. Both maintainers can have editor access to the project and its private Sheets. If the deploying account changes, the new maintainer creates a versioned deployment under their account and updates the public `/exec` URL. [Apps Script deployment guide](https://developers.google.com/apps-script/concepts/deployments)

The commands use PowerShell 7.2+, Node.js 20+ and Git. Run them from the folder containing `Slaps-Online-shared-release.bundle`.

```powershell
git clone -b release/slaps-shared Slaps-Online-shared-release.bundle Slaps-Online
cd Slaps-Online
git remote set-url origin https://github.com/SpruceWilliams/Slaps-Online.git
```

## Prepare and rehearse on private copies

1. Record the current Pages deployment commit and the original Apps Script deployment's public URL, deployed version and owner. The original ISF `slaps` deployment was verified at version 27 during release preparation. Export a private backup of the original spreadsheet, including its formulas and unpublished records, and retain a copy of its deployed Apps Script source.
2. Import `Slaps Online match data.xlsx` as a private Google Sheet. Use the revised match data through match 502 in `matches` and the revised CSV-backed name and nationality directory in `players`. Keep the agreed corrections in this source workbook and use the first row for headers. Keep the workbook and CSV with the maintainers.
3. Rehearse in a separate Apps Script project with a separate, empty destination spreadsheet. Use the setup below with disposable copies. Record a test result against the rehearsal ledger and check the receipt, the match history and the resulting Elo.

| Source tab | Required columns |
| --- | --- |
| `matches` | `match_id`, `date`, `player1`, `player2`, `winner`, `match_type`, `elo_applied` |
| `players` | `player_name`, `nationality` in the revised CSV, with optional `aliases` in the prepared workbook |

Keep original match IDs, including their order when matches share a date. Preserve explicit rated flags and include scores, referee, competition and stage where available. Match the player names in the CSV to the recorded names, retain aliases for older links, and use two-letter country codes for nationalities. An optional `events` tab can supply event `name`, `date` and `location`. Review pending entries, unpublished applications and managed tournament settings with the original maintainer so they can arrange any separate transfer.

Replay rebuilds Elo from the validated matches using the existing formula. Compare each player's rebuilt Elo with the published standings during rehearsal and agree on any differences before cutover. Corrected history can change Elo even when the number of imported rows agrees.

## Set up the Apps Script project

1. Create a new [Apps Script project](https://script.google.com/). Copy in `Code.gs`, `Core.gs`, `Competition.gs`, `History.gs` and `Import.gs` from [backend](backend/). Enable showing `appsscript.json` in Project Settings and replace it with the manifest from that folder. The manifest enables the Advanced Sheets service.
2. Generate the private verifier from the checkout. Enter your chosen Slaps admin password at the masked prompt and copy the output line to the `SLAPS_ADMIN_VERIFIER` Script Property.

   ```powershell
   $SlapsAdminInput = Read-Host "Slaps admin password" -MaskInput
   try { $SlapsAdminInput | node tools/release.mjs verifier }
   finally { Remove-Variable SlapsAdminInput }
   ```

3. Add the Script Properties under **Project Settings → Script Properties**.

   | Property | Value |
   | --- | --- |
   | `SLAPS_ENV` | `production` to run the production import, including in a disposable rehearsal project |
   | `SLAPS_LEGACY_SPREADSHEET_ID` | The private prepared source spreadsheet ID between `/d/` and the next slash in its URL |
   | `SLAPS_PRODUCTION_SPREADSHEET_ID` | The separate empty destination spreadsheet ID |
   | `SLAPS_IMPORT_ELO_MODE` | `replay` |
   | `SLAPS_LEGACY_PLAYERS_TAB` | `players` |
   | `SLAPS_ADMIN_VERIFIER` | The private output of the verifier command |
   | `SLAPS_TIMEZONE` | The tournament calendar timezone if it differs from the manifest |

   `SLAPS_LEGACY_MATCHES_TAB` defaults to `matches`. Set `SLAPS_LEGACY_EVENTS_TAB` if you included the optional events tab. `SLAPS_LEGACY_MATCHES_HEADER_ROW`, `SLAPS_LEGACY_PLAYERS_HEADER_ROW` and `SLAPS_LEGACY_EVENTS_HEADER_ROW` default to 1.

4. Run **previewSlapsProductionImport** and inspect the execution log. Confirm the import mode, match and player counts, latest date and any warnings against the source. Copy that preview's confirmation to `SLAPS_IMPORT_CONFIRMATION` and run **importSlapsProduction**. The confirmation binds the import to the reviewed data. For the live import, complete the legacy-write cutoff and reconciliation below before running these functions.
5. Deploy a **versioned web app** that executes as the deployer and allows **Anyone** access. Use the deployed URL ending in `/exec`. The app handles admin sign-in and reads or writes the private ledger through its deploying account. Keep spreadsheet IDs, verifier, import confirmation and source data private. The public repository needs only the `/exec` URL.

### Use the existing ISF workbook

If the owners choose to keep the shared ledger in the existing ISF workbook, rehearse on a copy first and use a separate Apps Script project for the shared deployment. Keep the workbook private because it will contain the new ledger, its audit and admin state. This option requires the workbook's original `matches` tab and a workbook separate from staging.

After the legacy-write cutoff, copy the final reconciled match and player data into new tabs in the ISF workbook, for example `shared_import_matches` and `shared_import_players`. Set `SLAPS_LEGACY_MATCHES_TAB` and `SLAPS_LEGACY_PLAYERS_TAB` to those names. Set `SLAPS_PRODUCTION_IN_LEGACY_BOOK=true` and give `SLAPS_LEGACY_SPREADSHEET_ID` and `SLAPS_PRODUCTION_SPREADSHEET_ID` the same ISF workbook ID. The import creates `Slaps production state` as a separate tab, and the new deployment writes the shared ledger to that tab. Preserve the original match and ratings tabs for rollback.

## Cut over after the final rehearsal

1. Confirm the live Pages commit immediately before switching. `slaps-public-before-shared` points to `5d8b200`, the current public design before the shared backend. Keep that tag in the release bundle. `slaps-live-before-release` is the archive from before the public design update. Review the rollback target again if the deployed commit has moved.
2. Have the original deployment owner pause submissions to the old endpoint before collecting the final source data. Retain its exact previous version and URL. If needed, the owner can temporarily point the old deployment to a read-only version that keeps public reads available. Confirm the old endpoint has stopped accepting writes before taking the final backup.
3. Compare the final legacy backup with the prepared `matches` and `players` data. Reconcile every old-ledger submission or correction after the preparation date, and agree how to carry over any pending work. Preview and import the final source into the agreed shared ledger using the production setup above.
4. Run the release tool against the final live `/exec` deployment. It checks that the shared ledger and admin sign-in are ready before updating [js/config.js](js/config.js).

   ```powershell
   node tools/release.mjs configure 'https://script.google.com/macros/s/YOUR_DEPLOYMENT_ID/exec'
   ```

5. Commit the public URL and open a pull request for `SpruceWilliams/Slaps-Online` using an account with repository write access. The maintainer merges to `main` when ready. Verify the GitHub Pages run deploys the intended commit, then check live rankings, match history, admin sign-in and the receipt for the first real result. [GitHub Pages publishing setup](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site)

Keep periodic private copies of the shared ledger. In **Admin → Results → Edit → Delete result**, confirm the reason and the preview before deleting. Deleted records remain in the audit. The preview also shows affected ratings and played knockout results.

## Restore the pre-shared public release

1. Set `SLAPS_PAUSE_WRITES=true` on the shared backend and confirm `writes_paused: true` from `/exec?action=release_status`. Keep the original endpoint paused as well. Make a private copy of the shared ledger and audit.
2. Reconcile all accepted results, edits and deletions since the switch, or agree to archive those changes separately. The stores may allocate the same match IDs after cutover, so reconcile before reopening either set of writes.
3. Fetch `origin` and pass the exact full SHA deployed by the shared release to the rollback tool. The tool creates a regular commit containing the exact `slaps-public-before-shared` tree, including its original API configuration. Git uses your configured author name and email.

   ```powershell
   git fetch origin
   node tools/release.mjs rollback FULL_SHARED_RELEASE_COMMIT_SHA
   ```

4. Publish the prepared rollback branch to `main` and verify GitHub Pages serves that commit. Reconnect the original Apps Script deployment to the version recorded before cutover and its preserved ledger. Check the restored public reads, then reopen writes on the original deployment.
