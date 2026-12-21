UC-flow-issue-effects 2026-12-20T01:23:00Z

Actor developer; trigger dashboard detail link; input public intervention and CI/PR snapshots; output issue-indexed changes and before/after values with sample sizes; public evidence only; incomplete data unknown; acceptance links, grouping and missing-data tests pass.

UC-token-assignment-over-time (2026-12-21)

- Actor: a developer reviewing the public effects dashboard.
- Purpose: compare measured daily work and see which issue numbers received it.
- Trigger: open the effects view after a tokens-1 snapshot has been published.
- Inputs: alopex-db coverage totals, daily measured totals and assignment fields, issue daily rows, and the published issue, commit, category and repository records.
- Effects view: measured and assigned work, unattributed residual, measured turn counts, and a daily bar chart with an absolute work-token axis. Each bar preserves the measured total. The five leading issue numbers use daily recorded and estimated amounts. Other issues, non-issue assignments and the hatched residual complete the bar. Select or focus a day for exact amounts.
- Detail view: the effects link opens the exact figures for issues, commits, categories and repositories, using the selected page language.
- Exposure boundary: public organization and repository labels only. Internal T3 folder names are outside the public payload.
- Missing data: preserve measured totals if daily assignment fields are missing or inconsistent. Show a gap for unmeasured days. If issue rows cannot account for the published issue total, the chart can show that total without issue numbers. Other effects remain available if the entire tokens stream is unavailable.
- Acceptance: Node checks cover ranking, reconciliation and missing values. Playwright checks absolute heights, exact values, mobile navigation, JA/EN, and missing data. The PR head builds and serves the effects page.
