UC-flow-issue-effects 2026-12-20T01:23:00Z

Actor developer; trigger dashboard detail link; input public intervention and CI/PR snapshots; output issue-indexed changes and before/after values with sample sizes; public evidence only; incomplete data unknown; acceptance links, grouping and missing-data tests pass.

UC-token-allocation-repositories 2026-12-20T17:37:17Z

- Actor: a developer reviewing the public effects dashboard.
- Purpose: understand the measured alopex-db organization total as a top-down allocation without double counting.
- Trigger: open the effects view after a tokens-1 snapshot has been published.
- Inputs: the public allowlisted tokens envelope with scope `alopex-db`, coverage totals, optional categories, optional repositories, issues, and commits.
- Expected output: organization total first; allocation breakdown (issue total, shared, investigation, design, visualization, release, CI, review, unattributed residual) second; repository breakdown (repositories plus repository-unassigned) third; existing issue and commit tables after those summaries.
- Exposure boundary: public organization and repository labels only. Internal T3 project or folder names must never be rendered.
- Failure behavior: a missing tokens stream leaves the rest of the effects view usable; snapshots that predate categories or repositories omit those breakdowns cleanly while retaining the total and existing tables.
- Acceptance check: core parsing tests cover the corrected scope and optional fields; browser fixtures cover all seven categories, repositories, residuals, JA/EN labels, ordering, and absent optional breakdowns; the affected page builds and responds in the PR preview; PR CI is green.

Retirement list for the corrected purpose:

- PR #49 remains the base implementation; its issue/commit-only ordering and `alopexDB` display scope are superseded by this use case.
- No branch, PR, workflow, or public data path is retired; `tokens-1.json`, the effects view, and the existing issue/commit tables remain the integration points.
