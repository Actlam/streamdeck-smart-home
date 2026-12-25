const NATURE_REMO_API_BASE = "https://api.nature.global";

export interface NatureRemoSensorValue {
  val: number;
  created_at: string;
}

export interface NatureRemoDevice {
  id: string;
  name: string;
  firmware_version: string;
  mac_address: string;
  serial_number: string;
  online?: boolean;
  newest_events?: {
    te?: NatureRemoSensorValue;
    hu?: NatureRemoSensorValue;
    il?: NatureRemoSensorValue;
  };
}

export interface NatureRemoAirconModeRange {
  temp: string[];
  vol: string[];
  dir: string[];
  dirh?: string[];
}

export interface NatureRemoAirconSettings {
  temp: string;
  temp_unit: string;
  mode: string;
  vol: string;
  dir: string;
  dirh: string;
  button: string;
  updated_at: string;
}

export interface NatureRemoSignal {
  id: string;
  name: string;
  image: string;
}

export interface NatureRemoAppliance {
  id: string;
  nickname: string;
  type: string;
  device: {
    id: string;
    name: string;
  };
  settings?: NatureRemoAirconSettings;
  signals?: NatureRemoSignal[];
  aircon?: {
    range: {
      modes: Record<string, NatureRemoAirconModeRange>;
      fixedButtons: string[];
    };
  };
}

export class NatureRemoClient {
  private readonly token: string;

  constructor(token: string) {
    this.token = token.trim();
    if (!this.token) {
      throw new Error("NATURE_REMO_TOKEN が必要です。");
    }
  }

  private async request<T>(path: string, init?: RequestInit): Promise<T> {
    const response = await fetch(`${NATURE_REMO_API_BASE}${path}`, {
      ...init,
      headers: {
        Authorization: `Bearer ${this.token}`,
        Accept: "application/json",
        ...(init?.headers ?? {}),
      },
      signal: AbortSignal.timeout(10_000),
    });

    const text = await response.text();
    if (!response.ok) {
      throw new Error(`Nature Remo API エラー (HTTP ${response.status}): ${text}`);
    }

    return JSON.parse(text) as T;
  }

  async listDevices(): Promise<NatureRemoDevice[]> {
    return this.request<NatureRemoDevice[]>("/1/devices");
  }

  async listAppliances(): Promise<NatureRemoAppliance[]> {
    return this.request<NatureRemoAppliance[]>("/1/appliances");
  }

  async updateAirconSettings(
    applianceId: string,
    params: {
      operation_mode?: string;
      temperature?: string;
      air_volume?: string;
      air_direction?: string;
      button?: string;
    },
  ): Promise<NatureRemoAirconSettings> {
    const form = new URLSearchParams();
    for (const [key, val] of Object.entries(params)) {
      if (val !== undefined) {
        form.set(key, val);
      }
    }

    return this.request<NatureRemoAirconSettings>(
      `/1/appliances/${encodeURIComponent(applianceId)}/aircon_settings`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: form.toString(),
      },
    );
  }

  async turnOffAircon(applianceId: string): Promise<NatureRemoAirconSettings> {
    return this.updateAirconSettings(applianceId, { button: "power-off" });
  }

  async sendSignal(signalId: string): Promise<void> {
    await this.request<Record<string, unknown>>(
      `/1/signals/${encodeURIComponent(signalId)}/send`,
      { method: "POST" },
    );
  }
}
