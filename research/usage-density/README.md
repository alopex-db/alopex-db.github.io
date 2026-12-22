# Usage review

The 1280 × 900 and 375 × 900 screenshots show the locally built branch in Chromium.
The preview replays the published live/v2 JSON responses downloaded on 2026-12-22.
It is not a deployment of this branch. The local work-period projection was
computed from the published work record and a fresh, bounded GitHub PR inventory
using `work_history`. The published local stream had last succeeded at
2026-12-22 10:05 UTC; the tokens stream reported 11:30 UTC. These are different
source timestamps and the UI must retain them.

The cost view reports missing prices when no scoped work record publishes cost
and currency. No model or token price is inferred. Limits use the last published
window observations, not an assumed quota. The 24h selector uses the current
UTC daily bucket because the usage source has daily granularity.

Daily token bars stack the observed provider amounts and any remaining
unattributed amount against the published daily total. Inconsistent provider
totals suppress the breakdown. Provider names describe measurement sources.
The token view shows the source amounts and shares beside the chart.

The screenshot evidence is for layout and source behavior. It does not establish
agent performance from the small, incomplete work sample.
