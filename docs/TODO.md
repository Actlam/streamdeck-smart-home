# TODO

## ステータス凡例

- [ ] 未着手
- [x] 完了
- [-] スキップ / 不要

## タスク

- [x] プロジェクトディレクトリ（`projects/streamdeck-smart-home/`）の初期化
- [x] 操作対象の機器（SwitchBot 照明2台 + Tapo L900-5 + エアコン用リモコン）と環境（Mac/Win + Stream Deck +）の整理
- [x] 実装形態の決定（公式 `@elgato/streamdeck` SDK v3 による Plugin 単体構成）
- [x] Node.js 疎通確認 CLI の実装（SwitchBot API v1.1 / Tapo ローカル KLAP / Nature Remo Cloud API）
- [x] `.env` の初期作成と照明プリセット定義（`presets.json`）の作成
- [x] Stream Deck + プラグイン本体の実装・ビルド・公式バリデーション（`streamdeck validate`）確認
  - [x] キーアクション: 照明プリセット一括適用 / エアコン ワンタッチ操作
  - [x] ダイヤルアクション: 照明 調光ダイヤル / エアコン 温度＆モードダイヤル（デバウンス送信付き）
  - [x] Property Inspector（設定画面 HTML）とアイコン一式
- [x] `.env` への各サービス認証情報の記入と `npm run check` による全デバイス接続確認（SwitchBot 照明2台 / Tapo L900-5 ローカル KLAP / Nature Remo エアコンすべて成功）
- [x] `npm run link` でローカルの Stream Deck アプリへ登録・起動（`com.actlam.smart-home`）
- [x] 照明プリセット4種の追加（PC集中・Web会議・朝覚醒・カフェ読書、計9種＋設定 UI 自動反映）
- [x] 追加機能4種の実装・ビルド・リロード
  - [x] B-1: CO2・温湿度モニター＆換気アラート（キー・ダイヤル両対応）
  - [x] B-2: 一括シーンマクロ（退室・おやすみ全OFF / 外出＋eufy掃除 / 作業スタート）
  - [x] B-3: 照明ダイヤルの「明るさ ⇄ 色温度（Tapo RGB 連動）」タップ切替
  - [x] B-4: プリセット選択ダイヤル
- [ ] 実機で新しいアクション・プリセットを使いながら色味やしきい値を好みに微調整する

## 次にやること

1. `npm run link` を実行して Elgato Stream Deck アプリにプラグインを登録し、Stream Deck + 実機にボタン（照明プリセット・エアコン操作）とダイヤル（調光・エアコン温度）を配置して動作確認する。
2. 実際に動かしながら `presets.json` の色・明るさ・色温度の好みを微調整する。
