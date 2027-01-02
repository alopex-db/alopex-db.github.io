// Calendar-aligned calculations for the live development dashboard.
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.FlowLiveCore = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";
  // Keep in sync with scripts/flow_stream_contracts.py. Each definition has
  // its own publication path, so an older collector cannot overwrite it.
  const definitions = {
    ci: "1", prs: "1", reviews: "1", routing: "1-cdbff6bdf87197b3d033f0fd62cd8727c0dca0a739259e46019206f7cf704aa1",
    interventions: "2", dependencies: "1", resources: "2", local: "1", owners: "1", lifecycle: "1",
    tokens: "1"
  };
  const filename = name => Object.hasOwn(definitions, name) ? name + "-" + definitions[name] + ".json" : null;
  const day = (date, offset = 0) => {
    const d = new Date(date.slice(0, 10) + "T00:00:00Z");
    d.setUTCDate(d.getUTCDate() + offset);
    return d.toISOString().slice(0, 10);
  };
  const valid = v => typeof v === "number" && Number.isFinite(v) && v >= 0;
  function median(a) {
    if (!a.length) return null;
    const b = a.slice().sort((x, y) => x - y), i = Math.floor(b.length / 2);
    return b.length % 2 ? b[i] : (b[i - 1] + b[i]) / 2;
  }
  function p90(a) {
    return a.length ? a.slice().sort((x, y) => x - y)[Math.ceil(a.length * .9) - 1] : null;
  }
  function envelope(e, name) {
    const statuses = name === "tokens" ? ["complete", "partial", "failed"] : ["ok", "partial", "error"];
    return !!e && Object.hasOwn(definitions, name) && e.schema === "flow-live-v2" &&
      e.stream === name && e.definition === definitions[name] &&
      statuses.includes(e.status) && e.data && typeof e.data === "object" &&
      (!e.last_success_at || Number.isFinite(Date.parse(e.last_success_at))) &&
      (!e.last_complete_success_at || Number.isFinite(Date.parse(e.last_complete_success_at)));
  }
  const tokenCount = value => Array.isArray(value) ? value.length :
    Number.isInteger(value) && value >= 0 ? value : null;
  const tokenDay = row => row && /^\d{4}-\d{2}-\d{2}$/.test(row.date || "") &&
    Number.isFinite(Date.parse(row.date)) && day(row.date) === row.date && valid(row.work);
  const tokenAssignedWork = row => row.work + (row.estimated_work ?? 0);
  const tokenRepository = name => typeof name === "string" && /^[A-Za-z0-9._-]+$/.test(name);
  const tokenTiers = value => value && ["confirmed", "allocated", "estimated"].every(key => valid(value[key]));
  const tokenAllocation = row => row && valid(row.work) && valid(row.estimated_work) &&
    Number.isInteger(row.turns) && row.turns >= 0;
  const tokenProviderKeys = ["codex", "claude", "gemini", "grok", "muse"];
  const tokenCategoryKeys = ["investigation", "design", "visualization", "release", "ci", "review"];
  const tokenWindowKinds = ["five_hour", "daily", "weekly", "monthly", "rolling"];
  const tokenWindowUnits = ["tokens", "requests", "messages", "credits", "percent"];
  const tokenLimitEventKinds = ["usage_drop", "reset_shift", "window_change"];
  const tokenLimitEventCauses = ["early_reset", "extra_grant", "campaign"];
  const tokenTransitionKinds = ["reassign", "handover", "reserve"];
  const tokenInstructionActions = ["implement", "coordinate", "advise", "handover", "pause", "resume"];
  const tokenEffectKeys = ["merge", "effort", "wait", "failure", "routing", "work_per_token"];
  const tokenTimestamp = value => typeof value === "string" && /^\d{4}-\d{2}-\d{2}T/.test(value) &&
    /(?:Z|[+-]\d{2}:\d{2})$/.test(value) && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null;
  const optionalWork = value => valid(value) ? value : null;
  const landedCount = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
  const tokenWindowId = value => typeof value === "string" && /^[a-z0-9][a-z0-9_-]{0,79}$/i.test(value) ? value : null;
  const tokenLimitState = row => ({
    used: optionalWork(row?.used), limit: optionalWork(row?.limit), resetsAt: tokenTimestamp(row?.resets_at),
    duration: optionalWork(row?.duration_mins)
  });
  const issueNumber = value => Number.isSafeInteger(value) && value > 0;
  const tokenDate = value => typeof value === "string" && tokenDay({ date: value, work: 0 }) ? value : null;
  const normalizeTokenDays = rows => (Array.isArray(rows) ? rows : []).filter(row => row && typeof row === "object")
    .map(row => row.work == null ? { ...row, work: row.total } : row).filter(tokenDay);
  function tokenLandedRefs(rows, count, field) {
    if (count === 0) return [];
    if (!Array.isArray(rows) || count === null) return null;
    const refs = new Map();
    rows.forEach(row => {
      const value = row?.[field], { repo } = row ?? {};
      const validRef = field === "number" ? issueNumber(value) : typeof value === "string" && /^[a-f0-9]{40}$/i.test(value);
      if (!validRef || !tokenRepository(repo) || repo === "." || repo === "..") return;
      refs.set(repo.toLowerCase() + "/" + String(value).toLowerCase(), { repo, [field]: value });
    });
    return refs.size === count ? [...refs.values()] : null;
  }
  function providerAssignments(rows, field, validDestination) {
    if (!Array.isArray(rows)) return null;
    return rows.filter(row => validDestination(row?.[field]) && valid(row.work)).map(row => {
      const { confirmed, allocated, estimated } = row.tiers ?? {};
      const total = confirmed + allocated + estimated;
      const tiers = tokenTiers(row.tiers) && Math.abs(total - row.work) <= Number.EPSILON * row.work * 2
        ? { confirmed, allocated, estimated } : null;
      return { [field]: row[field], work: row.work, tiers };
    });
  }
  function tokenInstructions(rows) {
    if (!Array.isArray(rows)) return null;
    return rows.flatMap(row => {
      const at = tokenTimestamp(row?.at);
      if (!at || !tokenInstructionActions.includes(row?.action)) return [];
      return [{ at, action: row.action, issue: issueNumber(row.issue) ? row.issue : null,
        category: tokenCategoryKeys.includes(row.category) ? row.category : null }];
    });
  }
  function tokenLimitEvents(rows, provider) {
    if (!Array.isArray(rows)) return null;
    return rows.flatMap(row => {
      const at = tokenTimestamp(row?.observed_at);
      if (!at || !tokenLimitEventKinds.includes(row.kind)) return [];
      return [{ at, provider, kind: row.kind, id: tokenWindowId(row.id), recovered: row.recovered === true,
        windowId: tokenWindowId(row.window_id),
        windowKind: tokenWindowKinds.includes(row.window_kind) ? row.window_kind : null,
        unit: tokenWindowUnits.includes(row.unit) ? row.unit : null,
        shared: typeof row.shared === "boolean" ? row.shared : null,
        cause: tokenLimitEventCauses.includes(row.cause) ? row.cause : null,
        before: tokenLimitState(row.before), after: tokenLimitState(row.after) }];
    }).sort((a, b) => b.at.localeCompare(a.at));
  }
  function tokenWorkTransitions(rows) {
    if (!Array.isArray(rows)) return null;
    return rows.flatMap(row => {
      const at = tokenTimestamp(row?.at);
      if (!at || !tokenTransitionKinds.includes(row.kind) || !tokenProviderKeys.includes(row.from_provider)) return [];
      const to = row.kind === "reserve" ? null : row.to_provider;
      if (row.kind !== "reserve" && (!tokenProviderKeys.includes(to) || to === row.from_provider)) return [];
      const resumed = tokenTimestamp(row.resumed_at);
      return [{ at, kind: row.kind, from: row.from_provider, to, resumedAt: to && resumed && resumed >= at ? resumed : null,
        issue: issueNumber(row.issue) ? row.issue : null,
        repo: tokenRepository(row.repo) && row.repo !== "." && row.repo !== ".." ? row.repo : null,
        category: tokenCategoryKeys.includes(row.category) ? row.category : null, limitEventId: tokenWindowId(row.limit_event_id) }];
    }).sort((a, b) => b.at.localeCompare(a.at));
  }
  function tokenProviderData(entries) {
    const providers = {};
    for (const row of Array.isArray(entries) ? entries : []) {
      const key = typeof row?.provider === "string" ? row.provider.toLowerCase() : null;
      if (!tokenProviderKeys.includes(key) || Object.hasOwn(providers, key)) continue;
      const issues = providerAssignments(row.issues, "number", issueNumber);
      const categories = providerAssignments(row.categories, "key", key => tokenCategoryKeys.includes(key));
      const windows = Array.isArray(row.limit_windows) ? row.limit_windows.filter(window => window &&
        (tokenWindowKinds.includes(window.kind) || tokenTimestamp(window.resets_at) || valid(window.used) || valid(window.limit))).map(window => ({
        kind: tokenWindowKinds.includes(window.kind) ? window.kind : null, id: tokenWindowId(window.window_id),
        unit: tokenWindowUnits.includes(window.unit) ? window.unit : null,
        ...tokenLimitState(window), shared: typeof window.shared === "boolean" ? window.shared : null,
        startedAt: tokenTimestamp(window.started_at), paceStartedAt: tokenTimestamp(window.pace_started_at),
        observedAt: tokenTimestamp(window.observed_at), observations: landedCount(window.observations),
        pace: optionalWork(window.unit === "percent" ? window.pace_percent_per_hour : window.pace_per_hour)
      })) : [];
      const sessions = row.sessions && typeof row.sessions === "object" ? {
        contextUsed: optionalWork(row.sessions.context_used), contextCapacity: optionalWork(row.sessions.context_capacity),
        handovers: landedCount(row.sessions.handovers), dead: landedCount(row.sessions.dead), threads: landedCount(row.sessions.threads),
        active24h: landedCount(row.sessions.active_24h), active7d: landedCount(row.sessions.active_7d),
        ready: landedCount(row.sessions.ready), stopped: landedCount(row.sessions.stopped), archived: landedCount(row.sessions.archived),
        observedAt: tokenTimestamp(row.sessions.observed_at)
      } : null;
      const daily = normalizeTokenDays(row.daily).map(row => {
        const landedIssues = landedCount(row.landed_issues), landedCommits = landedCount(row.landed_commits);
        return { date: row.date, work: row.work, landed_issues: landedIssues, landed_commits: landedCommits,
          landed_issue_refs: tokenLandedRefs(row.landed_issue_refs, landedIssues, "number"),
          landed_commit_refs: tokenLandedRefs(row.landed_commit_refs, landedCommits, "sha") };
      });
      providers[key] = { work: optionalWork(row.work), issues, categories, instructions: tokenInstructions(row.instructions),
        windows, limitEvents: tokenLimitEvents(row.limit_events, key), sessions, daily };
    }
    return providers;
  }
  function tokenWindowChange(window, event) {
    if (window.id && event.windowId) return window.id === event.windowId;
    return (!event.windowKind || !window.kind || event.windowKind === window.kind) &&
      (!event.unit || !window.unit || event.unit === window.unit) &&
      (event.shared == null || event.shared === window.shared);
  }
  function tokenWindowPace(window, now = Date.now(), events = []) {
    const start = Date.parse(window.startedAt), observed = Date.parse(window.observedAt), reset = Date.parse(window.resetsAt);
    const paceStart = Date.parse(window.paceStartedAt);
    const hour = 3600000;
    const validObservation = observed <= now && (!Number.isFinite(start) || start <= observed) &&
      (!Number.isFinite(reset) || observed < reset);
    const lastChange = events.find(event => tokenWindowChange(window, event) && Date.parse(event.at) <= now &&
      (!Number.isFinite(start) || Date.parse(event.at) >= start));
    const changedAt = Date.parse(lastChange?.at);
    const needsNewSnapshot = !!lastChange && !(observed >= changedAt);
    const needsNewPace = !!lastChange && !(paceStart >= changedAt && paceStart < observed);
    const perHour = window.unit && window.observations >= 2 && validObservation && !needsNewPace
      ? optionalWork(window.pace) : null;
    const expired = Number.isFinite(reset) && now >= reset;
    const active = validObservation && now < reset && !needsNewSnapshot;
    const reached = active && window.unit && valid(window.used) && valid(window.limit) && window.used >= window.limit;
    const projectedAtReset = active && perHour !== null && valid(window.used)
      ? optionalWork(window.used + perHour * (reset - observed) / hour) : null;
    const estimate = active && !reached && perHour > 0 && valid(window.used) && valid(window.limit)
      ? observed + ((window.limit - window.used) / perHour) * hour : null;
    return { perHour, expired, needsNewSnapshot, needsNewPace, reached: !!reached, projectedAtReset,
      exhaustAt: estimate !== null && estimate < reset ? estimate : null };
  }
  function tokenData(snapshot) {
    if (!envelope(snapshot, "tokens") || snapshot.status === "failed") return null;
    const data = snapshot.data, coverage = data?.coverage;
    if (data?.scope !== "alopex-db" || !Number.isFinite(Date.parse(data.generated_at)) ||
        !coverage || !["turns", "measured_turns", "total_work", "attributed_work", "unattributed_work"]
          .every(key => valid(coverage[key]))) return null;
    const issues = (Array.isArray(data.issues) ? data.issues : []).filter(issue =>
      Number.isInteger(issue?.number) && issue.number > 0 && typeof issue.title === "string" &&
      typeof issue.state === "string" && ["work", "estimated_work", "landed_work", "unlanded_work", "turns"]
        .every(key => valid(issue[key])) && tokenCount(issue.prs) !== null && tokenCount(issue.commits) !== null &&
      tokenTiers(issue.tiers));
    const commits = (Array.isArray(data.commits) ? data.commits : []).filter(commit =>
      /^[0-9a-f]{7,40}$/i.test(commit?.sha || "") && typeof commit.subject === "string" &&
      Array.isArray(commit.issues) && commit.issues.every(Number.isInteger) && valid(commit.work) &&
      Number.isInteger(commit.turns) && commit.turns >= 0 && ["confirmed", "allocated", "estimated"].includes(commit.tier) &&
      ["hook", "github"].includes(commit.source) && Number.isFinite(Date.parse(commit.committed_at)));
    const daily = normalizeTokenDays(data.daily);
    const categories = Array.isArray(data.categories) ? data.categories
      .filter(row => tokenCategoryKeys.includes(row?.key) && tokenAllocation(row) && tokenTiers(row.tiers))
      .map(row => ({ ...row, tiers: { ...row.tiers } })) : null;
    const repositories = Array.isArray(data.repositories) ? data.repositories
      .filter(row => tokenRepository(row?.repo) && tokenAllocation(row))
      .map(row => ({ ...row })) : null;
    const repositoryUnassigned = data.repository_unassigned && valid(data.repository_unassigned.work) &&
      Number.isInteger(data.repository_unassigned.turns) && data.repository_unassigned.turns >= 0
      ? { ...data.repository_unassigned } : null;
    const unattributed = data.unattributed && valid(data.unattributed.work) &&
      Number.isInteger(data.unattributed.turns) && data.unattributed.turns >= 0
      ? { ...data.unattributed } : null;
    const efficiencyEvents = (Array.isArray(data.efficiency_events) ? data.efficiency_events : []).filter(event =>
      ["skill", "process"].includes(event?.kind) && tokenDate(event.date) &&
      (event.provider == null || tokenProviderKeys.includes(event.provider))).map(event => ({
      date: event.date, kind: event.kind, provider: event.provider ?? null, pr: landedCount(event.pr) || null,
      changedBy: tokenProviderKeys.includes(event.changed_by_provider) ? event.changed_by_provider : null,
      appliedDate: tokenDate(event.applied_date), skillsChanged: landedCount(event.skills_changed), skillCommits: landedCount(event.commits),
      skillNames: (Array.isArray(event.skill_names) ? event.skill_names : []).filter(name =>
        typeof name === "string" && /^[a-z0-9][a-z0-9_-]{0,79}$/i.test(name)),
      expectedEffects: (Array.isArray(event.expected_effects) ? event.expected_effects : []).filter(key => tokenEffectKeys.includes(key))
    }));
    return { ...data, coverage: { ...coverage }, daily, issues: issues.map(issue => ({ ...issue,
      daily: (Array.isArray(issue.daily) ? issue.daily : []).filter(row =>
        tokenDay(row) && (row.estimated_work == null || valid(row.estimated_work))) })), commits,
      categories, repositories, repository_unassigned: repositoryUnassigned, unattributed,
      providers: tokenProviderData(data.providers), efficiencyEvents, workTransitions: tokenWorkTransitions(data.work_transitions) };
  }
  function tokenSplit(row) {
    const amounts = [row.issue_work, row.category_work, row.residual_work];
    return amounts.every(valid) &&
      Math.abs(amounts.reduce((sum, work) => sum + work, 0) - row.work) <= Number.EPSILON * row.work * 2 ? row : null;
  }
  function tokenDayQuality(row, split) {
    const reportedRate = valid(row.attribution_rate) && row.attribution_rate <= 1 ? row.attribution_rate : null;
    const derivedRate = split && row.work > 0 ? Math.min(1, (split.issue_work + split.category_work) / row.work) : null;
    return {
      residualWork: valid(row.residual_work) && row.residual_work <= row.work &&
        (split || ![row.issue_work, row.category_work].every(valid)) ? row.residual_work : null,
      attributionRate: row.work > 0 ? reportedRate ?? derivedRate : null
    };
  }
  function tokenComparison(observations, summarize) {
    // Compare equal numbers of observed days. Pool measurements within each period.
    const count = Math.min(7, Math.floor(observations.length / 2));
    if (!count) return null;
    const period = days => ({ from: days[0].date, to: days.at(-1).date, ...summarize(days) });
    return { count, before: period(observations.slice(0, count)), after: period(observations.slice(-count)) };
  }
  function tokenEvidence(data) {
    const measured = new Map(data.daily.map(row => [row.date, row]));
    const dates = [...measured.keys()].sort();
    if (!dates.length) return null;
    const first = day(dates.at(-1), -179), today = day(new Date(data.generated_at).toISOString());
    const observations = dates.filter(date => date >= first && date < today).map(date => {
      const row = measured.get(date);
      return { date, work: row.work, ...tokenDayQuality(row, tokenSplit(row)) };
    }).filter(row => valid(row.attributionRate) && valid(row.residualWork));
    return tokenComparison(observations, days => ({
      rate: days.reduce((sum, row) => sum + row.attributionRate * row.work, 0) / days.reduce((sum, row) => sum + row.work, 0),
      residual: days.reduce((sum, row) => sum + row.residualWork, 0) / days.length
    }));
  }
  const tokenOutputScale = 1000000;
  function tokenOutputDays(daily, generatedAt) {
    if (!daily?.length || !Number.isFinite(Date.parse(generatedAt))) return [];
    const today = new Date(generatedAt).toISOString().slice(0, 10);
    const measured = new Map(daily.filter(row => row.date < today).map(row => [row.date, row]));
    const dates = [...measured.keys()].sort(), last = dates.at(-1);
    if (!last) return [];
    const start = dates[0] < day(last, -179) ? day(last, -179) : dates[0];
    const days = [];
    for (let date = start; date <= last; date = day(date, 1)) {
      const row = measured.get(date), work = row?.work > 0 ? row.work : null;
      const landedIssues = landedCount(row?.landed_issues), landedCommits = landedCount(row?.landed_commits);
      const rate = count => work !== null && count !== null ? optionalWork(count / work * tokenOutputScale) : null;
      days.push({ date, work, landedIssues, landedCommits, issuesPerWork: rate(landedIssues), commitsPerWork: rate(landedCommits),
        issueRefs: tokenLandedRefs(row?.landed_issue_refs, landedIssues, "number"),
        commitRefs: tokenLandedRefs(row?.landed_commit_refs, landedCommits, "sha") });
    }
    return days;
  }
  function tokenOutputEvidence(daily, generatedAt) {
    const days = tokenOutputDays(daily, generatedAt);
    const compare = (rate, count) => tokenComparison(days.filter(row => row[rate] !== null), period => ({
      rate: tokenPeriodRate(period, count)
    }));
    return { issues: compare("issuesPerWork", "landedIssues"), commits: compare("commitsPerWork", "landedCommits") };
  }
  function tokenPeriodRate(period, field) {
    return period.reduce((sum, row) => sum + row[field], 0) / period.reduce((sum, row) => sum + row.work, 0) * tokenOutputScale;
  }
  function tokenInterventionComparison(days, date) {
    const from = day(date, -7), through = day(date, 7);
    const compare = (rate, field) => {
      const before = days.filter(row => row[rate] !== null && row.date >= from && row.date < date);
      const after = days.filter(row => row[rate] !== null && row.date > date && row.date <= through);
      const count = Math.min(before.length, after.length);
      return count ? { count, before: tokenPeriodRate(before.slice(-count), field), after: tokenPeriodRate(after.slice(0, count), field),
        from: before.at(-count).date, through: after[count - 1].date } : null;
    };
    return { issues: compare("issuesPerWork", "landedIssues"), commits: compare("commitsPerWork", "landedCommits") };
  }
  function tokenChart(data) {
    const measured = new Map(data.daily.map(row => [row.date, row]));
    const dates = [...measured.keys()].sort(), last = dates.at(-1);
    if (!last) return null;
    // The published daily window retains 180 calendar days. Leave gaps for days without measurements.
    const cutoff = day(last, -179);
    const start = dates[0] < cutoff ? cutoff : dates[0];
    const splits = new Map();
    for (const [date, row] of measured) if (date >= start && tokenSplit(row)) splits.set(date, row);
    const byIssue = new Map();
    for (const issue of data.issues) {
      const byDate = new Map();
      for (const row of issue.daily) {
        if (!splits.has(row.date)) continue;
        byDate.set(row.date, tokenAssignedWork(row));
      }
      const work = [...byDate.values()].reduce((sum, value) => sum + value, 0);
      if (work > 0) byIssue.set(issue.number, { number: issue.number, work, byDate });
    }
    const top = [...byIssue.values()].sort((a, b) => b.work - a.work || a.number - b.number).slice(0, 5);
    const series = top.map(({ number }, index) => ({ key: "issue-" + index, number }));
    const categoryDaily = Object.fromEntries(["review", "ci"].map(key => {
      const daily = data.categories?.find(category => category.key === key)?.daily;
      const observations = Array.isArray(daily) ? daily.filter(row => tokenDay(row) &&
        (row.estimated_work == null || valid(row.estimated_work))) : [];
      return [key, new Map(observations.map(row => [row.date, tokenAssignedWork(row)]))];
    }));
    const days = [];
    for (let date = start; date <= last; date = day(date, 1)) {
      const row = measured.get(date);
      if (!row || (row.work === 0 && row.measured_turns === 0)) {
        days.push({ date, work: null, parts: [], residualWork: null, attributionRate: null, review: null, ci: null });
        continue;
      }
      const split = splits.get(date);
      const sample = { date, work: row.work, ...tokenDayQuality(row, split),
        review: categoryDaily.review.get(date) ?? null, ci: categoryDaily.ci.get(date) ?? null };
      if (!split) {
        days.push({ ...sample, parts: [{ key: "unknown", work: row.work }] });
        continue;
      }
      const issues = series.map((item, index) => ({ ...item, work: top[index].byDate.get(date) ?? 0 }));
      const namedWork = issues.reduce((sum, item) => sum + item.work, 0);
      const individualData = [...byIssue.values()].some(issue => issue.byDate.get(date) > 0);
      // The collector rounds issue rows independently. Keep the daily issue total when named
      // values would exceed it, and when no per-issue amount is available for the day.
      const issueParts = namedWork <= row.issue_work && (individualData || row.issue_work === 0)
        ? [...issues, { key: "other", work: row.issue_work - namedWork }]
        : [{ key: "issues", work: row.issue_work }];
      days.push({ ...sample, parts: [...issueParts,
        { key: "category", work: row.category_work }, { key: "residual", work: row.residual_work }] });
    }
    return { days };
  }
  function tokenIssueRows(data) {
    return data.issues.slice().sort((a, b) => tokenAssignedWork(b) - tokenAssignedWork(a) || a.number - b.number);
  }
  function tokenCommits(data, issueNumber = null) {
    if (!data || !Array.isArray(data.commits)) return [];
    return data.commits.filter(commit => issueNumber === null || commit.issues.includes(Number(issueNumber)))
      .slice().sort((a, b) => b.committed_at.localeCompare(a.committed_at) || a.sha.localeCompare(b.sha));
  }
  // Match the same completed attempt, preserving the live inventory and timestamps.
  function restoreEvidence(live, archive) {
    if (!["ci", "routing"].includes(live?.stream) || live.schema !== "flow-live-v1" ||
        archive?.schema !== live.schema || archive.stream !== live.stream || archive.status === "error") return;
    for (const [id, run] of Object.entries(live.data?.runs || {})) {
      const old = archive.data?.runs?.[id];
      if (!old || String(run.id) !== id || run.status !== "completed" || !run.attempt || !run.sha ||
          !run.created || ["id", "attempt", "sha", "created", "status"].some(k => run[k] !== old[k])) continue;
      if (live.stream === "routing") {
        const contract = definitions.routing.split("-")[1];
        if (run.contract !== contract && old.contract === contract && old.complete &&
            old.before && old.before === run.before && old.after === run.sha && (!run.after || run.after === old.after))
          live.data.runs[id] = old;
      } else if (run.facts?.failed_groups?.Other && run.conclusion === old.conclusion &&
          [3, 4].includes(old.facts?.failed_groups_version) && old.facts.failed_groups && !old.facts.failed_groups.Other) {
        const { failed_groups, failed_groups_version, unmapped_failures, gate_failures } = old.facts;
        Object.assign(run.facts, { failed_groups, failed_groups_version, unmapped_failures, gate_failures });
      }
    }
  }
  function legacyEnvelope(e, name) {
    if (!Object.hasOwn(definitions, name) || e?.schema !== "flow-live-v1" || e.stream !== name ||
        !["ok", "partial", "error"].includes(e.status) || !e.data || typeof e.data !== "object") return null;
    let data = e.data;
    if (name === "routing") {
      const contract = definitions.routing.slice(definitions.routing.indexOf("-") + 1);
      const runs = Object.fromEntries(Object.entries(data.runs || {}).map(([id, run]) => [id,
        run.contract === contract ? run : { ...run, complete: false, scope: "unknown", scope_basis: "unknown",
          scope_reasons: ["legacy_contract", ...(run.scope_reasons || [run.scope_reason]).filter(Boolean)] }]));
      data = { ...data, runs };
    }
    // PR and CI windows check their own coverage, timestamps and required fields.
    const retained = !!e.retained || !["prs", "ci"].includes(name);
    return { ...e, schema: "flow-live-v2", definition: definitions[name],
      retained, legacy: true, last_success_at: null, data };
  }
  function join(streams, now) {
    const p = streams.prs?.data || {}, c = streams.ci?.data || {}, r = streams.reviews?.data || {};
    const prs = {}, runs = {};
    Object.entries(p.prs || {}).forEach(([id, pr]) => {
      prs[id] = { ...pr, review: r.reviews?.[id] || null };
    });
    const bySha = new Map();
    Object.values(prs).forEach(pr => {
      [pr.head, pr.merge_sha].filter(Boolean).forEach(sha => {
        if (!bySha.has(sha)) bySha.set(sha, new Set());
        bySha.get(sha).add(pr.number);
      });
    });
    Object.entries(c.runs || {}).forEach(([id, run]) => {
      const matches = bySha.get(run.sha), number = run.pr || (matches?.size === 1 ? [...matches][0] : null);
      const pr = prs[number] || {};
      runs[id] = { ...run, pr: number, base: run.base || pr.base, version: pr.version,
        version_status: pr.version_status || "unknown", issue_labels: pr.issue_labels || [],
        linked_complete: !!pr.linked_complete, link_status: pr.link_status || (matches?.size > 1 ? "ambiguousPR" : "missingPR") };
    });
    const sourceTimes = Object.fromEntries(["prs", "ci"].map(name => [name, {
      through: streams[name]?.data?.through || null, status: streams[name]?.status || "unknown"
    }]));
    return { schema: "flow-slices-v1", observed_at: now, source_times: sourceTimes, prs, issues: p.issues || {}, runs,
      gates: p.gates || [], complete: { prs: p.complete?.prs === true, issues: p.complete?.issues === true,
        runs: c.complete === true }, through: { prs: p.through, runs: c.through },
      sourceFailed: { prs: streams.prs?.status === "error" || !!streams.prs?.retained,
        runs: streams.ci?.status === "error" || !!streams.ci?.retained }, errors: [] };
  }
  // Samples are grouped by their event day, with missing inventories kept as gaps.
  function windowValue(kind, context, start, end) {
    const inventory = kind === "merge" ? context.complete.prs : context.complete.runs;
    const through = kind === "merge" ? context.through?.prs : context.through?.runs;
    if (!inventory || !through || end >= through.slice(0, 10) ||
        (kind !== "merge" && start < day(through, -40)))
      return { value: null, upper: null, n: null, eligible: null, covered: null, complete: false };
    let samples = [], total = 0, amount = 0, eligible = 0, covered = 0;
    let missing = !!context.sourceFailed?.[kind === "merge" ? "prs" : "runs"];
    if (kind === "merge") {
      Object.values(context.prs).forEach(pr => {
        const d = pr.merged?.slice(0, 10);
        if (!d || d < start || d > end) return;
        eligible++;
        const hours = (Date.parse(pr.merged) - Date.parse(pr.created)) / 3600000;
        if (valid(hours)) { samples.push(hours); covered++; } else missing = true;
      });
    } else {
      Object.values(context.runs).forEach(run => {
        const d = run.created?.slice(0, 10);
        if (!d || d < start || d > end) return;
        if (kind === "effort" && context.effortScope && context.effortScope !== "all") {
          const scope = context.effortScope;
          if (scope === "push" ? run.event !== "push" : run.event !== "pull_request") return;
          if (scope !== "push" && !["product", "process"].includes(run.scope)) {
            eligible++; missing = true; return;
          }
          if (scope !== "push" && run.scope !== scope) return;
        }
        eligible++;
        if (run.status !== "completed") { missing = true; return; }
        if (kind === "failure") {
          if (["success", "failure", "timed_out", "startup_failure"].includes(run.conclusion)) {
            total++; covered++; if (run.conclusion !== "success") amount++;
          } else if (["cancelled", "skipped", "neutral", "action_required", "stale"].includes(run.conclusion)) covered++;
          else missing = true;
        } else if (!run.facts) missing = true;
        else if (kind === "effort") {
          // Step spans omit setup and can differ from job execution time.
          if (!valid(run.facts.job_minutes)) missing = true;
          else { total++; amount += run.facts.job_minutes / 60; covered++; }
        } else {
          const os = context.runner && context.runner !== "all" ? run.facts.wait_by_os?.[context.runner] : null;
          const values = context.runner && context.runner !== "all" ? os?.values : run.facts.wait;
          const unknown = context.runner && context.runner !== "all" ? os?.unknown : run.facts.wait_unknown;
          if (!Array.isArray(values) || !values.every(valid) || unknown == null) { missing = true; return; }
          samples.push(...values);
          if (unknown) missing = true; else covered++;
        }
      });
    }
    const n = kind === "merge" || kind === "wait" ? samples.length : total;
    const value = !n ? null : kind === "failure" ? 100 * amount / total :
      kind === "effort" ? amount / total : median(samples);
    return { value, upper: kind === "merge" || kind === "wait" ? p90(samples) : null,
      n, eligible, covered, complete: !missing };
  }
  // Compare completed adjacent windows using baseline stratum weights.
  function stratified(kind, context, today) {
    const end = day(today, -1), split = day(today, -7), start = day(today, -14);
    const groups = [new Map(), new Map()];
    let missing = 0;
    const add = (date, group, value) => {
      if (!date || date < start || date > end) return;
      if (!group || !valid(value)) { missing++; return; }
      const map = groups[date < split ? 0 : 1];
      if (!map.has(group)) map.set(group, []);
      map.get(group).push(value);
    };
    const source = kind === "merge" ? "prs" : "runs";
    const through = context.through?.[source];
    if (!context.complete[source] || !through || through.slice(0, 10) < today || context.sourceFailed?.[source])
      return { reason: "inventory" };
    if (kind === "merge") {
      Object.values(context.prs).forEach(p => {
        if (!p.merged) return;
        const size = p.change_size;
        const lines = size && Number.isInteger(size.additions) && Number.isInteger(size.deletions)
          ? size.additions + size.deletions : null;
        add(p.merged.slice(0,10), lines === null ? null : lines <= 50 ? "0–50" : lines <= 300 ? "51–300" : "301+",
          (Date.parse(p.merged) - Date.parse(p.created)) / 3600000);
      });
    } else {
      Object.values(context.runs).forEach(r => {
        const date = r.created?.slice(0,10);
        if (!date || date < start || date > end) return;
        const scope = ["product","process"].includes(r.scope) ? r.scope : null;
        if (r.status !== "completed") { missing++; return; }
        if (kind === "effort") {
          if (context.effortScope && context.effortScope !== "all") {
            if (context.effortScope === "push" ? r.event !== "push" :
              r.event !== "pull_request" || scope !== context.effortScope) return;
          }
          add(date, scope, r.facts?.job_minutes == null ? null : r.facts.job_minutes / 60);
        } else if (kind === "failure") {
          if (["success","failure","timed_out","startup_failure"].includes(r.conclusion))
            add(date, scope, r.conclusion === "success" ? 0 : 100);
        } else {
          const os = r.facts?.wait_by_os;
          if (!os) { missing++; return; }
          Object.entries(os).forEach(([name, value]) => {
            if (context.runner && context.runner !== "all" && context.runner !== name) return;
            (value.values || []).forEach(v => add(date, scope ? scope + "/" + name : null, v));
            missing += value.unknown || 0;
          });
        }
      });
    }
    const keys = [...groups[0].keys()].filter(k => groups[1].has(k)).sort();
    if (!keys.length) return { reason: "strata", missing };
    const layers = keys.map(key => ({key, before: groups[0].get(key), after: groups[1].get(key)}));
    const n0 = layers.reduce((s,l) => s+l.before.length,0), n1 = layers.reduce((s,l) => s+l.after.length,0);
    const mean = a => a.reduce((s,v) => s+v,0)/a.length;
    const before = layers.reduce((s,l) => s+l.before.length/n0*mean(l.before),0);
    const standardized = layers.reduce((s,l) => s+l.before.length/n0*mean(l.after),0);
    const after = layers.reduce((s,l) => s+l.after.length/n1*mean(l.after),0);
    const quantile = (fraction) => {
      const weighted = layers.flatMap(l => l.after.map(v => [v,l.before.length/n0/l.after.length])).sort((a,b) => a[0]-b[0]);
      let sum = 0;
      for (const [v,w] of weighted) { sum += w; if (sum + 1e-12 >= fraction) return v; }
      return weighted.at(-1)[0];
    };
    return { layers: layers.map(l => ({key:l.key, nBefore:l.before.length, nAfter:l.after.length,
      p50:median(l.after), p90:p90(l.after), p50Before:median(l.before), p90Before:p90(l.before)})), n0,n1, before,after,standardized,
      p50:quantile(.5), p90:quantile(.9), within:standardized-before, composition:after-standardized,
      missing, excluded: groups.map((g,i) => [...g.values()].reduce((s,a) => s+a.length,0)-(i ? n1 : n0)) };
  }
  function series(kind, context, today, count = 30, mode = "rolling") {
    const all = [];
    for (let i = -count - 1; i <= -1; i++) {
      const date = day(today, i), value = windowValue(kind, context, day(date, mode === "daily" ? 0 : -6), date);
      const prev = all[all.length - 1], earlier = all[all.length - 2];
      const delta = value.complete && prev?.complete && value.value !== null && prev.value !== null ?
        prev.value - value.value : null;
      const accel = delta !== null && earlier?.complete && earlier.value !== null ?
        delta - (earlier.value - prev.value) : null;
      all.push({ date, ...value, delta, accel, daily: windowValue(kind, context, date, date) });
    }
    const rows = all.slice(-count), last = rows[rows.length - 1];
    const prior = mode === "daily" ? windowValue(kind, context, day(today, -2), day(today, -2)) :
      windowValue(kind, context, day(today, -14), day(today, -8));
    const improvement = last.complete && prior.complete && last.value !== null && prior.value !== null ?
      (kind === "failure" ? prior.value - last.value :
        prior.value > 0 ? 100 * (prior.value - last.value) / prior.value : null) : null;
    return { rows, last, prior, improvement };
  }
  // Explain only conditions observable in the published inventory.
  function mergeObservation(context, start, end) {
    const observation = windowValue("merge", context, start, end);
    const through = context.through?.prs?.slice(0, 10);
    let reason = null;
    if (!context.complete.prs || !through) reason = "inventory";
    else if (end >= through) reason = "unfinished";
    else if (context.sourceFailed?.prs) reason = "source";
    else if (observation.value === null) reason = observation.eligible > 0 ? "timestamps" : "no-prs";
    else if (!observation.complete) reason = "timestamps";
    return { ...observation, start, end, reason };
  }
  function mergeReduction(before, after) {
    if (!before.complete || !after.complete || before.value === null || after.value === null || before.value <= 0)
      return null;
    return 100 * (before.value - after.value) / before.value;
  }
  function ciTarget(runs, end, complete) {
    const ordered = Object.values(runs).filter(r => r.created && r.created.slice(0, 10) <= end &&
      r.event === "pull_request").sort((a, b) => b.created.localeCompare(a.created) || b.id - a.id);
    const chosen = [];
    let unknown = !complete;
    for (const r of ordered) {
      if (!["product", "process"].includes(r.scope)) { unknown = true; continue; }
      if (r.scope === "product") chosen.push(r);
      if (chosen.length === 20) break;
    }
    const walls = chosen.filter(r => r.status === "completed" && (r.attempt || 1) === 1 &&
      r.conclusion === "success" && valid(r.facts?.wall)).map(r => r.facts.wall);
    const costs = chosen.filter(r => valid(r.facts?.job_minutes)).map(r => r.facts.job_minutes);
    const verified = !unknown && chosen.length === 20 && walls.length === 20;
    return { chosen, n: chosen.length, success: walls.length, median: median(walls), p90: p90(walls),
      cost: median(costs), cost_n: costs.length, verified, unknown };
  }
  function effortMix(runs, start, end) {
    const mix = { product: 0, process: 0, push: 0, events: {}, unknown: 0, cancelled: 0, total: 0 };
    Object.values(runs).forEach(r => {
      if (!r.created || r.created.slice(0, 10) < start || r.created.slice(0, 10) > end) return;
      if (r.status !== "completed" || !valid(r.facts?.job_minutes)) return;
      mix.total++;
      if (r.event === "push") mix.push++;
      else if (r.event === "pull_request") mix[["product", "process"].includes(r.scope) ? r.scope : "unknown"]++;
      else {
        const event = r.event || "missingEvent";
        mix.events[event] = (mix.events[event] || 0) + 1;
      }
      if (r.conclusion === "cancelled") mix.cancelled++;
    });
    return mix;
  }
  function outcomeCounts(runs, start, end) {
    const counts = {};
    Object.values(runs).forEach(r => {
      if (!r.created || r.created.slice(0, 10) < start || r.created.slice(0, 10) > end) return;
      const key = r.status === "completed" ? r.conclusion || "missingConclusion" : r.status || "missingStatus";
      counts[key] = (counts[key] || 0) + 1;
    });
    return counts;
  }
  function versionReason(r) {
    if (r.version) return "known";
    if (r.version_status === "conflict") return "conflict";
    return ({ missingPR: "missingPR", ambiguousPR: "ambiguousPR", partial: "partialLink",
      linked: "noIssueVersion", unlinked: "noMilestone" })[r.link_status] || "unknown";
  }
  function artifactBytes(resource, run) {
    if (!resource.by_run) return null;
    const item = resource.by_run[run.id];
    if (!item) return resource.artifact_complete ? 0 : null;
    return item.sha === run.sha && valid(item.bytes) ? item.bytes : null;
  }
  // Only changes explicitly tied to the same target issue and close in time are grouped.
  function interventionGroups(events) {
    const groups = [];
    events.filter(e => e.merged && Number.isFinite(Number(e.number))).slice()
      .sort((a, b) => a.merged.localeCompare(b.merged)).forEach(e => {
        const ids = new Set(e.target_issues || []);
        const group = groups.find(g => ids.size && g.ids.some(id => ids.has(id)) &&
          Date.parse(e.merged) - Date.parse(g.first) <= 3 * 86400000);
        if (group) { group.events.push(e); group.last = e.merged; }
        else groups.push({ first: e.merged, last: e.merged, ids: [...ids], events: [e] });
      });
    return groups;
  }
  // v2 stored the aggregate check alongside individual jobs.
  function failureGroups(r) {
    if (r.status !== "completed" || !r.facts?.failed_groups) return {};
    const { "CI Success": legacy, ...groups } = r.facts.failed_groups;
    if (groups.Other) {
      groups.legacyGroup = groups.Other;
      delete groups.Other;
    }
    const gate = r.facts.gate_failures ?? legacy;
    return gate && !Object.keys(groups).length ? { gateOnly: gate } : groups;
  }
  // One bucket per final failure. Attempts and overlapping job groups cannot inflate the rate.
  function finalFailureBucket(run) {
    if (run.status !== "completed" || !["failure", "timed_out", "startup_failure"].includes(run.conclusion)) return null;
    const keys = Object.keys(failureGroups(run));
    return keys.length > 1 ? "multipleGroups" : keys[0] || "unidentified";
  }
  function failureBreakdown(context, start, end) {
    const summary = windowValue("failure", context, start, end);
    const counts = new Map();
    let failed = 0;
    for (const run of Object.values(context.runs)) {
      const date = run.created?.slice(0, 10);
      if (!date || date < start || date > end) continue;
      const key = finalFailureBucket(run);
      if (!key) continue;
      failed++;
      counts.set(key, (counts.get(key) || 0) + 1);
    }
    return { start, end, n: summary.n, failed, counts, complete: summary.complete };
  }
  function routeCategory(r) {
    if (!r.complete) return "unknown";
    if (r.scope_basis === "historical-paths") {
      if (r.before_source !== "scope_log" || !r.before || !r.sha || !r.shell_blob ||
          !Number.isInteger(r.changed_files) || r.changed_files < 1 || r.changed_files >= 300) return "unknown";
      if (r.scope === "historical") return "historical";
    } else if (r.scope_basis !== "validated-workflow-domains") return "unknown";
    else if (r.scope === "product") return "product";
    if (r.scope !== "process" || !valid(r.heavy_started) || !Array.isArray(r.missing_required)) return "unknown";
    return r.heavy_started ? "heavy" : "process";
  }
  function routingDays(runs, from, to) {
    const days = new Map();
    for (let date = from; date <= to; date = day(date, 1))
      days.set(date, { date, heavy: 0, process: 0, unknown: 0, product: 0, historical: 0, missing: 0 });
    for (const run of runs) {
      const row = days.get(run.created?.slice(0, 10));
      if (!row) continue;
      const category = routeCategory(run);
      row[category]++;
      if ((category === "heavy" || category === "process") && run.missing_required.length) row.missing++;
    }
    return Array.from(days.values(), row => {
      const n = row.heavy + row.process;
      return { ...row, n, startedRate: n ? row.heavy / n : null, missingRate: n ? row.missing / n : null };
    });
  }
  function issueValueScale(values, target, allowLog = false, unit = "") {
    const all = values.filter(Number.isFinite).concat(target === null ? [] : [target]);
    if (unit === "%" && all.every(v => v >= 0 && v <= 100))
      return { low: 0, high: 100, transform: v => v, ticks: [0, 50, 100], base: null };
    let low = Math.min(0, ...all), high = Math.max(0, ...all);
    if (low === high) high = low + 1;
    const center = median(values.filter(v => Number.isFinite(v) && v > 0));
    if (allowLog && low === 0 && center && high > center * 6) {
      const base = 10 ** Math.floor(Math.log10(center / 2));
      const transform = v => Math.log1p(v / base);
      const ceiling = transform(high), ticks = [0];
      for (let power = base; power < high; power *= 10) {
        for (const multiplier of [1, 2, 5]) {
          const v = power * multiplier;
          if (v < high && transform(v) - transform(ticks.at(-1)) >= ceiling * .12 &&
              ceiling - transform(v) >= ceiling * .12) ticks.push(v);
        }
      }
      ticks.push(high);
      return { low, high, transform, ticks, base };
    }
    const mid = unit === "件" ? Math.ceil((low + high) / 2) : (low + high) / 2;
    return { low, high, transform: v => v, ticks: [...new Set([low, mid, high])], base: null };
  }

  // Compress long periods without observations or merge events and mark the breaks.
  function issueRange(times, selection = {}) {
    const validDate = s => {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(s || "")) return null;
      const t = Date.parse(s + "T00:00:00Z");
      return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === s ? t : null;
    };
    if (selection.preset === "custom") {
      const start = validDate(selection.from), last = validDate(selection.to);
      return start !== null && last !== null && start <= last ? { start, end: last + 86400000 - 1 } : null;
    }
    const days = Number(selection.preset);
    const observed = times.filter(Number.isFinite);
    if (![7, 30, 90].includes(days) || !observed.length) return null;
    const end = Math.floor(Math.max(...observed) / 86400000) * 86400000 + 86400000 - 1;
    return { start: end - days * 86400000 + 1, end };
  }

  function issueTimeScale(times, left, right, compress = true) {
    const sorted = [...new Set(times.filter(Number.isFinite))].sort((a, b) => a - b);
    if (!sorted.length) return null;
    if (sorted.length === 1) { sorted.unshift(sorted[0] - 43200000); sorted.push(sorted.at(-1) + 43200000); }
    const dayMs = 86400000, segments = [];
    let total = 0;
    for (let i = 1; i < sorted.length; i++) {
      const start = sorted[i - 1], end = sorted[i], duration = end - start;
      const length = compress && duration > 14 * dayMs ? 7 * dayMs : duration;
      segments.push({ start, end, offset: total, length, compressed: length !== duration });
      total += length;
    }
    const position = time => {
      const segment = segments.find(s => time <= s.end) || segments.at(-1);
      const offset = segment.offset + segment.length * (time - segment.start) / (segment.end - segment.start);
      return left + (right - left) * offset / total;
    };
    const breaks = segments.filter(s => s.compressed).map(s => ({
      x: left + (right - left) * (s.offset + s.length / 2) / total, start: s.start, end: s.end
    }));
    return { position, breaks, start: sorted[0], end: sorted.at(-1) };
  }

  // Place merge labels in separate lanes while keeping each stem at its timestamp.
  function issueFlags(changes, start, end, left, right, position = null) {
    if (!(end > start)) return [];
    const lanes = [];
    return changes.filter(e => Number.isFinite(Date.parse(e.merged)))
      .sort((a, b) => Date.parse(a.merged) - Date.parse(b.merged) || a.number - b.number)
      .map(event => {
        const x = position ? position(Date.parse(event.merged)) : left + (right - left) * (Date.parse(event.merged) - start) / (end - start);
        const labelWidth = 20 + String(event.number).length * 9;
        const forward = x + labelWidth <= right;
        const labelLeft = forward ? x : Math.max(left, x - labelWidth);
        let lane = lanes.findIndex(ranges => ranges.every(([a, b]) => labelLeft >= b + 4 || labelLeft + labelWidth <= a - 4));
        if (lane < 0) { lane = lanes.length; lanes.push([]); }
        lanes[lane].push([labelLeft, labelLeft + labelWidth]);
        return { event, x, lane, forward, labelX: x + (forward ? 9 : -9) };
      }).filter(flag => flag.x >= left && flag.x <= right);
  }

  // Each point represents an observed run or a daily aggregate of eligible runs.
  function issueSeries(kind, context, streams, history = null) {
    const evidence = streams.interventions?.data?.issue_evidence || {};
    const points = [];
    const add = (date, value, href, n = 1) => {
      if (date && Number.isFinite(value)) points.push({ date, value, href, n });
    };
    const runUrl = id => "https://github.com/alopex-db/alopex/actions/runs/" + Number(id);
    const archive = history?.schema === "flow-issue-history-v1" && Array.isArray(history.records)
      ? history.records.filter(r => r.method === "github-actions-v1" && Number.isSafeInteger(r.run)
        && Number.isSafeInteger(r.attempt) && Number.isFinite(Date.parse(r.date))) : [];
    if (kind === "scan" || kind === "read-write") {
      const rows = new Map();
      for (const r of history?.schema === "flow-issue-history-v1" ? history.performance || [] : []) {
        if (/^[0-9]+-[0-9]+$/.test(r.run) && Number.isFinite(Date.parse(r.date))) rows.set(r.run, r);
      }
      for (const r of evidence.performance?.records || []) rows.set(r.run, r);
      const keys = kind === "scan" ? ["scan_overhead_ms"] : ["read_overhead_pct", "write_overhead_pct"];
      return keys.map(key => ({ name: key, points: [...rows.values()].filter(r => Number.isFinite(r.metrics?.[key]))
        .map(r => ({ date: r.date, value: r.metrics[key], href: runUrl(r.run.split("-")[0]), n: 1 }))
        .sort((a, b) => a.date.localeCompare(b.date)) }));
    }
    if (kind === "route-heavy" || kind === "route-required") {
      const runs = new Map();
      archive.filter(r => r.kind === "route" && typeof r.heavy === "boolean" && typeof r.required === "boolean")
        .sort((a, b) => a.attempt - b.attempt)
        .forEach(r => runs.set(r.run, { date: r.date, heavy: r.heavy, required: r.required }));
      Object.values(streams.routing?.data?.runs || {}).filter(r =>
        r.created && ["process", "heavy"].includes(routeCategory(r))).forEach(r =>
        runs.set(r.id, { date: r.created, heavy: routeCategory(r) === "heavy", required: !r.missing_required.length }));
      const days = new Map();
      for (const r of runs.values()) {
        const date = r.date.slice(0, 10);
        const d = days.get(date) || { n: 0, heavy: 0, required: 0 };
        d.n++; d.heavy += Number(r.heavy); d.required += Number(r.required);
        days.set(date, d);
      }
      for (const [date, d] of days) add(date, 100 * (kind === "route-heavy" ? d.heavy : d.required) / d.n, null, d.n);
    } else {
      const runs = new Map();
      archive.filter(r => r.kind === kind && kind !== "qualification" && Number.isFinite(r.value)).sort((a, b) => a.attempt - b.attempt)
        .forEach(r => runs.set(r.run, { date: r.date, value: r.value }));
      const record = (id, date, value) => { if (Number.isFinite(value)) runs.set(id, { date, value }); };
      if (kind === "release-gates") {
        Object.values(evidence.release?.runs || {}).filter(r => r.verified && valid(r.direct_gates))
          .forEach(r => record(r.id, r.date, r.direct_gates));
      } else if (kind === "qualification" || kind === "release-source") {
        const rows = evidence[kind === "qualification" ? "qualification" : "release"]?.runs || {};
        Object.values(rows).filter(r => r.verified && r.required > 0 && (kind !== "qualification" || r.measure === "ci-success"))
          .forEach(r => record(r.id, r.date, 100 * r.success / r.required));
      } else if (kind === "product-jobs") {
        Object.values(context?.runs || {}).filter(r => r.event === "pull_request" && r.scope === "product"
          && r.status === "completed").forEach(r => {
          if (valid(r.facts?.job_minutes)) record(r.id, r.created, r.facts.job_minutes);
        });
      }
      for (const [id, r] of runs) add(r.date, r.value, runUrl(id));
    }
    return [{ name: "", points: points.sort((a, b) => a.date.localeCompare(b.date)) }];
  }
  function issueComparison(points, changes, kind, target, now = Date.now()) {
    const times = changes.map(c => Date.parse(c.merged)).filter(Number.isFinite);
    if (!times.length) return null;
    const boundary = Math.min(...times), span = 7 * 86400000;
    const validPoints = points.filter(p => Number.isFinite(p.value) && Number.isFinite(Date.parse(p.date)));
    const before = validPoints.filter(p => Date.parse(p.date) >= boundary - span && Date.parse(p.date) < boundary);
    const after = validPoints.filter(p => Date.parse(p.date) >= boundary && Date.parse(p.date) < boundary + span);
    const rate = ["qualification", "release-source", "route-heavy", "route-required"].includes(kind);
    const aggregate = rows => {
      if (!rows.length) return null;
      if (!rate) return median(rows.map(p => p.value));
      const n = rows.reduce((sum, p) => sum + (p.n || 1), 0);
      return rows.reduce((sum, p) => sum + p.value * (p.n || 1), 0) / n;
    };
    const low = !["qualification", "release-source", "route-required"].includes(kind);
    const goal = typeof target === "string" && /^\d+(?:\.\d+)?(?:%| 件)$/.test(target) ? parseFloat(target) : null;
    const a = aggregate(before), b = aggregate(after);
    const partial = now < boundary + span;
    const sufficient = before.length >= 3 && after.length >= 3 && !partial;
    return { boundary, start: boundary - span, end: boundary + span, before: a, after: b,
      nBefore: before.length, nAfter: after.length, sufficient, partial, minimum: 3, goal,
      rate, low, change: sufficient ? (rate ? b - a : a !== 0 ? 100 * (b - a) / Math.abs(a) : null) : null,
      improved: sufficient && a !== b ? (low ? b < a : b > a) : null,
      achieved: sufficient && goal !== null ? (low ? b <= goal : b >= goal) : null };
  }
  function usageCalendarRange(days, now = Date.now()) {
    if (![1, 7, 30, 90].includes(days) || !Number.isFinite(now)) return null;
    const today = Math.floor(now / 86400000) * 86400000;
    const first = today - (days - 1) * 86400000;
    return {
      start: new Date(first).toISOString().slice(0, 10),
      end: new Date(today).toISOString().slice(0, 10),
      firstMs: first,
      todayMs: today
    };
  }
  // Daily source buckets use UTC dates. Include the current, possibly partial,
  // UTC day; never substitute the last N observed days for a calendar window.
  function usageCalendarDays(rows, days, now = Date.now()) {
    const range = usageCalendarRange(days, now);
    if (!range) return [];
    return (Array.isArray(rows) ? rows : []).filter(row => {
      const at = Date.parse(row?.date + "T00:00:00Z");
      return Number.isFinite(at) && at >= range.firstMs && at <= range.todayMs && valid(row.work);
    }).sort((a, b) => a.date.localeCompare(b.date));
  }
  // Aggregate T3 accumulated usage API-equivalent USD estimates over a UTC calendar window.
  // Models without known unit rates are excluded from USD totals and reported as unpricedRatio.
  function t3CostSummary(snapshot, days, now = Date.now()) {
    if (!snapshot || snapshot.schema !== "flow-t3-usage-v1" || !Array.isArray(snapshot.daily)) return null;
    const range = usageCalendarRange(days, now);
    if (!range) return null;
    const rows = snapshot.daily.filter(row => {
      const at = Date.parse(row?.date + "T00:00:00Z");
      return Number.isFinite(at) && at >= range.firstMs && at <= range.todayMs;
    }).sort((a, b) => a.date.localeCompare(b.date));
    let usd = 0, inputUsd = 0, outputUsd = 0, cacheReadUsd = 0, cacheWriteUsd = 0;
    let pricedTokens = 0, unpricedTokens = 0, pricedTurns = 0, unpricedTurns = 0, workTokens = 0;
    const providers = {}, unpricedModels = {};
    for (const row of rows) {
      if (valid(row.api_estimate_usd)) usd += row.api_estimate_usd;
      if (valid(row.input_usd)) inputUsd += row.input_usd;
      if (valid(row.output_usd)) outputUsd += row.output_usd;
      if (valid(row.cache_read_usd)) cacheReadUsd += row.cache_read_usd;
      if (valid(row.cache_write_usd)) cacheWriteUsd += row.cache_write_usd;
      if (valid(row.priced_tokens)) pricedTokens += row.priced_tokens;
      if (valid(row.unpriced_tokens)) unpricedTokens += row.unpriced_tokens;
      if (valid(row.priced_turns)) pricedTurns += row.priced_turns;
      if (valid(row.unpriced_turns)) unpricedTurns += row.unpriced_turns;
      if (valid(row.work_tokens)) workTokens += row.work_tokens;
      for (const [prov, info] of Object.entries(row.providers || {})) {
        const entry = providers[prov] || (providers[prov] = {
          usd: 0, pricedTokens: 0, unpricedTokens: 0, workTokens: 0, pricedTurns: 0, unpricedTurns: 0
        });
        if (valid(info?.api_estimate_usd)) entry.usd += info.api_estimate_usd;
        if (valid(info?.priced_tokens)) entry.pricedTokens += info.priced_tokens;
        if (valid(info?.unpriced_tokens)) entry.unpricedTokens += info.unpriced_tokens;
        if (valid(info?.work_tokens)) entry.workTokens += info.work_tokens;
        if (valid(info?.priced_turns)) entry.pricedTurns += info.priced_turns;
        if (valid(info?.unpriced_turns)) entry.unpricedTurns += info.unpriced_turns;
        entry.turns = entry.pricedTurns + entry.unpricedTurns;
      }
      for (const [model, count] of Object.entries(row.unpriced_models || {})) {
        if (valid(count) && count > 0) unpricedModels[model] = (unpricedModels[model] || 0) + count;
      }
    }
    const totalTokens = pricedTokens + unpricedTokens;
    const unpricedRatio = totalTokens > 0 ? unpricedTokens / totalTokens : 0;
    const providerSessionCounts = snapshot.session_counts_as_of === range.end &&
      snapshot.provider_session_counts?.[String(days)] && typeof snapshot.provider_session_counts[String(days)] === "object"
      ? snapshot.provider_session_counts[String(days)] : null;
    return {
      usd, currency: snapshot.currency || "USD", costBasis: snapshot.cost_basis || "api_estimate",
      tokenTypeUsd: { input: inputUsd, output: outputUsd, cacheRead: cacheReadUsd, cacheWrite: cacheWriteUsd },
      pricedTokens, unpricedTokens, totalTokens, workTokens, unpricedRatio, pricedTurns, unpricedTurns,
      providers, unpricedModels, daily: rows, observedDays: rows.length,
      providerSessionCounts,
      rangeStart: range.start, rangeEnd: range.end,
      sourceUpdatedAt: snapshot.source_updated_at || null,
      pricingUpdatedAt: snapshot.pricing_updated_at || null
    };
  }
  // Keep the published total authoritative. Unattributed amounts stay separate.
  function usageComposition(days, providers, period, now = Date.now()) {
    const totals = {}, byDate = new Map(days.map(d => [d.date, {}]));
    for (const [key, info] of Object.entries(providers || {})) {
      for (const row of usageCalendarDays(info.daily, period, now)) {
        if (!byDate.has(row.date)) continue;
        byDate.get(row.date)[key] = row.work;
        totals[key] = (totals[key] || 0) + row.work;
      }
    }
    const points = days.map(d => {
      const parts = byDate.get(d.date), sum = Object.values(parts).reduce((a,b) => a+b, 0);
      return { date: d.date, parts, remainder: d.work - sum };
    });
    const reconciled = points.every(p => p.remainder >= 0);
    return { points: reconciled ? points : [], totals: reconciled ? totals : {}, reconciled };
  }
  // Explicit attempt measurements take precedence. A commit total cannot be
  // assigned to multiple attempts without an attempt-level allocation.
  function workAttemptUsage(records, commits) {
    const {linked: links, conflicted} = workTokenLinks(records, commits);
    return records.map(record => {
      if (valid(record.tokens)) return { record, tokens: record.tokens, source: "attempt" };
      const attempts = records.filter(r => r.work_id === record.work_id);
      const matches = links.filter(l => l.record === record);
      if (attempts.length === 1 && matches.length && !conflicted.includes(record))
        return { record, tokens: matches.reduce((sum, m) => sum + m.work, 0), source: "commit" };
      return { record, tokens: null, source: "missing" };
    });
  }
  function workRecordMatchesCommit(record, commit) {
    if (commit.sha) {
      if (record.sha === commit.sha || record.merge_sha === commit.sha) return true;
      if (Array.isArray(record.commit_shas) && record.commit_shas.includes(commit.sha)) return true;
    }
    return Number.isInteger(commit.pr) && record.pr === commit.pr;
  }
  function workTokenLinks(records, commits) {
    const linked = [], unmatched = [], conflicted = [];
    const repository = value => value === "alopex" || !value ? "alopex-db/alopex" : value;
    const seen = new Map();
    for (const commit of commits || []) {
      if (commit.tier !== "confirmed" || !valid(commit.work) || !commit.sha) {
        unmatched.push("repository_or_tier"); continue;
      }
      const identity = repository(commit.repo) + ":" + commit.sha;
      const previous = seen.get(identity);
      if (previous) {
        if (previous.work !== commit.work || previous.pr !== commit.pr) {
          records.filter(r => repository(r.repository) === repository(commit.repo) &&
            (workRecordMatchesCommit(r, previous) || workRecordMatchesCommit(r, commit)))
            .forEach(r => { if (!conflicted.includes(r)) conflicted.push(r); });
          const index = linked.findIndex(l => l.identity === identity);
          if (index >= 0) linked.splice(index, 1);
          unmatched.push("conflicting_observation");
        }
        continue;
      }
      seen.set(identity, { ...commit });
      const candidates = records.filter(r => repository(r.repository) === repository(commit.repo) && workRecordMatchesCommit(r, commit));
      if (candidates.length !== 1) { unmatched.push(candidates.length ? "ambiguous" : "no_work_record"); continue; }
      linked.push({ work_id: candidates[0].work_id, record: candidates[0], identity, sha: commit.sha, work: commit.work });
    }
    return { linked, unmatched, conflicted };
  }
  // Presentation precision never changes the underlying observation.
  function compactNumber(value, locale = "en", unit = "") {
    if (!valid(value)) return "—";
    if (value > 0 && value < .01) return "<0.01" + (unit ? " " + unit : "");
    const options = value >= 1000 ? { notation: "compact", maximumSignificantDigits: 3 }
      : { maximumFractionDigits: value < 1 ? 2 : 1 };
    const text = new Intl.NumberFormat("en-US", options).format(value);
    return text + (unit ? " " + unit : "");
  }
  function workPeriod(evidence, days, now = Date.now()) {
    const range = usageCalendarRange(days, now);
    const inRange = value => {
      const at = Date.parse(value);
      return range && Number.isFinite(at) && at >= range.firstMs && at < range.todayMs + 86400000;
    };
    const records = (evidence?.records || []).filter(r => inRange(evidence?.history?.[String(r.pr)]?.created_at || r.started_at));
    const history = Object.values(evidence?.history || {}).filter(r => inRange(r.created_at));
    const latest = new Map();
    for (const record of records) {
      const key = [record.repository || "alopex-db/alopex", record.work_id].join("|");
      const previous = latest.get(key);
      if (!previous || Date.parse(record.started_at) > Date.parse(previous.started_at)) latest.set(key, record);
    }
    const outcomes = [...latest.values()];
    return { range, records, observed: history.length, recorded: new Set(records.map(r => r.pr)).size,
      accepted: outcomes.filter(r => r.acceptance_result === "accepted").length,
      pending: outcomes.filter(r => r.acceptance_result === "pending").length,
      rejected: outcomes.filter(r => r.acceptance_result === "rejected").length };
  }
  return { compactNumber, workPeriod, usageCalendarRange, usageCalendarDays, t3CostSummary, usageComposition, workTokenLinks, workAttemptUsage, stratified, issueComparison, issueRange, issueValueScale, issueTimeScale, issueFlags, issueSeries, restoreEvidence, finalFailureBucket, failureBreakdown, definitions, filename, legacyEnvelope, routingDays, versionReason, outcomeCounts, artifactBytes, failureGroups, routeCategory, day, valid, median, p90, envelope, tokenData, tokenChart, tokenEvidence, tokenOutputDays, tokenOutputEvidence, tokenInterventionComparison, tokenWindowPace, tokenAssignedWork, tokenRepository, tokenIssueRows, tokenCommits, join, windowValue, series, mergeObservation, mergeReduction, ciTarget, effortMix, interventionGroups };
});


