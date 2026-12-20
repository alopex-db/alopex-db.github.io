# Development flow data lifecycle

The page is deployed when site source changes or through a manual Pages deployment.
A local collector can publish the same stream envelopes on its own schedule.
The Linux systemd installer and the Windows WSL option are documented in
flow-local-runner.md. Install only one local collector for this data branch.
The browser fetches public JSON from the development-flow-data branch independently
of the Pages deployment. It fetches on entry, on return to the tab, on request,
and at the stream's polling interval. A failed fetch keeps the last in-memory
observation. The published page remains available as a fallback.

## Collection

The collector publishes one file per stream and definition under live/v2/. The local timer selects
due streams independently. Scheduled Actions runs provide a fallback and can be delayed.

The filename contains the stream's definition revision. Routing also includes a
SHA-256 of the canonical routing contract. Older collectors write to their own
namespace, so they cannot overwrite the current data. Increment the revision in
flow_stream_contracts.py and the browser definitions when a stream's public
meaning changes. Tests check that both definitions match. On first collection,
the v1 snapshot is used as history where possible. A failed migration never
publishes legacy evidence as verified v2 data.

Local publishing checks the source blob SHA captured before collection. A
concurrent update supersedes the result and is retried on the next cycle. An
incomplete inventory retains a compatible complete snapshot with a retained flag
and its original observation time. Actions does not skip a retained snapshot.
The browser withholds improvement comparisons for retained or failed streams.

| Stream | Collection and browser interval | Source |
| --- | --- | --- |
| ci | 15 min | CI runs, attempts, job durations and estimated Build start delays |
| prs | 30 min | PRs, issues, explicit links and release gates |
| reviews | 30 min | Active review requests and submitted human reviews |
| routing | 1 hour | Main pushes, workflow contract, validated domains and jobs |
| interventions | 1 hour | Merged process changes and related issue context |
| dependencies | 3 hours | Cargo.lock and deny.toml at the same SHA |
| lifecycle | 3 hours | PR and issue timeline events |
| owners | 2 hours | Source-bound build owner artifacts for recent product PRs |
| resources | 6 hours | Repository cache inventory and retained artifacts for the latest 20 product PR runs |
| local | 6 hours | Opt-in, source-bound public local measurement receipts |

Each file has a schema, stream name, status, attempt time, last complete success
time, and data. Partial collections retain source coverage information. Failed
collections retain the preceding data. Unknown values remain unknown. The page
uses complete UTC days, with a daily or seven-day view. Difference and acceleration
are computed only for consecutive complete windows. Partial plotted values are
dotted and do not produce an improvement comparison.

The 7-day comparison uses adjacent, non-overlapping windows. The CI effort measure
sums elapsed job time, including observed retries, per run. It is not billed
runner time. Missing job timestamps leave effort unknown. Build start delay is an
estimate from job eligibility to first step start.
Cancelled and unknown waits are retained separately. CI failure rates exclude
cancellations from the denominator and show the outcome distribution alongside it.

PR merge time includes draft time. Version and issue-label views use current
attribution and preserve explicit tracker and closing relationships. Timeline
events are collected separately for historical inspection. Ready-to-review and
ready-to-merge intervals require explicit ready events. Release gates and review
requests are independent of process outcomes.

The product PR CI target uses the latest 20 classified product runs. Unknown scope,
incomplete inventory, retries or missing successful durations prevent verification.
Retained artifacts use the same scope: the collector reads artifacts per run for
those 20 runs only, and completeness means that window was fully read. The
artifact total in the resources history is that window's sum, not a
repository-wide total, which no fixed page cap could ever finish reading.
The paired configuration target requires the same source SHA, workflow set and
matching validation scope. Each comparison links to its source runs.

### Main push routing

For each required job name, use the highest attempt containing that job.
A partial retry preserves earlier results for jobs it did not rerun. All
records at that attempt must agree on success. Evaluate them before deduplicating
copies for the started-job count. Change scope also requires consistent push
inputs across every attempt. A conflicting base leaves the entire route unverified.

#### Before Verification-Domains

The historical contract pins the workflow and shell blobs together. It pins
the Python classifier, intent check and final gate wherever the workflow calls
them. Read the base from the successful Change scope job's push log, verify
the run ID and head, and check the full comparison as below. Historical runs
have no domain declaration or release reuse step.

| Reviewed heads | Process route and required jobs |
| --- | --- |
| 4f839838, 2b03adc9 | Basic shell paths. Only Change scope and CI Success are required. Ambiguous rename handling leaves the run unverified. |
| 0adfd2f1, 82ae2bab | Scoped shell paths include the HNSW harness. Require Security Audit for workflow changes and HNSW public harness contract for matching changes. |
| 0011a316, 609f5126, 2659e812 | Python exact path list plus parity runner and HNSW paths. The second revision adds the advisory workflow and the third adds the intent script. Require Process contract, conditional Security Audit and the HNSW contract when selected. |

Every process route includes Change scope and CI Success. Historical production
routing also covers files outside narrow allowlists, including documentation.
Keep it separate from product changes and exclude it from both process rates.
Only process routes are scored for missing required successes.

#### Verification-Domains workflows

Match the exact workflow, selector and final verification script blobs at the run head.
Review all three before editing flow-routing-contract.json. The two selector families
agree on a restricted set of process paths, not on product ownership.

| Reviewed main head | Selector and gate behavior |
| --- | --- |
| [9cda24e4](https://github.com/alopex-db/alopex/tree/9cda24e4c9cc84e3677adb02ba5ed0d30846d3d0) | Production follows crates or build. Non-production main pushes require Process contract. CI and release tests inherit their parent domain. Only verified process paths qualify. |
| [859658f7](https://github.com/alopex-db/alopex/tree/859658f79e1e6d16e79fca3fb6abb43a09e9fdb0) | Rust production, component owner and process are separate. CI and release tests also declare test:ci or test:release. These roles do not trigger component ownership. |
| [f172b390](https://github.com/alopex-db/alopex/tree/f172b390912e8cbd91ea224da5eb1bbddbf0c51a) | Same component selector and gate. Extra unit checks and Linux build evidence leave process routing unchanged. |

Both selectors check ancestry, both sides of renames and exact equality with the
tip declaration (second parent for a merge). The collector requires a successful
run-bound Change scope job and its push environment with release reuse disabled.
The public stream retains the push endpoints and reason codes, never the log.
Main PushEvents are retained for 41 days even when the run is not yet visible.
A newly captured base bypasses the six-hour retry delay. Never infer a base
from the previous run or the first parent.

Check the comparison base, merge base, final commit and file list. Reject a
possibly truncated list at 300 files. For process runs, independently recompute
domains for supported paths. Other paths and ambiguous evidence stay unknown.
Require release-reuse verification, Change scope, Process contract, CI Success
and Security Audit for security changes. Report missing successes separately.
For component product runs, rely on the reviewed selector's full path validation.
Read scope_reasons together since a run can lack multiple pieces of evidence.

Intervention targets are maintained in flow-intervention-targets.json or declared
with a Flow-Metrics trailer. Path-based suggestions remain candidates until the
intended metric is confirmed. Changes tied to the same issue within three days
share a marker. Markers open issue context and a comparison when sufficient
observations exist. Comparisons do not establish causality. Product release work
and process interventions remain separate.

## Issue chart history

The live collectors observe recent runs independently. To reconstruct older
issue-chart observations from GitHub Actions, run the backfill from the site
repository with an authenticated `gh` or `GITHUB_TOKEN` with repository read
access.

```sh
python scripts/flow_issue_backfill.py --since 2026-06-01 --until 2026-12-20 --state /tmp/alopex-issue-state.json
```

Repeat with the same state file to continue after the request or run budget is
reached. Use `--budget` and `--max-runs` to adjust each invocation. Use
`--kind` to select PR, push, release push or release-dispatch inventory.
Use `--performance-only` with a new checkpoint to refresh public performance
records. Add `--include-issues` to refresh labeled issues and their merge flags.
The state
file is local and may contain branch and PR metadata. Never commit it. The
public JSON at `docs/assets/data/flow-issue-history.json` contains only
allowlisted run identifiers, source SHAs, timestamps and verified measurements.
Commit that file with the site changes to publish it. The chart merges archived
and live observations by run ID. Missing or expired evidence remains absent.
The performance charts use the independent advisory-public-records archive.

The backfill is a snapshot. Start a new checkpoint to discover a newer date
range or retry previously unavailable evidence. Existing public records are
retained when extending the archive. Review the printed coverage counts and
inventory limits before interpreting the result.

## Operations

Run "Collect development dashboard data" with a stream name to refresh it.
An authorized integration can send a repository_dispatch event of type
flow-source-updated with client_payload.stream set to a supported stream.
The site repository's Actions token needs contents:write for the data branch.
FLOW_READ_TOKEN is optional and can provide read access to the product repository.
Keep credentials in Actions secrets. Public JSON contains projected fields only,
never raw logs, actor identities, local paths or credentials.

Collection jobs serialize within each stream and rebase their separate file
commits before pushing. They do not deploy Pages. Failed jobs publish their error
state where possible and then fail. The manual historical backfill workflow
maintains the older archived snapshot independently.

Run the Python unit tests, the Node core tests and the Playwright browser checks
through the check-development-flow workflow. The browser checks include the
static fallback, responsive layouts, language switching, marker dialogs, keyboard
inspection, data refresh and failed fetch recovery.
