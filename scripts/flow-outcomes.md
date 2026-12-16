# Development process outcomes

The primary question is how much a change improved feedback time or removed
repeated work while preserving qualification. The page distinguishes reported
historical results, observed execution evidence and unverified outcomes.

| Decision | Evidence | Interpretation |
| --- | --- | --- |
| Did Phase 1 reduce CI cost and latency? | Representative before/initial-production values reported in #196 | Separate wall time and runner time reductions. The single comparison cannot establish the rolling SLO. |
| Did #965 move verification to the candidate? | Exact PR and composition attempts, five named job conclusions, and per-workflow elapsed job minutes | Confirms the five candidate jobs. Different stages, missing workflows and retries prevent a net-savings claim. |
| Did #1014 avoid product jobs on process-only pushes? | Exact main SHAs and CI, release-contract and advisory job results | Shows executed recognized jobs and distinguishes cancellation from skipping. Synthetic negative cases still require the issue's tests. |
| Can #1019 reuse published qualification? | Corrected v0.8.17 finding in the linked issue comment, plus the first new eligible hosted integration | The historical merge had different packaged inputs. Positive hosted proof remains unverified. |
| Has #1020 changed verification by domain? | Current PR head, named workflow status and grouped CI job conclusions for that SHA | Focused and product job routing is visible. Domain-level savings and successful main reuse require matched source-bound inventories and a verified reuse receipt. |

## Collection and limitations

flow_outcomes.py reads GitHub Actions run attempts and paginated job
inventories, verifies identity and event, and retains only allowlisted job names,
conclusions and timestamps. The seed contains public evidence for the reviewed
cases. The scheduled collector refreshes the current PR head, a bounded recent
PR CI sample and missing fixed cases. Completed exact attempts are cached.
Failed API requests preserve prior evidence and mark the refresh incomplete.
The data branch stores the resulting public snapshot as outcomes.json.

The PR CI chart measures creation to the CI Success completion for successful
first attempts containing a recognized product check. The x-axis is run creation
order, with UTC labels. Crosses mark unsuccessful or unmeasurable runs. This
sample is a diagnostic proxy. #232 owns the production-code rolling-20 cohort,
required-CI SLO and same-source runner-minute baseline. The displayed job-minute
sum is elapsed job time for the selected attempt and is not billed runner usage.
Skipped jobs are excluded.

Add new interventions by reviewing their acceptance criteria, linking exact
source SHAs and run attempts, and recording the decision and exclusions in this
table. Add an exact receipt reader before promoting an observed main release
reuse to a positive result. Do not infer reuse from a skipped job or a green
aggregate. The recorded historical cases remain visible when live evidence is
unavailable.
