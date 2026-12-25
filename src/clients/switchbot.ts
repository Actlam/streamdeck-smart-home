import { createHmac, randomUUID } from "node:crypto";

const SWITCHBOT_API_BASE = "https://api.switch-bot.com/v1.1";

export interface SwitchBotCredentials {
  token: string;
  secret: string;
}

export interface SwitchBotDevice {
  deviceId: string;
  deviceName: string;
  deviceType: string;
  enableCloudService?: boolean;
  hubDeviceId?: string;
}

export interface SwitchBotInfraredRemote {
  deviceId: string;
  deviceName: string;
  remoteType: string;
  hubDeviceId: string;
}

export interface SwitchBotDeviceListBody {
  deviceList: SwitchBotDevice[];
  infraredRemoteList: SwitchBotInfraredRemote[];
}

interface SwitchBotEnvelope<T> {
  statusCode: number;
  message: string;
  body: T;
}

export type SwitchBotAcMode = "auto" | "cool" | "dry" | "fan" | "heat";

const AC_MODE_NUMBER: Record<SwitchBotAcMode, number> = {
  auto: 1,
  cool: 2,
  dry: 3,
  fan: 4,
  heat: 5,
};

export function normalizeRgbString(input: string): string {
  const trimmed = input.trim();
  const hexMatch = /^#?([0-9a-fA-F]{2})([0-9a-fA-F]{2})([0-9a-fA-F]{2})$/.exec(trimmed);
  if (hexMatch) {
    const r = Number.parseInt(hexMatch[1], 16);
    const g = Number.parseInt(hexMatch[2], 16);
    const b = Number.parseInt(hexMatch[3], 16);
    return `${r}:${g}:${b}`;
  }

  const rgbMatch = /^(\d{1,3}):(\d{1,3}):(\d{1,3})$/.exec(trimmed);
  if (rgbMatch) {
    const parts = [rgbMatch[1], rgbMatch[2], rgbMatch[3]].map((v) => Number.parseInt(v, 10));
    if (parts.every((n) => n >= 0 && n <= 255)) {
      return `${parts[0]}:${parts[1]}:${parts[2]}`;
    }
  }

  throw new Error(
    `色の指定形式が不正です: "${input}"（"#FF8800" または "255:136:0" の形式で指定してください）`,
  );
}

export class SwitchBotClient {
  private readonly token: string;
  private readonly secret: string;

  constructor(credentials: SwitchBotCredentials) {
    this.token = credentials.token.trim();
    this.secret = credentials.secret.trim();
    if (!this.token || !this.secret) {
      throw new Error("SWITCHBOT_TOKEN と SWITCHBOT_SECRET の両方が必要です。");
    }
  }

  private buildHeaders(): Record<string, string> {
    const t = String(Date.now());
    const nonce = randomUUID();
    const sign = createHmac("sha256", this.secret)
      .update(this.token + t + nonce, "utf8")
      .digest("base64")
      .toUpperCase();

    return {
      Authorization: this.token,
      sign,
      t,
      nonce,
      "Content-Type": "application/json; charset=utf8",
    };
  }

  private async request<T>(path: string, init?: RequestInit): Promise<T> {
    const response = await fetch(`${SWITCHBOT_API_BASE}${path}`, {
      ...init,
      headers: {
        ...this.buildHeaders(),
        ...(init?.headers ?? {}),
      },
      signal: AbortSignal.timeout(10_000),
    });

    const text = await response.text();
    let parsed: SwitchBotEnvelope<T> | undefined;
    try {
      parsed = JSON.parse(text) as SwitchBotEnvelope<T>;
    } catch {
      throw new Error(`SwitchBot API HTTP ${response.status}: ${text}`);
    }

    if (!response.ok || parsed.statusCode !== 100) {
      throw new Error(
        `SwitchBot API エラー (HTTP ${response.status}, statusCode=${parsed.statusCode}): ${parsed.message}`,
      );
    }

    return parsed.body;
  }

  async listDevices(): Promise<SwitchBotDeviceListBody> {
    return this.request<SwitchBotDeviceListBody>("/devices");
  }

  async getDeviceStatus(deviceId: string): Promise<Record<string, unknown>> {
    return this.request<Record<string, unknown>>(
      `/devices/${encodeURIComponent(deviceId)}/status`,
    );
  }

  async sendCommand(
    deviceId: string,
    command: string,
    parameter: unknown = "default",
    commandType: "command" | "customize" = "command",
  ): Promise<Record<string, unknown>> {
    return this.request<Record<string, unknown>>(
      `/devices/${encodeURIComponent(deviceId)}/commands`,
      {
        method: "POST",
        body: JSON.stringify({
          command,
          parameter,
          commandType,
        }),
      },
    );
  }

  async turnOn(deviceId: string): Promise<void> {
    await this.sendCommand(deviceId, "turnOn", "default");
  }

  async turnOff(deviceId: string): Promise<void> {
    await this.sendCommand(deviceId, "turnOff", "default");
  }

  async toggle(deviceId: string): Promise<void> {
    await this.sendCommand(deviceId, "toggle", "default");
  }

  async setBrightness(deviceId: string, brightness: number): Promise<void> {
    if (!Number.isFinite(brightness) || brightness < 1 || brightness > 100) {
      throw new Error(`明るさは 1〜100 の範囲で指定してください（指定値: ${brightness}）`);
    }
    await this.sendCommand(deviceId, "setBrightness", Math.round(brightness));
  }

  async setColorTemperature(deviceId: string, kelvin: number): Promise<void> {
    if (!Number.isFinite(kelvin) || kelvin < 2700 || kelvin > 6500) {
      throw new Error(`色温度は 2700〜6500 (K) の範囲で指定してください（指定値: ${kelvin}）`);
    }
    await this.sendCommand(deviceId, "setColorTemperature", Math.round(kelvin));
  }

  async setColor(deviceId: string, hexOrRgb: string): Promise<void> {
    const rgb = normalizeRgbString(hexOrRgb);
    await this.sendCommand(deviceId, "setColor", rgb);
  }

  async setInfraredAirConditioner(
    deviceId: string,
    options: {
      temperature: number;
      mode: SwitchBotAcMode;
      fanSpeed?: 1 | 2 | 3 | 4;
      power?: "on" | "off";
    },
  ): Promise<void> {
    const modeNum = AC_MODE_NUMBER[options.mode];
    const fan = options.fanSpeed ?? 1;
    const power = options.power ?? "on";
    const temp = Math.round(options.temperature);
    await this.sendCommand(deviceId, "setAll", `${temp},${modeNum},${fan},${power}`);
  }
}
