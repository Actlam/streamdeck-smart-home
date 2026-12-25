# streamdeck-smart-home

**Stream Deck +**（ボタン＋ダイヤル＋タッチストリップ）から、部屋の照明3台（SwitchBot / TP-Link Tapo）・エアコン（Nature Remo）・CO2温湿度センサーを一括操作＆常時監視する個人用プラグイン。macOS と Windows の両方で動作します。

## インストール・更新方法（Mac / Windows 共通）

1. [GitHub Releases](https://github.com/Actlam/streamdeck-smart-home/releases) から最新の **`com.actlam.smart-home.streamDeckPlugin`** をダウンロードする
2. ダウンロードしたファイルをダブルクリックして Elgato Stream Deck アプリへインストールする
3. Stream Deck アプリ右ペインの **「Smart Home Control」** カテゴリから好きなアクションを配置する

## 初期設定と Mac ⇄ Windows 設定移行

`.env` ファイルの作成は不要です。配置したアクションの設定欄下部にある **「⚙️ 共通設定（認証・自動検出・Mac/Win移行）」** を開いて設定できます。

1. **初回セットアップ**:
   - SwitchBot（Token / Secret）、Tapo（メール / パスワード）、Nature Remo（Token）を入力
   - **「🔍 ID・IP自動検出＆接続テスト」** を押すと、各ライト・CO2センサー・エアコンの ID と Tapo のローカル IP / MAC が自動入力されて保存されます（ルーター再起動等で Tapo の IP が変わった場合も MAC アドレスから自動追従します）
2. **2台目の PC（Windows 等）への移行**:
   - 1台目の設定パネルで **「📋 全設定JSONをコピー」** を押す
   - 2台目の設定パネルの下欄にペーストして **「📥 下欄のJSONを適用」** を押すだけで全認証・ID・プリセット定義がそのまま反映されます

## 収録アクション（全7種）

| アクション名 | 種別 | 動作 |
|---|---|---|
| **照明プリセット** | キー | 9種（作業・背面光・会議・覚醒・カフェ・くつろぎ・映画・常夜灯・消灯）＋カスタム定義を3灯カラー図解付きで一括適用 |
| **プリセット選択ダイヤル** | ダイヤル | ダイヤル1枠で全プリセットを巡回選択し、押し込み／タッチ（または回転停止）で適用 |
| **照明 調光・調色ダイヤル** | ダイヤル | 回転で明るさ（%）または色味（2700〜6500K、Tapo RGB 自動補間連動）を調整、液晶タッチで切替、押し込みで ON/OFF |
| **エアコン 温度ダイヤル** | ダイヤル | 現在室温を表示し、回転で設定温度 ±1℃、押し込みで電源 ON/OFF、液晶タッチで運転モード切替 |
| **エアコン ワンタッチ操作** | キー | 暖房 ON / 冷房 ON / エアコン OFF などを1ボタン実行 |
| **CO2・温湿度モニター** | キー & ダイヤル | CO2（ppm）・室温・湿度を常時表示。1000ppm 以上で黄、1500ppm 以上で赤の換気サイン表示（押すと即時更新） |
| **一括シーンマクロ** | キー | 「全OFF（全照明＋エアコン同時 OFF）」「外出掃除（＋eufy オン）」「作業開始（作業照明＋エアコン ON）」 |

## 開発・新バージョンのリリース手順

```sh
# 型チェック・バリデーション・パッケージ生成 (dist/com.actlam.smart-home.streamDeckPlugin)
npm run typecheck
npm run validate
npm run pack

# ローカル開発リンク＆ホットリロード
npm run link
npm run restart

# GitHub Releases への自動パッケージ公開（GitHub Actions が起動します）
git tag v0.2.1
git push origin v0.2.1
```
