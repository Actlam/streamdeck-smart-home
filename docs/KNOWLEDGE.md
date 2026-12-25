# KNOWLEDGE

このプロジェクトで得た学び・ハマりポイント・解決策を記録する。
記録はこのプロジェクトに固有の情報に限り、既存の正本へ統合する。

## 学び

### Tapo L900-5 FW 1.4.3 自動更新による `TPAP` (SPAKE2+) プロトコル移行
- **状況**: 深夜に Tapo L900-5 のファームウェアが `1.1.4` → `1.4.3 (Build 260402)` に自動更新され、翌朝から KLAP `handshake1` が `HTTP 403` で拒否されるようになった。
- **問題**: Tapo アプリ側の「サードパーティ互換性」トグルがオフライン機の影響でエラーになり ON にできない場合、KLAP 専用実装では接続不能になる。
- **原因**: FW 1.4.3 以降は「サードパーティ互換性」が OFF の場合、KLAP を無効化して SPAKE2+ (P-256) + AEAD (AES-CCM / ChaCha20-Poly1305) ベースの **TPAP** プロトコルを強制する仕様になったため。
- **解決策**: `src/clients/tapo.ts` に `sub_method: "discover"` による自動ネゴシエーションと TPAP (SPAKE2+) + セッションキャッシュを実装し、トグル OFF のまま外部依存ゼロでローカル制御できるようにした。
- **教訓**: Tapo デバイスは自動 FW 更新で TPAP 強制に切り替わるため、KLAP と TPAP の両方をサポートしておく必要がある。

### `@elgato/streamdeck` を esbuild で ESM バンドルした際の `ws` Dynamic require クラッシュ
- **状況**: `esbuild --bundle --platform=node --format=esm` で `bin/plugin.js` を生成し Stream Deck アプリから起動した。
- **問題**: 起動直後に `Error: Dynamic require of "events" is not supported`（内部依存 `ws` の CommonJS `require`）でプロセスが終了し、Stream Deck 側でプラグインが無効化された。
- **原因**: esbuild の ESM 出力では CommonJS 依存パッケージ内の動的 `require()` に対してグローバル `require` が存在しないため。
- **解決策**: `--banner:js` で `node:module` の `createRequire(import.meta.url)` から `require` を定義するバナーを注入して解消した。また実機ログは `~/Library/Logs/ElgatoStreamDeck/com.actlam.smart-home0.log` で確認できる。
- **教訓**: CJS 依存を含む Node 用 ESM バンドルでは `createRequire` バナーを入れ、`streamdeck restart` 後に `~/Library/Logs/ElgatoStreamDeck/` のログでプロセス生存を確認する。

### Tapo L900-5 組み込み HTTP サーバー (`SHIP 2.0`) と Node.js `fetch` の非互換
- **状況**: Tapo L900-5 (`FW: 1.1.4 Build 250307`) の `/app/handshake1` に対して Node.js 標準 `fetch` (`undici`) で KLAP ハンドシェイク POST を送信した。
- **問題**: デバイス側から `HTTP 400 Bad Request` が返りハンドシェイクに失敗した（一方、Tapo アプリ側の「サードパーティ互換性」トグルは未変更の OFF 状態だった）。
- **原因**: L900-5 の組み込み Web サーバー (`SHIP 2.0`) が、`undici` の付与するリクエストヘッダー構成を受け付けず 400 で弾いていた。
- **解決策**: `node:http` の `http.request` で `Content-Type: application/octet-stream`・明示的な `Content-Length`・`Connection: close` の最小ヘッダー構成にしたところ、サードパーティ互換性トグルを触らずそのまま HTTP 200 で KLAP v2 セッションが確立できた。
- **教訓**: 組み込み IoT 機器のローカル HTTP エンドポイントと通信する際は、`fetch` (`undici`) ではなく `node:http` でヘッダーを最小限に制御する方が堅牢。

### Nature Remo に登録されている実機エアコンの `auto` モード温度仕様
- **状況**: `remo list` で実機（`Remo/1.14.6`）に登録されたエアコンの設定可能レンジを確認した。
- **問題**: `cool` / `warm` / `dry` は絶対温度 `16〜32℃` を受け付けるのに対し、`auto`（自動運転）モードは相対温度 `-3〜3` のみを受け付ける仕様だった。
- **原因**: エアコン機種のリモコン信号定義で自動運転時は標準温度からのオフセット指定になっているため。
- **解決策**: `SmartHomeController.setAircon()` で `mode === "auto"` の場合に絶対温度（例: `25`）が渡されたときは相対値 `"0"` に変換して送信するよう保護を入れた。また室温センサー値（`newest_events.te.val`）が取得できたため、Stream Deck + のダイヤル表示に現在室温を併記するようにした。
- **教訓**: スマートリモコン経由のエアコン制御では `GET /1/appliances` の `aircon.range.modes` を実機で必ず確認してからパラメータ範囲を決める。
