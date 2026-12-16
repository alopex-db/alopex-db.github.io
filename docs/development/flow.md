# Development flow

Repository: [alopex-db/alopex](https://github.com/alopex-db/alopex). Observed 2026-12-16 01:58 UTC. Seven complete UTC days. Scheduled daily at 02:23 UTC; the displayed timestamp is the last successful collection.

**Open pull requests at observation: 48.** Open age, median / P90: 36.7 / 47.9 hours. Open at least 7 days: 2.

## Pull request flow

| UTC date | Opened | Merged | Into main | Closed unmerged | Change in merges/day | Open to merge, median / P90 (h) |
|---|---:|---:|---:|---:|---:|---:|
| 2026-12-09 | 0 | 0 | 0 | 0 | — | — |
| 2026-12-10 | 0 | 4 | 1 | 0 | +4 | 67.0 / 139.2 |
| 2026-12-11 | 1 | 1 | 1 | 0 | -3 | 1.2 / 1.2 |
| 2026-12-12 | 8 | 9 | 8 | 4 | +8 | 0.7 / 107.3 |
| 2026-12-13 | 17 | 7 | 2 | 0 | -2 | 1.3 / 15.0 |
| 2026-12-14 | 61 | 20 | 1 | 1 | +13 | 7.1 / 13.1 |
| 2026-12-15 | 8 | 12 | 0 | 0 | -8 | 38.5 / 39.6 |

Latency uses creation to merge, including draft time, grouped by merge date. P90 uses nearest rank. A dash means no observation. Merges include candidate and stacked branches; they measure integration activity, not accepted features.

## GitHub Actions usage

Repository totals cover all workflows. The remaining columns cover the core CI workflow.

[CI workflow and runs](https://github.com/alopex-db/alopex/actions/workflows/ci.yml). Runs are grouped by their original creation date; retries and job time include all attempts observed. Job-hours sum the first-to-last completed step interval on each assigned job. Parallel jobs count separately. Queue time and hosted-runner billing are outside this measure. Pending runs can still add time.

| UTC date | All runs | All retries | Core runs | Core retries | Failed core runs | Pending core runs | Cancelled unallocated core jobs | Core job-hours |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| 2026-12-09 | 39 | 0 | 6 | 0 | 0 | 0 | 1 | 18.53 |
| 2026-12-10 | 103 | 10 | 14 | 3 | 2 | 0 | 25 | 39.41 |
| 2026-12-11 | 16 | 0 | 3 | 0 | 1 | 0 | 2 | 6.98 |
| 2026-12-12 | 172 | 1 | 28 | 1 | 1 | 0 | 4 | 60.26 |
| 2026-12-13 | 127 | 0 | 34 | 0 | 0 | 0 | 19 | 93.02 |
| 2026-12-14 | 566 | 18 | 136 | 13 | 18 | 2 | 400 | 362.38 |
| 2026-12-15 | 96 | 18 | 23 | 11 | 0 | 5 | 58 | 76.07 |

## Native build runner wait

For Build jobs downstream of Change scope, estimated wait starts at the later of job creation and scope success. For allocated jobs it ends at the first recorded step, so runner setup can be included. A cancellation before allocation ends at cancellation. Still-queued jobs are measured to the observation time. Completed samples use the seven displayed run cohorts; the current queue also includes today's cohort; older runs are outside this window. Unknown samples lack the prerequisite or timestamp needed for classification and are excluded from durations. Queue-hours sum parallel waits, not elapsed PR delay.

| Runner label | Allocated jobs | Wait median / P90 (h) | Cancelled unallocated | Wait lost to cancellation (job-h) | Waiting now | Oldest current wait (h) | Unknown samples |
|---|---:|---:|---:|---:|---:|---:|---:|
| macos-latest | 162 | 2.6 / 17.5 | 57 | 320.39 | 5 | 26.05 | 0 |
| ubuntu-latest | 183 | 1.8 / 7.4 | 23 | 39.77 | 0 | — | 0 |
| windows-latest | 192 | 1.2 / 5.8 | 15 | 13.23 | 0 | — | 0 |

### Queue time by CI run creation date

| UTC date | Wait before allocated builds (job-h) | Wait before cancelled builds (job-h) |
|---|---:|---:|
| 2026-12-09 | 0.87 | 0.00 |
| 2026-12-10 | 3.04 | 2.85 |
| 2026-12-11 | 0.09 | 0.00 |
| 2026-12-12 | 1.80 | 0.00 |
| 2026-12-13 | 36.91 | 0.18 |
| 2026-12-14 | 1722.69 | 293.96 |
| 2026-12-15 | 84.79 | 76.40 |

Total observed wait for finished native builds (job-hours):

<ul>
<li>2026-12-09 <meter aria-label="Finished build wait on 2026-12-09" min="0" max="2016.6425" value="0.8731"></meter> 0.9 h</li>
<li>2026-12-10 <meter aria-label="Finished build wait on 2026-12-10" min="0" max="2016.6425" value="5.8872"></meter> 5.9 h</li>
<li>2026-12-11 <meter aria-label="Finished build wait on 2026-12-11" min="0" max="2016.6425" value="0.0944"></meter> 0.1 h</li>
<li>2026-12-12 <meter aria-label="Finished build wait on 2026-12-12" min="0" max="2016.6425" value="1.8028"></meter> 1.8 h</li>
<li>2026-12-13 <meter aria-label="Finished build wait on 2026-12-13" min="0" max="2016.6425" value="37.0908"></meter> 37.1 h</li>
<li>2026-12-14 <meter aria-label="Finished build wait on 2026-12-14" min="0" max="2016.6425" value="2016.6425"></meter> 2016.6 h</li>
<li>2026-12-15 <meter aria-label="Finished build wait on 2026-12-15" min="0" max="2016.6425" value="161.1917"></meter> 161.2 h</li>
</ul>
