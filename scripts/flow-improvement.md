# Development improvement measurements

The daily review asks whether feedback is faster, verification consumes less
work, and required coverage remains intact. It also tracks the local build,
storage and dependency goals in [#196](https://github.com/alopex-db/alopex/issues/196).
The page is refreshed by the existing daily Pages workflow. All times are UTC.

The page opens with four calendar-aligned cards for merge time, core CI effort,
estimated Build start delay and CI failures. The default compares the last
seven complete UTC days with the preceding seven. Daily mode compares the
last two complete days. A decrease has a positive improvement value. Failure
changes use percentage points. PR and CI windows use observed event times and field coverage.
Select a point to inspect the sample count, daily change and acceleration.
Missing inventories create gaps. The median and nearest-rank P90 share a
chart for merge time and runner wait.

### Dashboard and detail views

Keep the overview focused on charts. Use one shared legend for repeated
series and combine category counts with their color keys. Keep the full
selected-day breakdown available to assistive technology. Use the info
controls for sample sizes and definitions. Date controls support touch and
keyboard input.

Never separate two categories in a stacked bar by two similar grays. A gray
stripe on a gray base is still a second gray. Draft and unknown use a colored
pattern (stripes, dots), every other state uses its own hue, segments have a
gap, and solid fills stay at 3:1 against the page in both themes. The Chrome
test fails when a segment is gray, a pattern is missing, or adjacent solid
fills are close.

Follow the [detail-view decision](https://github.com/alopex-db/alopex-db.github.io/issues/23#issuecomment-7825208188).
A plotted value opens its filtered records. A heading arrow opens the broader
period. Lists, retry breakdowns, search and pagination belong in those views.
Keep the intervention dialog tied to its selected marker. The Chrome test
checks the rendered dashboard for tables, lists and inline disclosures.

### Preview acceptance record for [#23](https://github.com/alopex-db/alopex-db.github.io/issues/23)

Chrome on 2026-12-18 used the public v1 fallback. The final PR, CI and routing
snapshots covered through 09:02, 08:56 and 08:42 UTC respectively. The windows
below are December 4–10 and 11–17 UTC. The dashboard was checked in Japanese
and English, in light and dark themes, with keyboard and touch. The last pass
covered widths of 1280, 390 and 320 CSS pixels.

| Question | Observations and evidence path |
| --- | --- |
| How quickly did changes merge? | The merge card uses merged PRs (12 → 75). The later median was 10.5 h. The ready chart uses only explicit ready events. Follow PR details for individual records. |
| Did verification become more expensive? | Job hours per run increased from 3.4 to 6.3 across 53 → 299 runs. Cancellations changed from 10 to 86. Inspect the workload mix and PR/push selector before attributing a change. Build start delay had 618 samples and full observations for 286/299 runs. |
| Which work changed? | The version breakdown showed 115 PRs without a version or linked issue and 3 with unversioned linked issues out of 123. The intervention marker for #966 showed 55 product PR runs and 29 candidate integration runs before the change group. The follow-up window starts December 18 and had no complete day. |
| Were required checks maintained? | The live inventory matched [archived evidence](https://github.com/alopex-db/alopex-db.github.io/tree/84e4e4a9deaa6522c31851abf343043118f77305/live/v1) by run, attempt, creation time and push SHAs. Among 24 runs, 9 followed the process route and 14 the historical production route. Run 49018540976 has an unverified diff. No process run started product checks or lacked a required success. |
| Where should CI investigation start? | The two windows have 8/43 and 29/213 final failures. The latest 19/29 have only final-check failures recorded. Select that group for the 19 run links. The other 10 split across Change scope (3), Test Suite (3), v0.8 Implementation Surface Contract (3) and coverage (1). Six previous failures span multiple groups without a recorded classification version. The final-check-only share rose by 4.3 percentage points using unrounded rates. This measures recorded outcomes and does not identify the underlying fault. |
| Did retries or cancellations affect the counts? | Use the arrow beside the CI breakdown title to open the seven-day job records. The 52 final-check failures across 42 gate-only runs ended in 22 successes, 19 failures and 1 cancellation. All nine runs with a Clippy failure ended in cancellation. Job counts cannot rank causes. |
| Is review or release blocked? | Review requests, drafts and #915 release evidence have separate states. Neither an unrequested review nor a missing gate record establishes a delay. |
| Can the product and resource targets be judged? | The latest 20 product PR runs had 10 first successes with timing evidence. #232 remains pending. Cache and owner capacity are separate from execution time. The #236 counts measure packages, exceptions and duplicate-version families separately. No result was inferred for #233–235. |

The [GitLab merge request view](https://docs.gitlab.com/user/analytics/merge_request_analytics/)
uses a mean for creation to merge. This page uses the median and P90.
[Stage analytics](https://docs.gitlab.com/user/group/value_stream_analytics/)
informed the check for start and end events. [GitLab pipeline analytics](https://docs.gitlab.com/user/analytics/ci_cd_analytics/)
and [GitHub Actions metrics](https://docs.github.com/en/actions/how-tos/administer/view-metrics)
provided comparisons for period filters, outcomes and execution time.

### Review and release context

The review queue measures submitted external human reviews. Creation age is
context, not a lateness criterion. Release groups use an explicit milestone,
named tracker or unique title version compared with the main workspace version.
Milestone dates are shown only when supplied. A passed milestone date does
not establish an individual PR deadline. The build refreshes this context
against the stored queue snapshot and leaves unavailable metadata unknown.
All merged PRs are included, including stacked and candidate branches.
CI and resource trends follow, with their own scopes and targets.

## Measures and decisions

| Goal | Measurement | Interpretation |
| --- | --- | --- |
| #232 | Last 20 product PR CI runs, creation to the first attempt's CI Success completion, median and nearest-rank P90 | Targets 25 and 35 minutes. Failures, missing scope and missing durations prevent a pass. The comparison uses the preceding, non-overlapping 20 runs. |
| #232 | Sum of observed job execution minutes across attempts, per PR | Elapsed job time is a resource proxy. It is not billed runner usage. The same-source 30% goal requires a separately verified matching workflow pair. |
| #232 | Retained artifact bytes per run and repository cache bytes | Artifact retention and repository cache inventory have different scopes. Expired artifacts cannot establish original upload size. |
| #554 | First-attempt success, retries, job execution and start delay | Start delay includes dependency scheduling and cannot be equated with runner queue time. Full critical-path and quality claims require workflow dependency and test-owner evidence. |
| #233 | Paired baseline/candidate cold and warm trials, three each, target, binary, incremental bytes, wall and diagnostic result | Compare only within one source and experiment. Target reduction is assessed against 50%; diagnostic usability and wall regressions remain visible. |
| #234 | Same-signature repeated executions, owner wall and observed target bytes | A signature includes toolchain, target, profile, features, packages and input digest. CI owner artifacts provide timing and size only; they cannot prove signature equivalence. |
| #235 | Managed, active and unknown bytes after a standard local cycle | The limit is 50 GiB. Unknown ownership is excluded from managed totals and shown separately. Before/after requires the same scope and cycle. No cleanup runs in the collector. |
| #236 | Cargo.lock package and duplicate-version family counts, exact deny.toml skip count | Both files are read at the same commit. Changes in either file produce a new observation. Compatibility still requires the project's tests. |

The product scope is a conservative diff classification. Unknown paths, missing
PR associations and incomplete API inventories remain unknown. Job durations
include all observed attempts. Daily differences use consecutive UTC days;
acceleration is the difference between two daily improvements. The current UTC
day is excluded from both derivatives. Overlapping changes and differing
workloads limit before/after interpretation.

The collector discovers merged PRs from their paths and metadata. Each event
compares up to 20 product runs on each side, excluding the merge day. A
comparison is withheld when its samples are incomplete. A selected event is
an investigation candidate, and its change cannot be attributed causally.

## Local evidence

Use `flow_local_probe.py` on the machine that owns the build or inventory.
Commands execute only when explicitly supplied. Keep the scratch directory,
logs, plans and receipts outside the source tree. The source must be clean and
committed. Review the resulting allowlisted JSON before publishing it in the
product repository under `docs/measurements/development-flow/<name>.json` on
main. The site reads that directory on its next collection. Raw logs, commands,
paths and host details are never exported by the probe. The site verifies that
the referenced source commit is on main.

Profile plan example, with commands and the target-relative binary adapted to
the representative workflow:

```json
{
  "binary": "debug/alopex-cli",
  "baseline": {
    "command": ["cargo", "build", "--locked", "--bin", "alopex-cli", "--config", "profile.dev.debug=2"],
    "diagnostic": ["cargo", "test", "--locked", "--bin", "alopex-cli"]
  },
  "candidate": {
    "command": ["cargo", "build", "--locked", "--bin", "alopex-cli", "--config", "profile.dev.debug=1"],
    "diagnostic": ["cargo", "test", "--locked", "--bin", "alopex-cli"]
  }
}
```

```sh
python scripts/flow_local_probe.py profile --repo PRODUCT --scratch PRIVATE_SCRATCH --plan PLAN.json --output PUBLIC.json
python scripts/flow_local_probe.py inventory --repo PRODUCT --root MANAGED_ROOT --manifest INVENTORY.json --scope STABLE_SCOPE --cycle CYCLE_ID --phase after --output PUBLIC.json
python scripts/flow_local_probe.py capture-signature --repo PRODUCT --spec SIGNATURE.json --log PRIVATE.log --output PRIVATE_RECEIPT.json -- COMMAND ARGS
python scripts/flow_local_probe.py signatures --repo PRODUCT --output PUBLIC.json PRIVATE_RECEIPT.json OTHER_RECEIPT.json
```

The inventory manifest is a list of non-overlapping paths relative to
`MANAGED_ROOT`, each with `path`, `owner`, `reconstructible` and `active`.
Unknown ownership, reconstructibility or activity is counted separately.
Inventory is read-only. A matching `before` receipt with the same scope and
cycle enables the before/after comparison. The signature specification
contains `toolchain`, `target`, `profile`, `features`, `packages` and
`inputs_sha256`. Supply the actual effective inputs for each execution.

For a same-source CI comparison, publish a reviewed `ci-pair` receipt with
schema `flow-local-measurement-v1`, `source_sha`, `recorded_at`, and
`baseline` and `candidate` lists of `{ "run_id": 123, "attempt": 1 }`.
The collector verifies successful exact-head attempts and matching workflow
paths, and reads all job durations. The reviewer must also confirm that both
workflows actually checked out the declared source and cover the intended
major workflows. Partial sets cannot establish the full #232 target.

## Collection and failure behavior

Public Actions job inventories are paginated and bound to run IDs, attempts
and source SHAs. Existing `build-metrics-*` archives are read in memory and
projected to allowlisted owner values after source and digest verification.
Archive access can require an Actions-read token for the product repository.
Missing or expired evidence stays unknown. Source files are read at exact
commits. The data branch retains the collected history, and failed sources
retain their last successful records. A chart leaves out a point it cannot
measure and does not add a margin note.
The daily collector does not alter product CI, release gates or local files.
