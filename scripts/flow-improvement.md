# Development improvement measurements

The daily review asks whether feedback is faster, verification consumes less
work, and required coverage remains intact. It also tracks the local build,
storage and dependency goals in [#196](https://github.com/alopex-db/alopex/issues/196).
The page is refreshed by the existing daily Pages workflow. All times are UTC.

The page opens with four calendar-aligned cards for merge time, core CI effort,
runner wait and core CI failures. Each point pools seven complete UTC days.
The first seven displayed days form the comparison baseline; it rolls with
the displayed period. Positive changes mean a decrease. Failure changes use
percentage points. Large relative changes use the original unit for readability.
Select a point to inspect the sample count, daily change and acceleration.
Missing inventories create gaps. The median and nearest-rank P90 share a
chart for merge time and runner wait.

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
retain their last successful records with a visible incomplete indicator.
The daily collector does not alter product CI, release gates or local files.
