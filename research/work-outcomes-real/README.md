# Public-data preview evidence

This directory is a preview dataset, not a production publication. It joins the
published `development-flow-data/live/v2/local-1.json` observation through
2026-12-31 20:16:06 UTC with current public PR metadata and the explicit usage
export from [product PR 1124](https://github.com/alopex-db/alopex/pull/1124).
The PR remains unmerged and pending. Earlier acceptance observations retain
`outcome_observed_at`; they have not been reclassified from the new PR's CI.

The PR creation cohort is 2026-12-03 through 2027-01-01 UTC. GitHub searches
were divided into non-overlapping creation-date ranges to avoid the connector's
100-result limit. Counts were 17 (Dec 3–9), 9 (Dec 10–12), 91 (Dec 13–16),
66 (Dec 17–23), and 27 (Dec 24–Jan 1): 210 distinct observed PRs, eight with
structured work records. Metadata for all eight was read back; the seven
previous head SHAs were unchanged. PR 1124's review list was read back empty,
which establishes zero observed submitted reviews, not an approval.

`local.json` is a sanitized preview envelope. `observed.json` records its
cohort and measurements. The new work row was joined using work, attempt and
explicit agent identities, repository, PR, a full commit SHA, and exact start
and end times. Its 41,653 work tokens, USD 4.5853 API-equivalent estimate and
383.878 elapsed seconds cover only the declared implementation interval.
No provider total or inferred time allocation supplied these measurements.

The T3 cost snapshot included in the preview covers all local T3 sessions. Its
scope differs from the Alopex token stream and the work cohort; it must not be
divided by accepted Alopex work. For Dec 3–Jan 1 it has 12 observed days,
USD 96.5452 API estimate, 8,046 priced turns and 835 unpriced turns.
148,216,611 of 1,335,670,014 billing-basis tokens are unpriced. Source event time
is 2027-01-01 06:19:20 UTC and pricing time is 2026-12-29 02:47:29 UTC.
These values are estimates from published prices, not billed charges.

Before/after checks on identical read-frozen source files removed one repeated
cumulative-usage event (8,047 to 8,046 priced turns). This event had zero usage,
so the fix changed neither token totals nor cost. The increase from the earlier
USD 86.3968 preview comes from newly collected observations, not this correction.
Both exact checks are retained in `observed.json`.

Work coverage in this preview is 8/210 recorded PRs; 1/8 measured token and
cost records; 7/8 time records; 3/8 explicit intervention records. Six records
have prior merge/CI acceptance evidence and two are pending. The existing
seven records have not been assigned historical tokens or costs retroactively.

Validation: targeted Python tests exercise identity ambiguity, PR/SHA/scope
mismatches, conflicting values, missing observations, repeated imports,
source failure retention, and atomic snapshot replacement. The live local
runner supports the same import via `--work-usage`. No timer was installed,
and the production data branch was not modified.

