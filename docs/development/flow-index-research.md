# 開発フロー指標の研究記録

2026-12-22。研究の親は [#66](https://github.com/alopex-db/alopex-db.github.io/issues/66)。表示値は観測の記述で、介入の因果効果を示さない。

## 概要4指標の構成分解

UTC 12/07–13 と 12/14–20 の公開スナップショット。平均の分解は基準期の層比率を固定する。表の数値は順に各指標の単位で、失敗率の差は pp。

| 指標 | 前 / 後 n | 前 → 後平均 | 後の標準化平均 | 層内変化 | 構成変化 |
|---|---:|---:|---:|---:|---:|
| merge_hours_by_change_size | 22 / 77 | 21.161 → 19.973 | 17.440 | -3.721 | 2.533 |
| effort_hours_per_run_by_scope | 99 / 302 | 2.795 → 6.207 | 6.090 | 3.295 | 0.117 |
| failure_percent_by_scope | 77 / 211 | 11.688 → 18.483 | 18.658 | 6.970 | -0.175 |
| wait_minutes_by_scope_os | 248 / 605 | 10.586 → 185.864 | 183.124 | 172.539 | 2.740 |

PR は追加＋削除行 0–50、51–300、301以上で分けた。文書・生成物を含む近似で、99件中1件はファイル一覧が途中。CI は product / process / unknown、待機はさらに OS 別。未知層は既知層へ配賦しない。待機はジョブ観測をプールするため実行単位の重みと異なる。取消・不明の待機は含まれない。失敗率は対象完了実行の二値平均で、取消を除く。中央値の分解はこの表からは得られない。

各層の前後平均を m0,m1、比率を w0,w1 とする。層内変化は Σw0(m1−m0)、構成変化は Σ(w1−w0)m1。共通層のない観測は別掲する。PR の中央値は 1.629→9.456 h、平均は逆方向。層内の変化は一様でなく、厳密なシンプソン逆転とは断定しない。

## 再現

研究用の固定観測と標準ライブラリの計算を `research/flow-index` に保存した。リポジトリ直下で `python research/flow-index/analyze.py` と `python -m unittest discover -s tests -p test_flow_index_research.py` を実行する。元の公開データは [収集スナップショット](https://github.com/alopex-db/alopex-db.github.io/tree/development-flow-data/live/v2) と [製品 PR](https://github.com/alopex-db/alopex/pulls) に由来する。固定観測は更新後のライブ値とは一致し得ない。

## 研究上の限界

品質・リリース到達・実費の因果リンクは不足している。変更規模と品質を結合し、追跡期間を揃えるまで成果改善を確定しない。目標値は未決定。層別は解釈できる固定層を優先し、クラスタは安定性と解釈を検証できるまで採用しない。

## 指標別研究

- [PRマージ時間](https://github.com/alopex-db/alopex-db.github.io/issues/67) · 先行
- [CIジョブ合計時間](https://github.com/alopex-db/alopex-db.github.io/issues/68) · 診断用
- [Build開始遅延](https://github.com/alopex-db/alopex-db.github.io/issues/69) · 診断用
- [CI失敗率](https://github.com/alopex-db/alopex-db.github.io/issues/70) · ガードレール
- [トークン計測総量](https://github.com/alopex-db/alopex-db.github.io/issues/71) · 診断用
- [トークンのIssue割り付け量](https://github.com/alopex-db/alopex-db.github.io/issues/72) · 診断用
- [作業種別への割り付け量](https://github.com/alopex-db/alopex-db.github.io/issues/73) · 診断用
- [未帰属残差](https://github.com/alopex-db/alopex-db.github.io/issues/74) · ガードレール
- [トークン割り付け率](https://github.com/alopex-db/alopex-db.github.io/issues/75) · ガードレール
- [計測カバー率](https://github.com/alopex-db/alopex-db.github.io/issues/76) · ガードレール
- [着地Issue数](https://github.com/alopex-db/alopex-db.github.io/issues/77) · 先行指標
- [着地コミット数](https://github.com/alopex-db/alopex-db.github.io/issues/78) · 診断用
- [提供元別作業量](https://github.com/alopex-db/alopex-db.github.io/issues/79) · 診断用
- [トークン当たり着地](https://github.com/alopex-db/alopex-db.github.io/issues/80) · 先行指標
- [レビュー待ち](https://github.com/alopex-db/alopex-db.github.io/issues/81) · 診断用
- [main更新の検証経路](https://github.com/alopex-db/alopex-db.github.io/issues/82) · ガードレール
- [CI再実行回数](https://github.com/alopex-db/alopex-db.github.io/issues/83) · 診断用
- [CI検証範囲](https://github.com/alopex-db/alopex-db.github.io/issues/84) · ガードレール
- [CIキャッシュ容量](https://github.com/alopex-db/alopex-db.github.io/issues/85) · 診断用
- [CI成果物容量](https://github.com/alopex-db/alopex-db.github.io/issues/86) · 診断用
- [依存パッケージ数](https://github.com/alopex-db/alopex-db.github.io/issues/87) · 診断用
- [複数版の依存名数](https://github.com/alopex-db/alopex-db.github.io/issues/88) · 診断用
- [依存例外数](https://github.com/alopex-db/alopex-db.github.io/issues/89) · ガードレール
- [CI初回成功までの時間](https://github.com/alopex-db/alopex-db.github.io/issues/90) · 先行
- [CI実行あたりジョブ時間の中央値](https://github.com/alopex-db/alopex-db.github.io/issues/91) · 診断用
- [対応するCI実行の前後差](https://github.com/alopex-db/alopex-db.github.io/issues/92) · 診断用
- [リリース必須Issueの状態](https://github.com/alopex-db/alopex-db.github.io/issues/93) · ガードレール
- [readyからマージ・初回レビューまで](https://github.com/alopex-db/alopex-db.github.io/issues/94) · 診断用
- [施策前後の成果比較](https://github.com/alopex-db/alopex-db.github.io/issues/95) · 先行
- [ビルドowner別target容量](https://github.com/alopex-db/alopex-db.github.io/issues/96) · 診断用


## 履歴指標の追加棚卸し

- [CI失敗原因の内訳](https://github.com/alopex-db/alopex-db.github.io/issues/97) · ガードレール
- [工程main更新の重いジョブ率](https://github.com/alopex-db/alopex-db.github.io/issues/98) · ガードレール
- [工程main更新の必須検証充足率](https://github.com/alopex-db/alopex-db.github.io/issues/99) · ガードレール
- [リリースの直接ゲート数](https://github.com/alopex-db/alopex-db.github.io/issues/100) · 診断用
- [リリース元の検証充足率](https://github.com/alopex-db/alopex-db.github.io/issues/101) · ガードレール
- [候補資格のCI充足率](https://github.com/alopex-db/alopex-db.github.io/issues/102) · ガードレール
- [scan性能のオーバーヘッド](https://github.com/alopex-db/alopex-db.github.io/issues/103) · ガードレール
- [read性能のオーバーヘッド](https://github.com/alopex-db/alopex-db.github.io/issues/104) · ガードレール
- [write性能のオーバーヘッド](https://github.com/alopex-db/alopex-db.github.io/issues/105) · ガードレール


- [提供元の制限枠と消費ペース](https://github.com/alopex-db/alopex-db.github.io/issues/106)
- [トークン割り付けの確度](https://github.com/alopex-db/alopex-db.github.io/issues/107)

## 画面への反映

マージ時間の補助情報に、日付付きの構成調整研究例と品質未確認の注意を表示する。比較対象を変える動的なサイズ調整は収集データの拡張後に検討する。画像は固定公開スナップショットを使った1280pxのローカルビルドで、補助情報を開いた状態。

[変更前](https://github.com/alopex-db/alopex-db.github.io/blob/main/research/flow-index/before-merge-study.png) / [変更後](https://github.com/alopex-db/alopex-db.github.io/blob/main/research/flow-index/after-merge-study.png)

## ライブ表示への移行

概要は直近の完了7日窓と前7日窓を比較し、共通層の前期間構成比で標準化する。層内変化は固定重みの差、構成変化は後平均と標準化値の差。PRは追加＋削除行、CI時間・失敗は範囲、待機は範囲×OSで層別する。欠測・共通層外を併記する。PR変更量は収集時に最大80件ずつ取得し、SHA一致のキャッシュを使う。

実作業の担当・受入・介入・費用の公開記録は未接続。検証器は scripts/flow_work_evidence.py に置いた。収集元接続は https://github.com/alopex-db/alopex-db.github.io/issues/110 で追跡する。

画像は固定公開スナップショットを読み込むローカルビルド。取得時点の不足による比較保留もそのまま表示する。

[概要 1280 変更前](https://github.com/alopex-db/alopex-db.github.io/blob/metric-index-research-20261222/research/flow-index/before-overview-1280.png) / [変更後](https://github.com/alopex-db/alopex-db.github.io/blob/metric-index-research-20261222/research/flow-index/after-overview-1280.png)

[概要 375 変更前](https://github.com/alopex-db/alopex-db.github.io/blob/metric-index-research-20261222/research/flow-index/before-overview-375.png) / [変更後](https://github.com/alopex-db/alopex-db.github.io/blob/metric-index-research-20261222/research/flow-index/after-overview-375.png)
