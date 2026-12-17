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

The collector publishes one file per stream under live/v1/. The local timer selects
due streams independently. Scheduled Actions runs provide a fallback and can be delayed.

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
| resources | 6 hours | Repository cache and retained artifact inventories |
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
The paired configuration target requires the same source SHA, workflow set and
matching validation scope. Each comparison links to its source runs. The routing contract binds
expected process jobs to a specific workflow blob and validated domain declaration.
The scope job validates the source commit's Verification-Domains trailer against
the actual changed paths. The collector checks the successful scope job and pins
both the workflow and selector blobs before using that declaration. A missing
public push event leaves the before SHA unknown, while the validated domain can
still be observed. Unknown workflow or selector versions remain unclassified.
Update flow-routing-contract.json only after reviewing both source files.

Intervention targets are maintained in flow-intervention-targets.json or declared
with a Flow-Metrics trailer. Path-based suggestions remain candidates until the
intended metric is confirmed. Changes tied to the same issue within three days
share a marker. Markers open issue context and a comparison when sufficient
observations exist. Comparisons do not establish causality. Product release work
and process interventions remain separate.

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
