# ダッシュボード修正の実表示レビュー

2026-12-21 JST。独立 clone の一時プレビューで公開スナップショットを取得。1280×800 と 375×812 で確認。配信後の確認はマージ後に必要。プレビューは停止済み。

| 欠陥 | 修正と確認 | 証拠 |
|---|---|---|
| 1 未完了期間 | #1014 は各 n=3 でも暫定・判定保留 | desktop-1014.png、mobile-1014.png |
| 2 鮮度 | 生成時刻、日別期間、当日途中を表示 | desktop-kpi.png、mobile-kpi.png |
| 3 ゴール | #965 と #76 の非数値目標は未設定・判定保留 | desktop-965.png、mobile-965.png、desktop-76.png、mobile-76.png |
| 4 KPI | ターン単位・計測率、残差割合を表示 | desktop-kpi.png、mobile-kpi.png |
| 5 改行 | 375px の数値を折り返さず表示。文書幅 375px を確認 | mobile-kpi.png |
| 6 操作 | Issue 限定と比較値固定を表示。375px の 7日操作でボタン位置は前後とも約349px | mobile-1014.png |
| 7 軸 | 率の 0/50/100、件数整数、線形・対数の明示 | desktop-1014.png、desktop-965.png |
| 8 閾値 | 前後各3観測以上かつ期間完了を明示 | desktop-1014.png、desktop-76.png |
| 9 低優先 | 棒を幅いっぱいに配置し凡例を常時表示。旗の段違い、PC の中間目盛、負のゼロを修正 | desktop-kpi.png、desktop-965.png、desktop-76.png |

画像は本ディレクトリにある。公開データは取得時点で変動する。指標の元データと目標定義は変更していない。変更した判定は未完了期間の確定表示を抑える。

二層の証拠は review.json、checker 結果は checker-result.json。checker は証拠欄と ID 一致を確認する。視認性は実画面を確認した。標識検索は development-process の4件と表示を照合した。

全体設計では担当が鮮度、対象漏れ、操作範囲と画面幅を確認する。要素設計では担当が比較、ゴール、保留、目盛と数値の読みやすさを確認する。

検証結果 · Python unittest 133件成功、Node 38件成功、Playwright 1280/390/375px 成功。初回の 375px 追加で既存の390px向け行数条件が失敗したため、元の適用幅を維持して再実行した。

## マージ時間カードの追加レビュー

対象は [開発フロー概要](https://alopex-db.github.io/development/flow/?lang=ja) の「PR 作成からマージまで」。修正前は公開サイト、修正後は独立 clone の一時プレビューで確認した。1280×800 と 375×1100 の実表示を以下に保存した。

| 幅 | 修正前 | 修正後 |
|---|---|---|
| 1280 | merge-before-1280.png | merge-after-1280.png |
| 375 | merge-before-375.png | merge-after-375.png |

公開 interventions-2.json に merge の declared 対象が無かったため、施策未指定を明示し、隣接期間の比較を表示した。施策が指定された場合は関連 PR の前後14日を使用する。観測が不完全な場合は確定した短縮率を表示しない。

review.json の elements.merge_card.verification は公開 prs-1.json を別途取得し、作成・マージ時刻の差を時間換算して中央値、90パーセンタイル、件数を再計算した記録。短縮率は (前 P50 − 後 P50) / 前 P50 × 100。画面の小数1桁表示と照合した。欠測と施策指定時の表示はブラウザー試験の入力を切り替えて確認する。

二層チェックでは全体設計の質問・配置・操作範囲を dashboard.merge_card、要素設計の値・比較・欠測・主従・実表示を elements.merge_card に記録した。再実行は python scripts/check_dashboard_review.py tests/evidence/dashboard-review/review.json。担当者が現在値、比較件数、方向、欠測理由と主図の優先度を提示前に確認する。
