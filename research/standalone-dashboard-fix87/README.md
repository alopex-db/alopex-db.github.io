# Standalone dashboard screen (fix87) — screenshot evidence

`/development/flow/` is a dashboard, not a documentation page. It now renders as its own screen
(`docs/overrides/flow-dashboard.html` does not extend the MkDocs/Material base template) instead of inside the
documentation header, sidebar and article frame.

All images are real Chromium renders (Playwright 1.56.1, `locale=ja-JP`) of
`/development/flow/?lang=ja&view=tokens` unless the name says otherwise.

| File | What it shows |
|---|---|
| `before-1280-fold.png`, `before-375-fold.png` | Live page before the change. 29.8M sits at y=353 (1280px) and y=487 (375px), under the doc header and nested frames. |
| `after-tokens-dark-1280-fold.png`, `after-tokens-dark-375-fold.png` | After, dark. 29.8M top is y=23 at both widths. No header, sidebar or article frame. |
| `after-tokens-light-1280-fold.png`, `after-tokens-light-375-fold.png` | After, light. |
| `after-tokens-dark-1280-full.png`, `after-tokens-dark-375-full.png` | Full-page captures of the tokens view. |
| `after-tab-cost-*.png`, `after-tab-limits-*.png` | Cost and Limits tabs at 1280px and 375px. |
| `before-overview-1280-fold.png`, `after-overview-dark-1280-fold.png` | Overview before and after. Per-section acquisition times are gone. |

Measured by `tests/development_flow_browser.cjs` (run in CI): value top <= 48px, no `header`/`aside`/`[class*='md-']`
elements, no visible text above the value, one usage period control, provider row middle gap <= 60% of the row width,
and no per-section freshness text in the overview.

Captured from a one-off local `mkdocs build`; no resident preview was started.
