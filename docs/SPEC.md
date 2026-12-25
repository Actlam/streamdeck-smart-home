# SPEC

## 概要

**Stream Deck +**（ボタン＋ダイヤル＋タッチストリップ）から、部屋の照明3台（SwitchBot / TP-Link Tapo）とエアコン（Nature Remo 経由）を一括・直感操作する Stream Deck プラグイン。macOS（メイン）と Windows の両方で動作する。

## 対象環境・デバイス

### ホスト環境
- **コントローラ**: Elgato Stream Deck +（8キー ＋ LCD タッチストリップ ＋ 4ロータリーダイヤル）
- **対応 OS**: macOS（メイン）、Windows（併用）

### 操作対象デバイスと制御経路

| カテゴリ | デバイス | 制御方式 | 主な操作パラメータ |
|---|---|---|---|
| 主照明 | SwitchBot LEDシーリングライト（W2612230 / 6畳） | SwitchBot API v1.1（HTTPS） | ON/OFF、明るさ（1〜100%）、色温度（2700〜6500K） |
| 間接照明1 | SwitchBot RGBIC フロアライト | SwitchBot API v1.1（HTTPS） | ON/OFF、明るさ（1〜100%）、RGBカラー（`R:G:B`）/ 色温度 |
| 間接照明2 | TP-Link Tapo L900-5（Wi-Fi テープライト） | ローカル LAN（KLAP プロトコル） | ON/OFF、明るさ（1〜100%）、色（Hue / Saturation） |
| エアコン | Nature Remo（要実機確認）経由のエアコン | Nature Remo Cloud API（HTTPS） | 電源 ON/OFF（`power-off`）、モード（`cool`/`warm`等）、温度 |

※ `W2612230` は標準の6畳モデル（赤外線ハブ機能なし）のため、エアコン操作は別途スマートリモコン（Nature Remo 等）を経由する。

## 要件

- [ ] **照明プリセット一括適用（キー押下）**: メーカーをまたぐ照明3台（SwitchBot 2台 + Tapo 1台）を1ボタンで定義済みシーン（作業用、間接照明のみ、全消灯など）へ並列切り替えできる
- [ ] **照明の調光操作（ダイヤル）**: Stream Deck + のダイヤル回転で明るさを増減し、押し込みで ON/OFF トグル、タッチストリップに現在の明るさ（%とバー）を表示できる
- [ ] **エアコン操作（キー＆ダイヤル）**: ダイヤル回転で設定温度を ±1℃ 変更し、押し込み（またはキー）で電源 ON/OFF・冷暖房モード切替ができ、タッチストリップに現在の設定温度・モードを表示できる
- [ ] **Mac / Windows 間の設定共有**: API トークンやプリセット定義を外部設定ファイルで管理し、Mac と Windows の両環境に容易に同じ設定を反映できる

## 技術方針

### アーキテクチャ: Stream Deck Plugin 単体構成
- 公式 **`@elgato/streamdeck` SDK（TypeScript / Node.js）** で実装する。
- macOS ショートカット等の OS 固有機能に依存しないため、単一のプラグインコードで **macOS / Windows 両対応**できる。
- Stream Deck + の `Encoder` コントローラ（`onDialRotate` / `onDialDown` / `onTouchTap` と `setFeedback` によるタッチストリップ描画）をネイティブに利用できる。

### 技術的な注意点と設計方針
1. **ダイヤル回転のデバウンス送信（必須）**
   - ダイヤルを連続で回した際、1ティックごとに SwitchBot / Nature Remo の Cloud API を呼ぶとレート制限や通信遅延が発生する。
   - 回転イベント中はメモリ上の値とタッチストリップ表示（`setFeedback`）だけを即座に更新し、回転が止まって一定時間（300〜500ms 程度）経過した時点で最終値のみを1回 API 送信する。
2. **Tapo L900-5 のローカル KLAP 通信要件**
   - Tapo はクラウド Open API がないため、同一 LAN 内のローカル IP に対して KLAP プロトコル（AES 暗号化セッション）で直接通信する。
   - 事前設定として、①スマホの Tapo アプリで「サードパーティ互換性（Third-Party Compatibility）」を有効化、②ルーターでの DHCP IP 固定（または IP 指定）、③操作する Mac / Windows が Tapo と同一 LAN セグメント上にあることが必要になる。
3. **設定とシークレットの分離**
   - 認証情報（SwitchBot Open Token / Secret、Tapo アカウント情報と IP、Nature Remo Access Token）とプリセット定義はローカル設定ファイル（Git 管理外）から読み込む構成にし、Stream Deck UI（Property Inspector）側では「どのプリセット ID / 対象機器を割り当てるか」を選択するだけにする。

## 未決事項

- エアコンを操作しているスマートリモコンが **Nature Remo** で間違いないか（普段スマホのどのアプリからエアコンを操作しているか）
- 最初に作りたい照明プリセットの具体パターン（例: 「集中・作業」「夜・リラックス（シーリング消灯＋間接照明2台のみ）」「全消灯」など）
- Stream Deck のキー・ダイヤルをこのプラグイン専用ページ（プロファイル）として使うか、普段使いのページに数枠だけ置くか

## 決定事項

| 日付 | 決定内容 | 理由 |
|------|---------|------|
| 2026-12-23 | `projects/streamdeck-smart-home/` で企画・検証を開始 | 仕様整理と API 疎通検証・初期プロトタイプを素早く進めるため |
| 2026-12-23 | `@elgato/streamdeck` SDK（TypeScript / Node.js）による Plugin 単体構成を採用 | Mac / Windows 両対応と Stream Deck + のダイヤル・タッチストリップ制御を1つのコードベースで実現できるため |

