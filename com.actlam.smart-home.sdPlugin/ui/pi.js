(function () {
  let websocket = null;
  let piUUID = "";
  let actionUUID = "";
  let currentSettings = {};
  let globalSettings = {};

  const GLOBAL_KEYS = [
    "switchbotToken",
    "switchbotSecret",
    "switchbotCeilingLightId",
    "switchbotFloorLampId",
    "switchbotCo2DeviceId",
    "switchbotAcDeviceId",
    "tapoEmail",
    "tapoPassword",
    "tapoDeviceIp",
    "tapoDeviceMac",
    "natureRemoToken",
    "natureRemoAcApplianceId",
    "presetsJson",
  ];

  function applySettingsToDom(settings) {
    const elements = document.querySelectorAll("[data-setting]");
    for (const el of elements) {
      const key = el.getAttribute("data-setting");
      const val = settings[key];
      if (val !== undefined && val !== null) {
        el.value = String(val);
      }
    }
  }

  function applyGlobalSettingsToDom(gSettings) {
    for (const key of GLOBAL_KEYS) {
      const el = document.querySelector(`[data-global="${key}"]`);
      if (el && gSettings[key] !== undefined && gSettings[key] !== null) {
        el.value = String(gSettings[key]);
      }
    }
  }

  function collectGlobalSettingsFromDom() {
    const next = { ...globalSettings };
    for (const key of GLOBAL_KEYS) {
      const el = document.querySelector(`[data-global="${key}"]`);
      if (el) {
        next[key] = el.value;
      }
    }
    return next;
  }

  function populateDynamicPresets(presets) {
    const select = document.querySelector("select[data-dynamic-presets]");
    if (!select || !Array.isArray(presets) || presets.length === 0) {
      return;
    }
    const prevValue = currentSettings.presetId || select.value;
    select.innerHTML = "";
    for (const item of presets) {
      const opt = document.createElement("option");
      opt.value = item.id;
      opt.textContent = `${item.label} (${item.id})`;
      select.appendChild(opt);
    }
    if (prevValue) {
      select.value = prevValue;
    }
  }

  function readElementValue(el) {
    if (el.getAttribute("data-type") === "number" || el.type === "number") {
      const num = Number(el.value);
      return Number.isFinite(num) ? num : undefined;
    }
    if (el.getAttribute("data-type") === "boolean") {
      return el.value === "true";
    }
    return el.value;
  }

  function saveSettings() {
    if (!websocket || websocket.readyState !== WebSocket.OPEN) {
      return;
    }
    websocket.send(
      JSON.stringify({
        event: "setSettings",
        context: piUUID,
        payload: currentSettings,
      }),
    );
  }

  function saveGlobalSettings(nextGlobal) {
    globalSettings = nextGlobal;
    if (!websocket || websocket.readyState !== WebSocket.OPEN) {
      return;
    }
    websocket.send(
      JSON.stringify({
        event: "setGlobalSettings",
        context: piUUID,
        payload: globalSettings,
      }),
    );
  }

  function sendCommandToPlugin(payload) {
    if (!websocket || websocket.readyState !== WebSocket.OPEN) {
      return;
    }
    websocket.send(
      JSON.stringify({
        event: "sendToPlugin",
        action: actionUUID,
        context: piUUID,
        payload,
      }),
    );
  }

  function setStatusMessage(msg) {
    const box = document.getElementById("sdpi-global-status");
    if (!box) return;
    box.textContent = msg;
    box.classList.add("visible");
  }

  function mountGlobalSettingsPanel() {
    if (document.getElementById("sdpi-global-panel")) {
      return;
    }
    const details = document.createElement("details");
    details.id = "sdpi-global-panel";
    details.className = "sdpi-global-details";
    details.innerHTML = `
      <summary>⚙️ 共通設定（認証・自動検出・Mac/Win移行）</summary>

      <div class="sdpi-btn-row">
        <button type="button" class="sdpi-btn" id="btn-autodetect">🔍 ID・IP自動検出＆接続テスト</button>
        <button type="button" class="sdpi-btn secondary" id="btn-save-global">💾 保存</button>
      </div>
      <div id="sdpi-global-status" class="sdpi-status-box"></div>

      <div class="sdpi-section-title">1. SwitchBot</div>
      <div class="sdpi-row"><label class="sdpi-label">Token</label><div class="sdpi-control"><input type="password" data-global="switchbotToken" placeholder="Open Token" /></div></div>
      <div class="sdpi-row"><label class="sdpi-label">Secret</label><div class="sdpi-control"><input type="password" data-global="switchbotSecret" placeholder="Secret Key" /></div></div>
      <div class="sdpi-row"><label class="sdpi-label">天井ライトID</label><div class="sdpi-control"><input type="text" data-global="switchbotCeilingLightId" placeholder="自動検出可" /></div></div>
      <div class="sdpi-row"><label class="sdpi-label">フロアID</label><div class="sdpi-control"><input type="text" data-global="switchbotFloorLampId" placeholder="自動検出可" /></div></div>
      <div class="sdpi-row"><label class="sdpi-label">CO2計ID</label><div class="sdpi-control"><input type="text" data-global="switchbotCo2DeviceId" placeholder="自動検出可" /></div></div>

      <div class="sdpi-section-title">2. TP-Link Tapo (L900-5)</div>
      <div class="sdpi-row"><label class="sdpi-label">メール</label><div class="sdpi-control"><input type="text" data-global="tapoEmail" placeholder="TP-Link ID Email" /></div></div>
      <div class="sdpi-row"><label class="sdpi-label">パスワード</label><div class="sdpi-control"><input type="password" data-global="tapoPassword" placeholder="TP-Link Password" /></div></div>
      <div class="sdpi-row"><label class="sdpi-label">ローカルIP</label><div class="sdpi-control"><input type="text" data-global="tapoDeviceIp" placeholder="192.168.x.x (自動追従対応)" /></div></div>
      <div class="sdpi-row"><label class="sdpi-label">MAC</label><div class="sdpi-control"><input type="text" data-global="tapoDeviceMac" placeholder="自動検出可 (IP変更追従用)" /></div></div>

      <div class="sdpi-section-title">3. Nature Remo (エアコン)</div>
      <div class="sdpi-row"><label class="sdpi-label">Token</label><div class="sdpi-control"><input type="password" data-global="natureRemoToken" placeholder="Access Token" /></div></div>
      <div class="sdpi-row"><label class="sdpi-label">エアコンID</label><div class="sdpi-control"><input type="text" data-global="natureRemoAcApplianceId" placeholder="自動検出可" /></div></div>

      <div class="sdpi-section-title">4. 照明プリセット定義 (JSON)</div>
      <textarea rows="6" data-global="presetsJson" placeholder='{"presets": { ... }}'></textarea>

      <div class="sdpi-section-title">5. Mac ⇄ Windows 設定一括移行</div>
      <div class="sdpi-btn-row">
        <button type="button" class="sdpi-btn secondary" id="btn-export-json">📋 全設定JSONをコピー</button>
        <button type="button" class="sdpi-btn secondary" id="btn-import-json">📥 下欄のJSONを適用</button>
      </div>
      <textarea rows="3" id="transfer-json-box" placeholder="コピーした設定JSONを別PCのここに貼り付けて「適用」を押すと10秒で移行できます"></textarea>
    `;

    document.body.appendChild(details);
    applyGlobalSettingsToDom(globalSettings);

    document.getElementById("btn-save-global").addEventListener("click", () => {
      const next = collectGlobalSettingsFromDom();
      if (next.presetsJson && next.presetsJson.trim()) {
        try {
          JSON.parse(next.presetsJson);
        } catch (e) {
          setStatusMessage("✗ プリセットJSONの構文エラー: " + e.message);
          return;
        }
      }
      saveGlobalSettings(next);
      sendCommandToPlugin({ command: "reloadPresets" });
      setStatusMessage("✓ 共通設定を保存しました。");
    });

    document.getElementById("btn-autodetect").addEventListener("click", () => {
      const next = collectGlobalSettingsFromDom();
      saveGlobalSettings(next);
      setStatusMessage("通信中... デバイスID・IPを検出しています（数秒かかります）");
      sendCommandToPlugin({ command: "autoDetectAndTest", settings: next });
    });

    document.getElementById("btn-export-json").addEventListener("click", async () => {
      const next = collectGlobalSettingsFromDom();
      const text = JSON.stringify(next, null, 2);
      const box = document.getElementById("transfer-json-box");
      box.value = text;
      box.select();
      try {
        await navigator.clipboard.writeText(text);
        setStatusMessage("✓ 全設定JSONをクリップボードにコピーしました（Windows側に貼り付けられます）。");
      } catch {
        document.execCommand("copy");
        setStatusMessage("✓ 下の欄に全設定JSONを出力しました。コピーして別PCへ貼り付けてください。");
      }
    });

    document.getElementById("btn-import-json").addEventListener("click", () => {
      const box = document.getElementById("transfer-json-box");
      const raw = box.value.trim();
      if (!raw) {
        setStatusMessage("⚠ 移行用JSONを下のテキスト欄に貼り付けてから押してください。");
        return;
      }
      try {
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== "object") {
          throw new Error("JSONオブジェクトではありません");
        }
        applyGlobalSettingsToDom(parsed);
        saveGlobalSettings(parsed);
        sendCommandToPlugin({ command: "reloadPresets" });
        setStatusMessage("✓ 設定JSONを一括インポートして保存しました！");
      } catch (e) {
        setStatusMessage("✗ JSONの形式が不正です: " + e.message);
      }
    });
  }

  document.addEventListener("DOMContentLoaded", () => {
    const elements = document.querySelectorAll("[data-setting]");
    for (const el of elements) {
      el.addEventListener("change", () => {
        const key = el.getAttribute("data-setting");
        const val = readElementValue(el);
        if (key && val !== undefined) {
          currentSettings[key] = val;
          saveSettings();
        }
      });
    }
    mountGlobalSettingsPanel();
  });

  window.connectElgatoStreamDeckSocket = function (
    inPort,
    inPropertyInspectorUUID,
    inRegisterEvent,
    _inInfo,
    inActionInfo,
  ) {
    piUUID = inPropertyInspectorUUID;
    try {
      const actionInfo = JSON.parse(inActionInfo);
      actionUUID = (actionInfo && actionInfo.action) || "";
      currentSettings = (actionInfo && actionInfo.payload && actionInfo.payload.settings) || {};
      applySettingsToDom(currentSettings);
    } catch {
      currentSettings = {};
    }

    websocket = new WebSocket("ws://127.0.0.1:" + inPort);
    websocket.onopen = function () {
      websocket.send(
        JSON.stringify({
          event: inRegisterEvent,
          uuid: inPropertyInspectorUUID,
        }),
      );
      websocket.send(
        JSON.stringify({
          event: "getGlobalSettings",
          context: inPropertyInspectorUUID,
        }),
      );
    };

    websocket.onmessage = function (evt) {
      try {
        const data = JSON.parse(evt.data);
        if (data.event === "didReceiveSettings" && data.payload && data.payload.settings) {
          currentSettings = data.payload.settings;
          applySettingsToDom(currentSettings);
        } else if (
          data.event === "didReceiveGlobalSettings" &&
          data.payload &&
          data.payload.settings
        ) {
          globalSettings = data.payload.settings;
          applyGlobalSettingsToDom(globalSettings);
        } else if (data.event === "sendToPropertyInspector" && data.payload) {
          if (data.payload.type === "presetsList") {
            populateDynamicPresets(data.payload.presets);
          } else if (data.payload.type === "autoDetectResult") {
            if (data.payload.globalSettings) {
              globalSettings = data.payload.globalSettings;
              applyGlobalSettingsToDom(globalSettings);
            }
            if (data.payload.presets) {
              populateDynamicPresets(data.payload.presets);
            }
            setStatusMessage(data.payload.message || "完了");
          }
        }
      } catch {
        // ignore
      }
    };
  };
})();
