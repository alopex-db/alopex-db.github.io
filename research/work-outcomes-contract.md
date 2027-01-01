# Work outcomes and burden

Recorded before implementation: 2027-01-01T05:59:26Z. This is the start of the scoped implementation record, not an inferred start of earlier research.

Work identity: `flow-outcomes-compact-20270101`, attempt `site-1`, explicit agent `codex-site-outcomes`.

UC-OUTCOME: A development owner opens the tokens page to identify completed and pending work and the resources spent on each. Input is published work evidence and measured usage. Output is a period-scoped work table and an outcome summary, followed by resource usage and comparison eligibility. Missing measurements stay missing. Operational acceptance, independent review and first-pass evidence are distinct.

UC-PRECISION: A reader scans approximate values, then opens a work detail using mouse, keyboard or touch to inspect exact values, units, period and provenance. Small positive amounts must not round to zero. Counts remain exact when short. Missing and measured zero remain distinct.

UC-LINK: Exact repository and unique PR/SHA or explicit attempt identity link resources to work. Multiple confirmed commits may sum for a single attempt after deduplication. Conflicting duplicate observations and ambiguous attempts are excluded. Provider labels never establish an agent or role.

UC-REFRESH: T3 usage updates independently and preserves a last valid observation on failure. Data freshness and the selected calendar period are separate. No external scheduler or production deployment is changed in this PR.

Scope: this clean site checkout, branch `improve/work-outcomes-compact-jan01`. Existing dirty checkout and PR #43 are excluded. Product and skill work are separate repositories. PR creation and CI verification are authorized; merging is forbidden.

Design: one UTC calendar control shared by summary, table, resource usage and details. At most four primary summary values. Usage is explanatory context; collection diagnostics are a single disclosure. Detailed evidence retains exact numbers. Labels and semantics are localized. No new chart framework is needed: preserve existing chart rendering and restructure the surrounding information.

Acceptance: meaningful unit tests for joins, duplicate/ambiguity handling, period boundaries, and compact formatting; browser tests for one period control, visible work table, exact detail navigation, keyboard/touch access and mobile overflow; 1280px and 375px real-data preview images; all applicable CI green at submitted head. No invented measurements, source attribution or quality verdicts.

User refinement during implementation: retain tokens/cost at the top, including Cost / Tokens / Limits. The order is usage, recorded outcomes, work-level burden, comparison eligibility, then collection details. Compact numbers use standard K/M/B notation in both languages (63.6M, 41.7K), without an approximate prefix; exact values remain available through detail navigation. This overrides the earlier outcomes-first ordering above.

Retired presentation: coverage-first performance grid, fixed provider roles and independent lower-page calendar selection are removed from the tokens route. Existing other dashboard routes remain within their original scope.

