# Slaps-Online review

## Run the isolated preview

From this directory, run **node tools/preview.mjs** with Node.js 20 or newer, then open [the local preview](http://127.0.0.1:4180/). To enable the password-only demo admin on Windows, start the preview from PowerShell as follows.

    $env:SLAPS_PREVIEW_ADMIN = Read-Host "Choose a password for this demo" -MaskInput
    node tools/preview.mjs

Open **Admin Login** and enter the password you just chose. A preview started without **SLAPS_PREVIEW_ADMIN** still lets visitors record results and view public pages. The listener is local, uses fictional fixtures and resets when stopped. No preview writes reach Google or the live site. If the default port is in use, set **SLAPS_PREVIEW_PORT** before starting.

Open **ISF Review Cup** under **In progress** to try recording the last league fixture and see the semifinals fill in. Anyone can record a result on the league scorecard or knockout bracket. Enter the referee's name for an official rated fixture. Saving it updates Elo, match history, standings and the bracket together.

In Admin under **Tournaments**, choose a start date, set one to three league meetings per pair, and choose the number advancing. Selected players and approved entrants are included when the scorecard opens. The first saved result locks the roster and schedule. New four-player playoffs use 1 v 3 and 2 v 4. New eight-player playoffs use 1 v 8, 2 v 7, 3 v 6 and 4 v 5. You can enter custom opening seed pairs. Existing brackets keep their saved formats.

The test suite is run with **node --test tools/review.test.mjs**.

## Optional hosted staging

Use a fresh Apps Script project and a separate blank spreadsheet. Copy all .gs files and the manifest from **backend/** and enable the advanced Sheets service. Set Script Properties **SLAPS_ENV** to **staging** and **SLAPS_STAGING_SPREADSHEET_ID** to the test spreadsheet. Set **SLAPS_ADMIN_VERIFIER** to the hexadecimal salt and SHA-256 digest of **salt:password**, separated by a colon. Use a fresh high-entropy password and generate the verifier outside the repository. **SLAPS_TIMEZONE** overrides the staging calendar timezone. In the staging site's **js/config.js**, set **window.API.BASE** to that approved deployment's **/exec** URL. Serve the development site through HTTP or HTTPS.

Run **initialiseSlapsStaging** from the editor to create the staging store. The adapter refuses spreadsheets with legacy production tabs. A hosted staging deployment and its browser connection still need verification with the project owner. The test store is a compact one-commit snapshot for review and should be capacity-tested before any production migration.

## First review measurements

With 498 fictional matches, the median of three browser runs to the first visible ranking row was 202 ms on the original desktop and 185 ms in the review. The 390 px comparison was 1,028 ms on the original and 873 ms in the review when the local server applied 150 ms response latency and roughly 1.6 Mbit/s per response. Both versions used the same local fixture. These are preview measurements rather than deployed Google Sheets timings.

## Competition rules verified against the workbook

The workbook's league rows 3–23 record 21 results for seven players. Each recorded win is one point. The league sorts by points, then net rounds plus net slaps. The knockout sheet seeds 1 against 4 and 2 against 3. Semifinal winners advance to the final and the other two play for third. The regression test replays the score rows with anonymised player IDs and checks all seven league and final positions.

The workbook does not settle exact ties beyond the listed tiebreaker or provide authoritative match dates or Elo eligibility. Qualification stays unresolved if a tie prevents seeding. In a multi-group knockout, seeds are ordered by their position within each group, then by group number. Each supplied participant is assigned to a group in the order selected. Administrators can configure match points, the tiebreak sequence, group and qualifier counts, third-place play and Elo eligibility.

Corrections that change a played bracket pairing require a second, explicit admin preview. If confirmed, the affected records are retained as void in the audit and the newly paired fixtures can receive their own results. For legacy data, the Elo chart shows historical positions only where the saved snapshots and eligibility reconcile with a verified baseline.

The 250 local flag images under **assets/flags** use the WebP versions from the supplied flag repository. [Flag source](https://github.com/george31GA31/where-ive-been/tree/e484477f/assets/flags-display)

## Production baseline

- GitHub Pages was deployed from **main** at **27d46f3f86267764a3b9586e60349e1f37d36024**. [Successful Pages build](https://github.com/SpruceWilliams/Slaps-Online/actions/runs/22360172639)
- The repository contains an older Apps Script backup. The active project, deployed revision, execution identity, Sheet schema, formulas, timezone, permissions and restorable data copy require maintainer access. This preview uses the backup rule as a staging fixture.
- Before a production change, record the exact Pages source and deployed revision, export the active Apps Script project, create a restorable Sheet copy with formulas and permissions documented, and confirm that a separate staging deployment works from the preview origin.

## Approval and rollback

Keep **main**, the live Apps Script deployment and the live Sheet read-only through review. Test a staging copy of the actual handler and data before authorising a release. Reconcile approved legacy baselines and rating rules against the reference implementation, and review the rating preview before any historical correction. Public results on official scorecards apply Elo with a named referee. Other public rated submissions retain the verification queue. An endpoint approved for a release must be configured explicitly.

To roll back an approved release, first capture its accepted match journal and take a fresh backup. Redeploy the recorded frontend revision and exact prior Apps Script revision and configuration. Reconcile and import any accepted post-release matches into a restored staging copy by their stable IDs before switching stores. Compare public match counts, results and ratings and verify the rollback there. Keep both copies until the maintainer accepts the reconciliation.

The fastest rollback during review is to stop the local preview or switch branches. The live site continues to serve its recorded production revision.
