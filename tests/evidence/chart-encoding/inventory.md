# グラフ棚卸し

| 画面・描画経路 | グラフ | 系列 | 適用 |
|---|---|---|---|
| 施策比較 issueChart | #965 製品 PR job 実行時間 | 1 | run 点のみ、min / run、旗を維持 |
| 施策比較 issueChart | 候補統合 CI Success | 1 | run 点のみ、単位・観測単位を表示 |
| 施策比較 issueChart | 工程専用 push の重い job・必須検証 | 各1 | 日次集計の点、単位・日を表示 |
| 施策比較 issueChart | Approved source、release gate、scan | 各1 | run 点のみ、重複凡例を除去 |
| 施策比較 issueChart | Read / Write overhead | 2 | run 点のみ、系列凡例を維持 |
| 開発フロー概要 drawMetric | マージ時間、CI 時間、待機、失敗率 | 1〜2 | 7日移動または日次集計線、集計窓を表示 |
| 開発フロー slices | バージョン、ラベル、CI 条件 | 1〜複数 | 日次集計線、単位と期間を見出しへ |
| 開発フロー spark | 履歴スナップショット | 1 | 日次履歴 |
| 開発フロー CI target | 直近20実行の中央値・P90 | 2 | 集計線、閾値を維持 |
| 静的 flow_improvement / outcome_grid | 日次指標・比較 | 1〜複数 | 日次集計線、単位と観測単位を表示 |
| 静的 development_flow | 期間別系列 | 1〜複数 | バケット集計線 |

検索対象は docs/assets/javascripts と scripts の SVG・polyline 描画箇所。代表実表示は before/after の1280px・375px画像。公開値は取得時点で変動する。
