import { NatureRemoClient } from "./clients/nature-remo.ts";
import { SwitchBotClient, type SwitchBotAcMode } from "./clients/switchbot.ts";
import { TapoLocalClient } from "./clients/tapo.ts";
import {
  loadAppConfig,
  updateRuntimeGlobalSettings,
  type AppConfig,
  type LightTargetPreset,
} from "./config.ts";

export type LightTarget = "all" | "ceiling" | "floor" | "tapo";
export type AcOperationMode = "cool" | "warm" | "dry" | "auto";
export type RoomMacroType = "all-off" | "leave-clean" | "welcome-work";

export interface Co2SensorReading {
  co2: number;
  temperature: number;
  humidity: number;
  battery?: number;
  fetchedAt: number;
}

export interface ExecutionSummary {
  succeeded: string[];
  failed: Array<{ target: string; reason: string }>;
  skipped: string[];
}

export interface AirconLiveStatus {
  power: boolean;
  mode: AcOperationMode;
  temperature: number;
  roomTemp?: number;
}

export interface LightLiveStatus {
  isOn: boolean;
  brightness?: number;
  colorTemp?: number;
}

export class SmartHomeController {
  private cachedRemoAcId: string | undefined;
  private cachedCo2DeviceId: string | undefined;
  private cachedCo2Reading: Co2SensorReading | null = null;
  private co2InFlight: Promise<Co2SensorReading> | null = null;

  getConfig(): AppConfig {
    return loadAppConfig();
  }

  listPresets(): Array<{ id: string; label: string }> {
    const config = this.getConfig();
    return Object.entries(config.presets).map(([id, spec]) => ({
      id,
      label: spec.label || id,
    }));
  }

  private getSwitchBot(config: AppConfig): SwitchBotClient | null {
    if (!config.switchbot.token || !config.switchbot.secret) {
      return null;
    }
    return new SwitchBotClient({
      token: config.switchbot.token,
      secret: config.switchbot.secret,
    });
  }

  private async connectTapo(config: AppConfig): Promise<TapoLocalClient> {
    return TapoLocalClient.connect(config.tapo.deviceIp, config.tapo.email, config.tapo.password, {
      mac: config.tapo.deviceMac,
      onIpResolved: (resolvedIp, resolvedMac) => {
        void updateRuntimeGlobalSettings({
          tapoDeviceIp: resolvedIp,
          ...(resolvedMac ? { tapoDeviceMac: resolvedMac } : {}),
        });
      },
    });
  }

  async getLightStatus(target: LightTarget): Promise<LightLiveStatus | null> {
    const config = this.getConfig();

    // ローカル LAN で高速かつ API レート制限を消費しない Tapo を優先参照（all / tapo 時）
    if ((target === "tapo" || target === "all") && config.tapo.email && config.tapo.password) {
      try {
        const tapo = await this.connectTapo(config);
        const info = await tapo.getDeviceInfo();
        return {
          isOn: Boolean(info.device_on),
          brightness: typeof info.brightness === "number" ? info.brightness : undefined,
        };
      } catch {
        if (target === "tapo") return null;
      }
    }

    const sb = this.getSwitchBot(config);
    if (!sb) return null;

    const deviceId =
      target === "floor"
        ? config.switchbot.floorLampId
        : config.switchbot.ceilingLightId || config.switchbot.floorLampId;
    if (!deviceId) return null;

    try {
      const st = await sb.getDeviceStatus(deviceId);
      return {
        isOn: String(st.power ?? "").toLowerCase() === "on",
        brightness:
          typeof st.brightness === "number" && st.brightness > 0 ? st.brightness : undefined,
        colorTemp:
          typeof st.colorTemperature === "number" && st.colorTemperature >= 2700
            ? st.colorTemperature
            : undefined,
      };
    } catch {
      return null;
    }
  }

  private async applySwitchBotLight(
    client: SwitchBotClient,
    deviceId: string,
    spec: LightTargetPreset,
  ): Promise<void> {
    if (!spec.on) {
      await client.turnOff(deviceId);
      return;
    }
    await client.turnOn(deviceId);
    if (spec.color) {
      await client.setColor(deviceId, spec.color);
    } else if (spec.colorTemp !== undefined) {
      await client.setColorTemperature(deviceId, spec.colorTemp);
    }
    if (spec.brightness !== undefined) {
      await client.setBrightness(deviceId, spec.brightness);
    }
  }

  private async applyTapoLight(
    config: AppConfig,
    spec: LightTargetPreset,
  ): Promise<void> {
    const client = await this.connectTapo(config);
    if (!spec.on) {
      await client.turnOff();
      return;
    }
    if (spec.color) {
      await client.setColorHex(spec.color, spec.brightness);
    } else if (spec.brightness !== undefined) {
      await client.setBrightness(spec.brightness);
    } else {
      await client.turnOn();
    }
  }

  async applyLightPreset(presetId: string): Promise<ExecutionSummary> {
    const config = this.getConfig();
    const preset = config.presets[presetId];
    if (!preset) {
      throw new Error(`未定義の照明プリセットです: "${presetId}"`);
    }

    const summary: ExecutionSummary = { succeeded: [], failed: [], skipped: [] };
    const tasks: Array<Promise<void>> = [];
    const sb = this.getSwitchBot(config);

    if (preset.ceiling) {
      const spec = preset.ceiling;
      if (!sb || !config.switchbot.ceilingLightId) {
        summary.skipped.push("ceiling");
      } else {
        tasks.push(
          this.applySwitchBotLight(sb, config.switchbot.ceilingLightId, spec)
            .then(() => {
              summary.succeeded.push("ceiling");
            })
            .catch((err) => {
              summary.failed.push({
                target: "ceiling",
                reason: err instanceof Error ? err.message : String(err),
              });
            }),
        );
      }
    }

    if (preset.floor) {
      const spec = preset.floor;
      if (!sb || !config.switchbot.floorLampId) {
        summary.skipped.push("floor");
      } else {
        tasks.push(
          this.applySwitchBotLight(sb, config.switchbot.floorLampId, spec)
            .then(() => {
              summary.succeeded.push("floor");
            })
            .catch((err) => {
              summary.failed.push({
                target: "floor",
                reason: err instanceof Error ? err.message : String(err),
              });
            }),
        );
      }
    }

    if (preset.tapo) {
      const spec = preset.tapo;
      if (!config.tapo.email || !config.tapo.password) {
        summary.skipped.push("tapo");
      } else {
        tasks.push(
          this.applyTapoLight(config, spec)
            .then(() => {
              summary.succeeded.push("tapo");
            })
            .catch((err) => {
              summary.failed.push({
                target: "tapo",
                reason: err instanceof Error ? err.message : String(err),
              });
            }),
        );
      }
    }

    await Promise.all(tasks);

    if (summary.succeeded.length === 0 && summary.failed.length === 0) {
      throw new Error(
        "操作対象のライト設定 (.env) が未入力です。SWITCHBOT_* または TAPO_* を設定してください。",
      );
    }

    return summary;
  }

  async setLightsPower(target: LightTarget, on: boolean): Promise<ExecutionSummary> {
    const config = this.getConfig();
    const sb = this.getSwitchBot(config);
    const summary: ExecutionSummary = { succeeded: [], failed: [], skipped: [] };
    const tasks: Array<Promise<void>> = [];

    const includeCeiling = target === "all" || target === "ceiling";
    const includeFloor = target === "all" || target === "floor";
    const includeTapo = target === "all" || target === "tapo";

    if (includeCeiling) {
      if (!sb || !config.switchbot.ceilingLightId) {
        summary.skipped.push("ceiling");
      } else {
        const id = config.switchbot.ceilingLightId;
        tasks.push(
          (on ? sb.turnOn(id) : sb.turnOff(id))
            .then(() => {
              summary.succeeded.push("ceiling");
            })
            .catch((err) => {
              summary.failed.push({
                target: "ceiling",
                reason: err instanceof Error ? err.message : String(err),
              });
            }),
        );
      }
    }

    if (includeFloor) {
      if (!sb || !config.switchbot.floorLampId) {
        summary.skipped.push("floor");
      } else {
        const id = config.switchbot.floorLampId;
        tasks.push(
          (on ? sb.turnOn(id) : sb.turnOff(id))
            .then(() => {
              summary.succeeded.push("floor");
            })
            .catch((err) => {
              summary.failed.push({
                target: "floor",
                reason: err instanceof Error ? err.message : String(err),
              });
            }),
        );
      }
    }

    if (includeTapo) {
      if (!config.tapo.email || !config.tapo.password) {
        summary.skipped.push("tapo");
      } else {
        tasks.push(
          this.connectTapo(config)
            .then((tapo) => (on ? tapo.turnOn() : tapo.turnOff()))
            .then(() => {
              summary.succeeded.push("tapo");
            })
            .catch((err) => {
              summary.failed.push({
                target: "tapo",
                reason: err instanceof Error ? err.message : String(err),
              });
            }),
        );
      }
    }

    await Promise.all(tasks);

    if (summary.succeeded.length === 0 && summary.failed.length === 0) {
      throw new Error("対象ライトの認証情報・デバイス ID が .env に設定されていません。");
    }

    return summary;
  }

  async setLightsBrightness(target: LightTarget, brightness: number): Promise<ExecutionSummary> {
    const clamped = Math.max(1, Math.min(100, Math.round(brightness)));
    const config = this.getConfig();
    const sb = this.getSwitchBot(config);
    const summary: ExecutionSummary = { succeeded: [], failed: [], skipped: [] };
    const tasks: Array<Promise<void>> = [];

    const includeCeiling = target === "all" || target === "ceiling";
    const includeFloor = target === "all" || target === "floor";
    const includeTapo = target === "all" || target === "tapo";

    if (includeCeiling) {
      if (!sb || !config.switchbot.ceilingLightId) {
        summary.skipped.push("ceiling");
      } else {
        tasks.push(
          sb
            .setBrightness(config.switchbot.ceilingLightId, clamped)
            .then(() => {
              summary.succeeded.push("ceiling");
            })
            .catch((err) => {
              summary.failed.push({
                target: "ceiling",
                reason: err instanceof Error ? err.message : String(err),
              });
            }),
        );
      }
    }

    if (includeFloor) {
      if (!sb || !config.switchbot.floorLampId) {
        summary.skipped.push("floor");
      } else {
        tasks.push(
          sb
            .setBrightness(config.switchbot.floorLampId, clamped)
            .then(() => {
              summary.succeeded.push("floor");
            })
            .catch((err) => {
              summary.failed.push({
                target: "floor",
                reason: err instanceof Error ? err.message : String(err),
              });
            }),
        );
      }
    }

    if (includeTapo) {
      if (!config.tapo.email || !config.tapo.password) {
        summary.skipped.push("tapo");
      } else {
        tasks.push(
          this.connectTapo(config)
            .then((tapo) => tapo.setBrightness(clamped))
            .then(() => {
              summary.succeeded.push("tapo");
            })
            .catch((err) => {
              summary.failed.push({
                target: "tapo",
                reason: err instanceof Error ? err.message : String(err),
              });
            }),
        );
      }
    }

    await Promise.all(tasks);

    if (summary.succeeded.length === 0 && summary.failed.length === 0) {
      throw new Error("対象ライトの認証情報・デバイス ID が .env に設定されていません。");
    }

    return summary;
  }

  async setLightsColorTemperature(target: LightTarget, kelvin: number): Promise<ExecutionSummary> {
    const clamped = Math.max(2700, Math.min(6500, Math.round(kelvin)));
    const config = this.getConfig();
    const sb = this.getSwitchBot(config);
    const summary: ExecutionSummary = { succeeded: [], failed: [], skipped: [] };
    const tasks: Array<Promise<void>> = [];

    const includeCeiling = target === "all" || target === "ceiling";
    const includeFloor = target === "all" || target === "floor";
    const includeTapo = target === "all" || target === "tapo";

    if (includeCeiling) {
      if (!sb || !config.switchbot.ceilingLightId) {
        summary.skipped.push("ceiling");
      } else {
        tasks.push(
          sb
            .setColorTemperature(config.switchbot.ceilingLightId, clamped)
            .then(() => {
              summary.succeeded.push("ceiling");
            })
            .catch((err) => {
              summary.failed.push({
                target: "ceiling",
                reason: err instanceof Error ? err.message : String(err),
              });
            }),
        );
      }
    }

    if (includeFloor) {
      if (!sb || !config.switchbot.floorLampId) {
        summary.skipped.push("floor");
      } else {
        tasks.push(
          sb
            .setColorTemperature(config.switchbot.floorLampId, clamped)
            .then(() => {
              summary.succeeded.push("floor");
            })
            .catch((err) => {
              summary.failed.push({
                target: "floor",
                reason: err instanceof Error ? err.message : String(err),
              });
            }),
        );
      }
    }

    if (includeTapo) {
      if (!config.tapo.email || !config.tapo.password) {
        summary.skipped.push("tapo");
      } else {
        tasks.push(
          this.connectTapo(config)
            .then((tapo) => tapo.setColorTemperatureApprox(clamped))
            .then(() => {
              summary.succeeded.push("tapo");
            })
            .catch((err) => {
              summary.failed.push({
                target: "tapo",
                reason: err instanceof Error ? err.message : String(err),
              });
            }),
        );
      }
    }

    await Promise.all(tasks);

    if (summary.succeeded.length === 0 && summary.failed.length === 0) {
      throw new Error("対象ライトの認証情報・デバイス ID が .env に設定されていません。");
    }

    return summary;
  }

  async getCo2Status(options?: { force?: boolean; maxAgeMs?: number }): Promise<Co2SensorReading> {
    const maxAgeMs = options?.maxAgeMs ?? 60_000;
    if (
      !options?.force &&
      this.cachedCo2Reading &&
      Date.now() - this.cachedCo2Reading.fetchedAt < maxAgeMs
    ) {
      return this.cachedCo2Reading;
    }

    if (this.co2InFlight) {
      return this.co2InFlight;
    }

    this.co2InFlight = (async () => {
      const config = this.getConfig();
      const sb = this.getSwitchBot(config);
      if (!sb) {
        throw new Error("SwitchBot の認証情報が未設定です。");
      }

      let deviceId = config.switchbot.co2DeviceId || this.cachedCo2DeviceId || "";
      if (!deviceId) {
        const { deviceList } = await sb.listDevices();
        const found = deviceList.find(
          (d) => /co2|meter/i.test(d.deviceType) || /CO2/i.test(d.deviceName),
        );
        if (!found) {
          throw new Error("SwitchBot CO2センサー（温湿度計）が見つかりません。");
        }
        deviceId = found.deviceId;
        this.cachedCo2DeviceId = deviceId;
      }

      const raw = await sb.getDeviceStatus(deviceId);
      const reading: Co2SensorReading = {
        co2: Number(raw.CO2 ?? raw.co2 ?? 0),
        temperature: Number(raw.temperature ?? 0),
        humidity: Number(raw.humidity ?? 0),
        battery: typeof raw.battery === "number" ? raw.battery : undefined,
        fetchedAt: Date.now(),
      };
      this.cachedCo2Reading = reading;
      return reading;
    })().finally(() => {
      this.co2InFlight = null;
    });

    return this.co2InFlight;
  }

  private async triggerRemoApplianceSignal(
    nicknamePattern: RegExp,
    signalNamePattern: RegExp,
  ): Promise<void> {
    const config = this.getConfig();
    if (!config.natureRemo.token) {
      throw new Error("NATURE_REMO_TOKEN が未設定です。");
    }
    const remo = new NatureRemoClient(config.natureRemo.token);
    const appliances = await remo.listAppliances();
    const targetApp = appliances.find((a) => nicknamePattern.test(a.nickname));
    if (!targetApp) {
      throw new Error(`Nature Remo に該当家電 (${nicknamePattern}) が見つかりません。`);
    }
    const sig = (targetApp.signals ?? []).find((s) => signalNamePattern.test(s.name));
    if (!sig) {
      throw new Error(`${targetApp.nickname} に該当ボタン (${signalNamePattern}) が見つかりません。`);
    }
    await remo.sendSignal(sig.id);
  }

  async runRoomMacro(
    macroType: RoomMacroType,
    options?: { acMode?: AcOperationMode; acTemp?: number },
  ): Promise<ExecutionSummary> {
    const summary: ExecutionSummary = { succeeded: [], failed: [], skipped: [] };

    if (macroType === "all-off" || macroType === "leave-clean") {
      const jobs: Array<Promise<void>> = [
        this.setLightsPower("all", false)
          .then((res) => {
            summary.succeeded.push(...res.succeeded);
            summary.failed.push(...res.failed);
            summary.skipped.push(...res.skipped);
          })
          .catch((err) => {
            summary.failed.push({
              target: "lights",
              reason: err instanceof Error ? err.message : String(err),
            });
          }),
        this.setAircon({ power: false, mode: "warm", temperature: 23 })
          .then(() => {
            summary.succeeded.push("aircon");
          })
          .catch((err) => {
            summary.failed.push({
              target: "aircon",
              reason: err instanceof Error ? err.message : String(err),
            });
          }),
      ];

      if (macroType === "leave-clean") {
        jobs.push(
          this.triggerRemoApplianceSignal(/eufy/i, /オン|on|start/i)
            .then(() => {
              summary.succeeded.push("eufy");
            })
            .catch((err) => {
              summary.failed.push({
                target: "eufy",
                reason: err instanceof Error ? err.message : String(err),
              });
            }),
        );
      }

      await Promise.all(jobs);
      return summary;
    }

    // welcome-work: 作業照明 ON + エアコン ON
    const acMode = options?.acMode ?? "warm";
    const acTemp = options?.acTemp ?? 22;
    await Promise.all([
      this.applyLightPreset("work")
        .then((res) => {
          summary.succeeded.push(...res.succeeded);
          summary.failed.push(...res.failed);
          summary.skipped.push(...res.skipped);
        })
        .catch((err) => {
          summary.failed.push({
            target: "lights",
            reason: err instanceof Error ? err.message : String(err),
          });
        }),
      this.setAircon({ power: true, mode: acMode, temperature: acTemp })
        .then(() => {
          summary.succeeded.push("aircon");
        })
        .catch((err) => {
          summary.failed.push({
            target: "aircon",
            reason: err instanceof Error ? err.message : String(err),
          });
        }),
    ]);

    return summary;
  }

  async getAirconStatus(): Promise<AirconLiveStatus | null> {
    const config = this.getConfig();
    if (!config.natureRemo.token) {
      return null;
    }

    const remo = new NatureRemoClient(config.natureRemo.token);
    const [devices, appliances] = await Promise.all([
      remo.listDevices(),
      remo.listAppliances(),
    ]);

    const targetId = config.natureRemo.acApplianceId || this.cachedRemoAcId;
    const ac = targetId
      ? appliances.find((a) => a.id === targetId) ?? appliances.find((a) => a.type === "AC")
      : appliances.find((a) => a.type === "AC");

    if (!ac) {
      return null;
    }
    this.cachedRemoAcId = ac.id;

    const hostDevice = devices.find((d) => d.id === ac.device.id) ?? devices[0];
    const roomTemp = hostDevice?.newest_events?.te?.val;

    const rawMode = ac.settings?.mode ?? "cool";
    const mode: AcOperationMode =
      rawMode === "warm" || rawMode === "cool" || rawMode === "dry" || rawMode === "auto"
        ? rawMode
        : "cool";
    const parsedTemp = Number(ac.settings?.temp);
    const temperature =
      mode === "auto"
        ? 25
        : Number.isFinite(parsedTemp) && parsedTemp >= 16 && parsedTemp <= 32
          ? Math.round(parsedTemp)
          : 25;
    const power = ac.settings ? ac.settings.button !== "power-off" : false;

    return {
      power,
      mode,
      temperature,
      roomTemp,
    };
  }

  async setAircon(options: {
    power: boolean;
    mode: AcOperationMode;
    temperature: number;
  }): Promise<void> {
    const config = this.getConfig();
    const temp = Math.max(16, Math.min(32, Math.round(options.temperature)));

    // 1. Nature Remo が設定されていれば優先使用
    if (config.natureRemo.token) {
      const remo = new NatureRemoClient(config.natureRemo.token);
      let applianceId = config.natureRemo.acApplianceId || this.cachedRemoAcId || "";
      if (!applianceId) {
        const appliances = await remo.listAppliances();
        const ac = appliances.find((a) => a.type === "AC");
        if (!ac) {
          throw new Error("Nature Remo にエアコン (type=AC) が登録されていません。");
        }
        applianceId = ac.id;
        this.cachedRemoAcId = applianceId;
      }

      if (!options.power) {
        await remo.turnOffAircon(applianceId);
      } else {
        // 実機の auto モードは相対温度 (-3〜3) 仕様のため、auto 時は "0" を送る
        const tempParam =
          options.mode === "auto"
            ? options.temperature >= -3 && options.temperature <= 3
              ? String(Math.round(options.temperature))
              : "0"
            : String(temp);
        await remo.updateAirconSettings(applianceId, {
          operation_mode: options.mode,
          temperature: tempParam,
          button: "",
        });
      }
      return;
    }

    // 2. SwitchBot 赤外線エアコン ID が設定されていれば SwitchBot API 経由で送信
    const sb = this.getSwitchBot(config);
    if (sb && config.switchbot.acDeviceId) {
      const sbMode: SwitchBotAcMode = options.mode === "warm" ? "heat" : options.mode;
      await sb.setInfraredAirConditioner(config.switchbot.acDeviceId, {
        temperature: temp,
        mode: sbMode,
        power: options.power ? "on" : "off",
      });
      return;
    }

    throw new Error(
      "エアコンの認証情報が未設定です (.env の NATURE_REMO_TOKEN または SWITCHBOT_AC_DEVICE_ID)。",
    );
  }
}

export const smartHome = new SmartHomeController();
