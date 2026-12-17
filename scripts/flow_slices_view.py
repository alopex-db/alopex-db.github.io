"""Accessible shell for the cohort explorer."""
import html
import json

try:
    from .flow_improvement_rate import copy
except ImportError:
    from flow_improvement_rate import copy

SCHEMA = "flow-slices-v1"


def overview_controls():
    return ('<div class="flow-overview-filters" hidden><label>' + copy("Version", "対象版") +
            '<select data-overview-version></select></label><label>' + copy("Issue label", "Issue ラベル") +
            '<select data-overview-label></select></label><label>' + copy("Condition", "実行条件") +
            '<select data-overview-dimension></select></label><label data-overview-value-wrap>' +
            copy("Condition value", "条件の値") + '<select data-overview-value></select></label>'
            '<a href="#cohort-comparison">' + copy("Compare cohorts", "内訳を比較") + '</a></div>'
            '<div class="flow-overview-filtered" hidden></div>')


def render(context):
    if not context or context.get("schema") != SCHEMA:
        return ('<section class="flow-slices" id="cohort-comparison"><h2>' +
                copy("Cohort comparison", "比較の内訳") + '</h2><p>' +
                copy("Cohort collection pending", "版・分類の収集待ち") + '</p></section>')
    # Script data must not terminate the element, even if an Issue label contains HTML.
    payload = json.dumps(context, ensure_ascii=True, separators=(",", ":")).replace("<", "\\u003c")
    stamp = html.escape(context.get("observed_at") or "—")
    out = ['<section class="flow-slices" id="cohort-comparison"><h2>' +
           copy("Cohort comparison", "比較の内訳") + '</h2>',
           '<p class="flow-slice-stamp">' + copy("Observed", "観測") + ' · ' + stamp + '</p>',
           '<div class="flow-slice-controls" hidden>',
           '<div class="flow-slice-tabs" role="group" aria-label="Comparison view">']
    for key, en, ja in (("all", "Overall", "全体"), ("version", "Versions", "版別"),
                        ("label", "Issue labels", "Issue 分類"),
                        ("condition", "Execution conditions", "工程・CI 条件")):
        out.append(f'<button type="button" data-slice-mode="{key}" aria-pressed="false">' +
                   copy(en, ja) + '</button>')
    out.append('</div><label>' + copy("Metric", "指標") +
               '<select data-slice-metric></select></label>'
               '<label data-slice-filter-wrap>' + copy("Filter", "絞り込み") +
               '<select data-slice-filter></select></label></div>'
               '<div class="flow-slice-result" aria-live="polite"></div>'
               '<script type="application/json" class="flow-slice-data">' + payload + '</script>')
    versions = {}
    for issue in (context.get("issues") or {}).values():
        version = issue.get("version") or "unknown"
        versions[version] = versions.get(version, 0) + 1
    if versions:
        out.append('<noscript><table><thead><tr><th>' + copy("Target version", "対象版") +
                   '</th><th>' + copy("Observed issues", "観測 Issue 数") + '</th></tr></thead><tbody>')
        for version, n in sorted(versions.items()):
            out.append('<tr><td>' + html.escape(version) + f'</td><td>{n}</td></tr>')
        out.append('</tbody></table></noscript>')
    out.append('</section>')
    return "".join(out)


def work_queue(context):
    """Show release gates and review states as separate, source-linked decisions."""
    if not context or context.get("schema") != SCHEMA:
        return ""
    repo = "https://github.com/alopex-db/alopex"
    issues = context.get("issues") or {}
    prs = [r for r in (context.get("prs") or {}).values() if r.get("state") == "open"]
    states = {"requested_first": ("First review requested", "初回レビュー依頼"),
              "requested_again": ("Review requested again", "再レビュー依頼"),
              "changes_requested": ("Changes requested", "変更要求あり"),
              "unrequested": ("No active request", "依頼なし"),
              "draft": ("Draft", "下書き"), "unknown": ("Unknown", "不明")}
    out = ['<section id="next-release-work" class="flow-slice-work"><h3>' +
           copy("Work to inspect", "次に確認する作業") + '</h3>']
    for gate in context.get("gates", []):
        n = int(gate["tracker"])
        out.append('<div class="flow-gate"><h4>v' + html.escape(gate["version"]) +
                   f' · <a href="{repo}/issues/{n}">#{n}</a> · ' +
                   copy("Release gate", "公開前の必須条件") + '</h4>')
        if not gate.get("verified"):
            out.append('<p>' + copy("Gate evidence requires review", "必須条件の根拠を再確認") + '</p></div>')
            continue
        groups = {"open": [], "closed": [], "unknown": []}
        for number in gate.get("required", []):
            state = (issues.get(str(number)) or {}).get("state")
            groups[state if state in groups else "unknown"].append(number)
        for state, numbers in groups.items():
            name = {"open": ("Open", "未完了"), "closed": ("Closed", "終了"),
                    "unknown": ("Unknown", "不明")}[state]
            if numbers:
                out.append('<details><summary>' + copy(*name) + f' · {len(numbers)}</summary><p>' +
                           ' · '.join(f'<a href="{repo}/issues/{int(i)}">#{int(i)}</a>' for i in numbers) +
                           '</p></details>')
        out.append('<small>' + copy("Closed status does not verify acceptance.", "終了状態の受入証跡は各 Issue で確認。") +
                   '</small></div>')
    if prs:
        by_version = {}
        for pr in prs:
            v = pr.get("version") or ("conflict" if pr.get("version_status") == "conflict" else "unknown")
            state = (pr.get("review") or {}).get("state", "unknown")
            by_version.setdefault(v, {}).setdefault(state if state in states else "unknown", []).append(pr)
        out.append('<h4>' + copy("Open PR review states", "未完了 PR のレビュー状態") + '</h4>')
        for version, groups in sorted(by_version.items()):
            label = (copy("Conflicting versions", "版競合") if version == "conflict" else
                     copy("Unknown version", "対象版不明") if version == "unknown" else "v" + html.escape(version))
            out.append('<details class="flow-review-slice"><summary>' + label +
                       f' · {sum(map(len, groups.values()))}</summary>')
            for state, (en, ja) in states.items():
                if state not in groups:
                    continue
                out.append('<details><summary>' + copy(en, ja) + f' · {len(groups[state])}</summary><p>')
                for pr in groups[state]:
                    n = int(pr["number"])
                    at = (pr.get("review") or {}).get("requested_at")
                    out.append(f'<a href="{repo}/pull/{n}">#{n}</a>' +
                               (' · ' + html.escape(at[:10]) if at else '') + '  ')
                out.append('</p></details>')
            out.append('</details>')
    if not (context.get("complete") or {}).get("prs"):
        out.append('<small>' + copy("PR inventory incomplete", "PR の取得不足") + '</small>')
    out.append('</section>')
    return "".join(out)
