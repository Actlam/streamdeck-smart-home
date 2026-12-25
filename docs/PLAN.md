# PLAN

## 背景

部屋の照明（3機種）のプリセット切り替えやエアコンの操作を、デスク手元の **Stream Deck +** から素早く直感的に行いたい。メーカーが異なる照明（SwitchBot と TP-Link Tapo）やスマートリモコン（Nature Remo）のスマホアプリを個別に開く手間をなくし、Mac・Windows どちらの環境からでも同じ操作感で制御できるようにする。

## ゴール

macOS（メイン）および Windows に接続した **Stream Deck +** のボタン・ダイヤルから、以下を安定して実行できる状態にする。
- 照明3台（SwitchBot シーリングライト、SwitchBot RGBIC フロアライト、Tapo L900-5 テープライト）を横断したプリセット一括切り替え・全消灯・明るさ調整
- エアコンの基本操作（電源 ON/OFF、運転モード切替、ダイヤルでの設定温度変更）

## スコープ

### やること
- 各デバイス（SwitchBot API v1.1、Tapo ローカル KLAP 通信、Nature Remo Cloud API）の単体疎通検証
- 公式 `@elgato/streamdeck` SDK（TypeScript / Node.js）によるクロスプラットフォーム（macOS / Windows）Plugin の実装
- キーアクション（照明一括プリセット、エアコン電源・モード操作）の実装
- Stream Deck + エンコーダ（ダイヤル＋タッチストリップ）アクション（調光・エアコン温度調整）の実装
- Mac / Windows 間で共有しやすい設定ファイル（認証情報・プリセット定義）の仕組み作り

### やらないこと
- Stream Deck Marketplace 一般公開向けの汎用オンボーディング UI の作り込み（まずは個人利用に絞って最短で動かす）
- 照明・エアコン以外の家電対応（基本機能が安定してから必要に応じて広げる）

## 参考情報

- Elgato Stream Deck SDK Documentation: https://docs.elgato.com/streamdeck/sdk/
- SwitchBot Open API v1.1 Documentation: https://github.com/OpenWonderLabs/SwitchBotAPI
- Nature Remo Cloud API Documentation: https://swagger.nature.global/
