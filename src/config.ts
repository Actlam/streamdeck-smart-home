import type { JsonObject } from "@elgato/utils";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export interface LightTargetPreset {
  on: boolean;
  brightness?: number;
  colorTemp?: number;
  color?: string;
}

export interface RoomLightPreset {
  label: string;
  ceiling?: LightTargetPreset;
  floor?: LightTargetPreset;
  tapo?: LightTargetPreset;
}

export interface PresetsFile {
  presets: Record<string, RoomLightPreset>;
}

export type PluginGlobalSettings = JsonObject & {
  switchbotToken?: string;
  switchbotSecret?: string;
  switchbotCeilingLightId?: string;
  switchbotFloorLampId?: string;
  switchbotCo2DeviceId?: string;
  switchbotAcDeviceId?: string;
  tapoEmail?: string;
  tapoPassword?: string;
  tapoDeviceIp?: string;
  tapoDeviceMac?: string;
  natureRemoToken?: string;
  natureRemoAcApplianceId?: string;
  presetsJson?: string;
};

export interface AppConfig {
  switchbot: {
    token: string;
    secret: string;
    ceilingLightId: string;
    floorLampId: string;
    co2DeviceId: string;
    acDeviceId: string;
  };
  tapo: {
    email: string;
    password: string;
    deviceIp: string;
    deviceMac: string;
  };
  natureRemo: {
    token: string;
    acApplianceId: string;
  };
  presets: Record<string, RoomLightPreset>;
}

export const DEFAULT_PRESETS: Record<string, RoomLightPreset> = {
  work: {
    label: "作業",
    ceiling: { on: true, brightness: 100, colorTemp: 5000 },
    floor: { on: true, brightness: 70, colorTemp: 4500 },
    tapo: { on: true, brightness: 60, color: "#FFE8CC" },
  },
  bias: {
    label: "背面光",
    ceiling: { on: false },
    floor: { on: true, brightness: 25, colorTemp: 4500 },
    tapo: { on: true, brightness: 55, color: "#F0F4FF" },
  },
  meeting: {
    label: "会議",
    ceiling: { on: true, brightness: 85, colorTemp: 5000 },
    floor: { on: true, brightness: 40, color: "#FFB86C" },
    tapo: { on: true, brightness: 90, color: "#FFF5E6" },
  },
  morning: {
    label: "覚醒",
    ceiling: { on: true, brightness: 100, colorTemp: 6500 },
    floor: { on: true, brightness: 100, colorTemp: 6500 },
    tapo: { on: true, brightness: 100, color: "#E0F7FF" },
  },
  cafe: {
    label: "カフェ",
    ceiling: { on: true, brightness: 35, colorTemp: 2700 },
    floor: { on: true, brightness: 60, color: "#FF8C24" },
    tapo: { on: true, brightness: 45, color: "#FF7B1C" },
  },
  relax: {
    label: "くつろぎ",
    ceiling: { on: false },
    floor: { on: true, brightness: 55, color: "#FF9E44" },
    tapo: { on: true, brightness: 45, color: "#FF8C32" },
  },
  movie: {
    label: "映画",
    ceiling: { on: false },
    floor: { on: true, brightness: 35, color: "#6C3BFF" },
    tapo: { on: true, brightness: 35, color: "#00B4D8" },
  },
  night: {
    label: "常夜灯",
    ceiling: { on: false },
    floor: { on: true, brightness: 15, color: "#FF7B29" },
    tapo: { on: false },
  },
  off: {
    label: "消灯",
    ceiling: { on: false },
    floor: { on: false },
    tapo: { on: false },
  },
};

let runtimeGlobalSettings: PluginGlobalSettings = {};
let globalSettingsPersistenceHook: ((next: PluginGlobalSettings) => Promise<void>) | null = null;

export function setRuntimeGlobalSettings(settings: PluginGlobalSettings): void {
  runtimeGlobalSettings = { ...settings };
}

export function getRuntimeGlobalSettings(): PluginGlobalSettings {
  return { ...runtimeGlobalSettings };
}

export function registerGlobalSettingsPersistence(
  hook: (next: PluginGlobalSettings) => Promise<void>,
): void {
  globalSettingsPersistenceHook = hook;
}

export async function updateRuntimeGlobalSettings(
  patch: Partial<PluginGlobalSettings>,
): Promise<PluginGlobalSettings> {
  const merged: PluginGlobalSettings = {
    ...runtimeGlobalSettings,
    ...Object.fromEntries(
      Object.entries(patch).filter(([, v]) => v !== undefined),
    ),
  };
  runtimeGlobalSettings = merged;
  saveLocalConfigBackup(merged);
  if (globalSettingsPersistenceHook) {
    await globalSettingsPersistenceHook(merged);
  }
  return merged;
}

export function getUserConfigDir(): string {
  return join(homedir(), ".config", "streamdeck-smart-home");
}

function saveLocalConfigBackup(settings: PluginGlobalSettings): void {
  try {
    const dir = getUserConfigDir();
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const file = join(dir, "config.json");
    writeFileSync(file, JSON.stringify(settings, null, 2), { encoding: "utf8", mode: 0o600 });
  } catch {
    // ignore filesystem errors in restricted environments
  }
}

function loadLocalConfigBackup(): PluginGlobalSettings {
  try {
    const file = join(getUserConfigDir(), "config.json");
    if (existsSync(file)) {
      return JSON.parse(readFileSync(file, "utf8")) as PluginGlobalSettings;
    }
  } catch {
    // ignore
  }
  return {};
}

function parseDotEnvContent(content: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) {
      continue;
    }
    const eqIndex = line.indexOf("=");
    if (eqIndex <= 0) {
      continue;
    }
    const key = line.slice(0, eqIndex).trim();
    let val = line.slice(eqIndex + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    result[key] = val;
  }
  return result;
}

function getCandidateRoots(): string[] {
  const userConfigDir = getUserConfigDir();
  const cwd = process.cwd();
  const candidates = [userConfigDir, cwd, resolve(cwd, "..")];

  try {
    const realCwd = realpathSync(cwd);
    candidates.push(realCwd, resolve(realCwd, ".."));
  } catch {
    // ignore
  }

  try {
    const modulePath = fileURLToPath(import.meta.url);
    const moduleDir = dirname(modulePath);
    candidates.push(resolve(moduleDir, ".."), resolve(moduleDir, "..", ".."));
    const realModuleDir = dirname(realpathSync(modulePath));
    candidates.push(resolve(realModuleDir, ".."), resolve(realModuleDir, "..", ".."));
  } catch {
    // ignore
  }

  return [...new Set(candidates)];
}

function mergePresetsWithDefaults(
  custom: Record<string, RoomLightPreset> | undefined,
): Record<string, RoomLightPreset> {
  if (!custom || typeof custom !== "object") {
    return { ...DEFAULT_PRESETS };
  }
  const merged: Record<string, RoomLightPreset> = { ...custom };
  for (const [id, def] of Object.entries(DEFAULT_PRESETS)) {
    if (!merged[id]) {
      merged[id] = def;
    }
  }
  return merged;
}

export function parsePresetsJsonString(
  jsonText: string | undefined,
): Record<string, RoomLightPreset> | null {
  if (!jsonText || !jsonText.trim()) {
    return null;
  }
  try {
    const parsed = JSON.parse(jsonText) as PresetsFile | Record<string, RoomLightPreset>;
    if ("presets" in parsed && parsed.presets && typeof parsed.presets === "object") {
      return parsed.presets as Record<string, RoomLightPreset>;
    }
    return parsed as Record<string, RoomLightPreset>;
  } catch {
    return null;
  }
}

export function buildSeedGlobalSettingsFromFiles(): PluginGlobalSettings {
  const roots = getCandidateRoots();
  const envVars: Record<string, string> = {};
  for (const root of [...roots].reverse()) {
    const envFile = join(root, ".env");
    if (existsSync(envFile)) {
      try {
        Object.assign(envVars, parseDotEnvContent(readFileSync(envFile, "utf8")));
      } catch {
        // ignore
      }
    }
  }
  for (const [k, v] of Object.entries(process.env)) {
    if (typeof v === "string" && v.length > 0) {
      envVars[k] = v;
    }
  }

  let filePresets: Record<string, RoomLightPreset> | undefined;
  for (const root of roots) {
    const presetsPath = join(root, "presets.json");
    if (existsSync(presetsPath)) {
      try {
        const parsed = JSON.parse(readFileSync(presetsPath, "utf8")) as PresetsFile;
        if (parsed.presets && typeof parsed.presets === "object") {
          filePresets = parsed.presets;
          break;
        }
      } catch {
        // ignore
      }
    }
  }

  const backup = loadLocalConfigBackup();

  return {
    switchbotToken: backup.switchbotToken || envVars.SWITCHBOT_TOKEN || "",
    switchbotSecret: backup.switchbotSecret || envVars.SWITCHBOT_SECRET || "",
    switchbotCeilingLightId:
      backup.switchbotCeilingLightId || envVars.SWITCHBOT_CEILING_LIGHT_ID || "",
    switchbotFloorLampId: backup.switchbotFloorLampId || envVars.SWITCHBOT_FLOOR_LAMP_ID || "",
    switchbotCo2DeviceId: backup.switchbotCo2DeviceId || envVars.SWITCHBOT_CO2_DEVICE_ID || "",
    switchbotAcDeviceId: backup.switchbotAcDeviceId || envVars.SWITCHBOT_AC_DEVICE_ID || "",
    tapoEmail: backup.tapoEmail || envVars.TAPO_EMAIL || "",
    tapoPassword: backup.tapoPassword || envVars.TAPO_PASSWORD || "",
    tapoDeviceIp: backup.tapoDeviceIp || envVars.TAPO_DEVICE_IP || "",
    tapoDeviceMac: backup.tapoDeviceMac || envVars.TAPO_DEVICE_MAC || "",
    natureRemoToken: backup.natureRemoToken || envVars.NATURE_REMO_TOKEN || "",
    natureRemoAcApplianceId:
      backup.natureRemoAcApplianceId || envVars.NATURE_REMO_AC_APPLIANCE_ID || "",
    presetsJson:
      backup.presetsJson ||
      JSON.stringify({ presets: mergePresetsWithDefaults(filePresets) }, null, 2),
  };
}

export function loadAppConfig(): AppConfig {
  const seed = buildSeedGlobalSettingsFromFiles();
  const g = runtimeGlobalSettings;

  const pick = (primary: string | undefined, fallback: string | undefined): string =>
    (primary && primary.trim().length > 0 ? primary : fallback ?? "").trim();

  const customPresets =
    parsePresetsJsonString(g.presetsJson) ?? parsePresetsJsonString(seed.presetsJson);

  return {
    switchbot: {
      token: pick(g.switchbotToken, seed.switchbotToken),
      secret: pick(g.switchbotSecret, seed.switchbotSecret),
      ceilingLightId: pick(g.switchbotCeilingLightId, seed.switchbotCeilingLightId),
      floorLampId: pick(g.switchbotFloorLampId, seed.switchbotFloorLampId),
      co2DeviceId: pick(g.switchbotCo2DeviceId, seed.switchbotCo2DeviceId),
      acDeviceId: pick(g.switchbotAcDeviceId, seed.switchbotAcDeviceId),
    },
    tapo: {
      email: pick(g.tapoEmail, seed.tapoEmail),
      password:
        g.tapoPassword && g.tapoPassword.length > 0
          ? g.tapoPassword
          : (seed.tapoPassword ?? ""),
      deviceIp: pick(g.tapoDeviceIp, seed.tapoDeviceIp),
      deviceMac: pick(g.tapoDeviceMac, seed.tapoDeviceMac),
    },
    natureRemo: {
      token: pick(g.natureRemoToken, seed.natureRemoToken),
      acApplianceId: pick(g.natureRemoAcApplianceId, seed.natureRemoAcApplianceId),
    },
    presets: mergePresetsWithDefaults(customPresets ?? undefined),
  };
}
