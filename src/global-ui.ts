import streamDeck from "@elgato/streamdeck";
import { NatureRemoClient } from "./clients/nature-remo.ts";
import { SwitchBotClient } from "./clients/switchbot.ts";
import {
  TapoLocalClient,
  listTapoCloudDevices,
  resolveTapoIpOnLocalNetwork,
} from "./clients/tapo.ts";
import {
  buildSeedGlobalSettingsFromFiles,
  getRuntimeGlobalSettings,
  registerGlobalSettingsPersistence,
  setRuntimeGlobalSettings,
  updateRuntimeGlobalSettings,
  type PluginGlobalSettings,
} from "./config.ts";
import type { JsonObject } from "@elgato/utils";
import { smartHome } from "./controller.ts";

type UiCommandPayload = JsonObject & {
  command?: string;
  settings?: PluginGlobalSettings;
};

async function runAutoDetectAndTest(
  incoming: PluginGlobalSettings | undefined,
): Promise<{ next: PluginGlobalSettings; report: string }> {
  const current: PluginGlobalSettings = {
    ...getRuntimeGlobalSettings(),
    ...(incoming ?? {}),
  };
  const lines: string[] = [];

  // 1. SwitchBot
  const sbToken = (current.switchbotToken ?? "").trim();
  const sbSecret = (current.switchbotSecret ?? "").trim();
  if (sbToken && sbSecret) {
    try {
      const sb = new SwitchBotClient({ token: sbToken, secret: sbSecret });
      const { deviceList, infraredRemoteList } = await sb.listDevices();

      const ceiling = deviceList.find(
        (d) => /ceiling/i.test(d.deviceType) || /シーリング/.test(d.deviceName),
      );
      if (ceiling && !current.switchbotCeilingLightId?.trim()) {
        current.switchbotCeilingLightId = ceiling.deviceId;
      }

      const floor = deviceList.find(
        (d) => /floor|strip|rgbic/i.test(d.deviceType) || /フロア/.test(d.deviceName),
      );
      if (floor && !current.switchbotFloorLampId?.trim()) {
        current.switchbotFloorLampId = floor.deviceId;
      }

      const co2 = deviceList.find(
        (d) => /co2|meter/i.test(d.deviceType) || /CO2/i.test(d.deviceName),
      );
      if (co2 && !current.switchbotCo2DeviceId?.trim()) {
        current.switchbotCo2DeviceId = co2.deviceId;
      }

      const irAc = infraredRemoteList.find((r) => /air/i.test(r.remoteType));
      if (irAc && !current.switchbotAcDeviceId?.trim()) {
        current.switchbotAcDeviceId = irAc.deviceId;
      }

      lines.push(`✓ SwitchBot: 機器 ${deviceList.length} 台を認識`);
    } catch (err) {
      lines.push(`✗ SwitchBot: ${err instanceof Error ? err.message : String(err)}`);
    }
  } else {
    lines.push("- SwitchBot: 未入力");
  }

  // 2. Tapo
  const tapoEmail = (current.tapoEmail ?? "").trim();
  const tapoPassword = current.tapoPassword ?? "";
  if (tapoEmail && tapoPassword) {
    try {
      if (!current.tapoDeviceMac?.trim()) {
        try {
          const cloudDevs = await listTapoCloudDevices(tapoEmail, tapoPassword);
          const strip =
            cloudDevs.find((d) => /L900|L920|L930/i.test(d.deviceModel)) ?? cloudDevs[0];
          if (strip?.deviceMac) {
            current.tapoDeviceMac = strip.deviceMac;
          }
        } catch {
          // cloud list optional if local IP works
        }
      }

      let ip = (current.tapoDeviceIp ?? "").trim();
      if (!ip) {
        const found = await resolveTapoIpOnLocalNetwork(current.tapoDeviceMac);
        if (found) {
          ip = found.ip;
          current.tapoDeviceIp = found.ip;
          if (found.mac) current.tapoDeviceMac = found.mac;
        }
      }

      const tapo = await TapoLocalClient.connect(ip, tapoEmail, tapoPassword, {
        mac: current.tapoDeviceMac,
        onIpResolved: (newIp, newMac) => {
          current.tapoDeviceIp = newIp;
          if (newMac) current.tapoDeviceMac = newMac;
        },
      });
      const info = await tapo.getDeviceInfo();
      lines.push(
        `✓ Tapo: ${info.nickname} (${current.tapoDeviceIp}, ${info.protocol ?? "local"})`,
      );
    } catch (err) {
      lines.push(`✗ Tapo: ${err instanceof Error ? err.message : String(err)}`);
    }
  } else {
    lines.push("- Tapo: 未入力");
  }

  // 3. Nature Remo
  const remoToken = (current.natureRemoToken ?? "").trim();
  if (remoToken) {
    try {
      const remo = new NatureRemoClient(remoToken);
      const [devices, appliances] = await Promise.all([
        remo.listDevices(),
        remo.listAppliances(),
      ]);
      const ac = appliances.find((a) => a.type === "AC");
      if (ac && !current.natureRemoAcApplianceId?.trim()) {
        current.natureRemoAcApplianceId = ac.id;
      }
      const online = devices[0]?.online === false ? "⚠オフライン" : "オンライン";
      lines.push(`✓ Nature Remo: ${devices[0]?.name ?? "Remo"} (${online})`);
    } catch (err) {
      lines.push(`✗ Nature Remo: ${err instanceof Error ? err.message : String(err)}`);
    }
  } else {
    lines.push("- Nature Remo: 未入力");
  }

  const saved = await updateRuntimeGlobalSettings(current);
  return { next: saved, report: lines.join("\n") };
}

export async function initializeGlobalSettingsAndUi(): Promise<void> {
  registerGlobalSettingsPersistence(async (next) => {
    await streamDeck.settings.setGlobalSettings(next);
  });

  streamDeck.settings.onDidReceiveGlobalSettings<PluginGlobalSettings>((ev) => {
    setRuntimeGlobalSettings(ev.settings);
  });

  streamDeck.ui.onSendToPlugin<UiCommandPayload>(async (ev) => {
    const cmd = ev.payload?.command;
    if (cmd === "reloadPresets") {
      await streamDeck.ui.sendToPropertyInspector({
        type: "presetsList",
        presets: smartHome.listPresets(),
      });
      return;
    }

    if (cmd === "autoDetectAndTest") {
      const { next, report } = await runAutoDetectAndTest(ev.payload?.settings);
      await streamDeck.ui.sendToPropertyInspector({
        type: "autoDetectResult",
        globalSettings: next,
        presets: smartHome.listPresets(),
        message: report,
      });
    }
  });

  // 起動時マイグレーション: Global Settings が未設定の項目は既存の ~/.config または .env から初期シード
  const existing = await streamDeck.settings.getGlobalSettings<PluginGlobalSettings>();
  const seed = buildSeedGlobalSettingsFromFiles();

  const merged: PluginGlobalSettings = { ...seed };
  let needsSave = false;
  for (const [k, seedVal] of Object.entries(seed)) {
    const existingVal = existing[k];
    if (typeof existingVal === "string" && existingVal.trim().length > 0) {
      merged[k] = existingVal;
    } else if (typeof seedVal === "string" && seedVal.trim().length > 0) {
      merged[k] = seedVal;
      needsSave = true;
    }
  }

  setRuntimeGlobalSettings(merged);
  if (needsSave) {
    await updateRuntimeGlobalSettings(merged);
  }
}
