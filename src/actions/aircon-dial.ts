import streamDeck, {
  SingletonAction,
  type DialDownEvent,
  type DialRotateEvent,
  type DidReceiveSettingsEvent,
  type TouchTapEvent,
  type WillAppearEvent,
  type WillDisappearEvent,
} from "@elgato/streamdeck";
import { smartHome, type AcOperationMode } from "../controller.ts";
import { KeyedDebouncer } from "../utils/debounce.ts";
import { FONT_STACK, FULL_CANVAS_LAYOUT, svgToDataUrl } from "../utils/visuals.ts";

export type AirconDialSettings = {
  mode?: AcOperationMode;
  temperature?: number;
  power?: boolean;
  roomTemp?: number;
};

const MODES: AcOperationMode[] = ["cool", "warm", "dry", "auto"];

const MODE_META: Record<AcOperationMode, { label: string; color: string }> = {
  warm: { label: "暖房", color: "#FB923C" },
  cool: { label: "冷房", color: "#38BDF8" },
  dry: { label: "除湿", color: "#2DD4BF" },
  auto: { label: "自動", color: "#A78BFA" },
};

const MIN_TEMP = 16;
const MAX_TEMP = 32;

function renderAirconDialCanvas(
  state: Required<Omit<AirconDialSettings, "roomTemp">> & { roomTemp?: number },
): string {
  const meta = MODE_META[state.mode];
  const accent = state.power ? meta.color : "#64748B";
  const roomText =
    state.roomTemp !== undefined ? `室 ${state.roomTemp.toFixed(1)}°` : "";

  const mainValue = !state.power
    ? "OFF"
    : state.mode === "auto"
      ? "自動"
      : `${state.temperature}°`;

  const ratio = !state.power
    ? 0
    : state.mode === "auto"
      ? 0.5
      : (state.temperature - MIN_TEMP) / (MAX_TEMP - MIN_TEMP);
  const barWidth = 168;
  const fillWidth = Math.max(0, Math.min(barWidth, Math.round(barWidth * ratio)));

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100" viewBox="0 0 200 100">
    <rect x="2" y="2" width="196" height="96" rx="14" fill="#0F172A" stroke="${state.power ? meta.color : "#334155"}" stroke-opacity="${state.power ? "0.6" : "1"}" stroke-width="2"/>
    <rect x="14" y="10" width="52" height="22" rx="11" fill="${accent}" fill-opacity="0.22" stroke="${accent}" stroke-width="1.5"/>
    <text x="40" y="25" text-anchor="middle" fill="${accent}" font-family="${FONT_STACK}" font-size="14" font-weight="800">${meta.label}</text>
    <text x="184" y="25" text-anchor="end" fill="#94A3B8" font-family="${FONT_STACK}" font-size="15" font-weight="700">${roomText}</text>
    <text x="100" y="67" text-anchor="middle" fill="${state.power ? "#FFFFFF" : "#64748B"}" font-family="${FONT_STACK}" font-size="36" font-weight="800">${mainValue}</text>
    <rect x="16" y="81" width="${barWidth}" height="8" rx="4" fill="#1E293B"/>
    ${fillWidth > 0 ? `<rect x="16" y="81" width="${fillWidth}" height="8" rx="4" fill="${meta.color}"/>` : ""}
  </svg>`;

  return svgToDataUrl(svg);
}

export class AirconDialAction extends SingletonAction<AirconDialSettings> {
  override readonly manifestId = "com.actlam.smart-home.aircon-dial";
  private readonly debouncer = new KeyedDebouncer(450);
  private readonly syncTimers = new Map<string, ReturnType<typeof setInterval>>();

  private normalizeSettings(
    raw: AirconDialSettings,
  ): Required<Omit<AirconDialSettings, "roomTemp">> & { roomTemp?: number } {
    const mode: AcOperationMode =
      raw.mode && MODES.includes(raw.mode) ? raw.mode : "cool";
    const temperature = Number.isFinite(Number(raw.temperature))
      ? Math.max(MIN_TEMP, Math.min(MAX_TEMP, Math.round(Number(raw.temperature))))
      : 26;
    const power = raw.power ?? false;
    const roomTemp =
      typeof raw.roomTemp === "number" && Number.isFinite(raw.roomTemp) ? raw.roomTemp : undefined;
    return { mode, temperature, power, roomTemp };
  }

  private async updateDialFeedback(
    action: WillAppearEvent<AirconDialSettings>["action"],
    state: ReturnType<AirconDialAction["normalizeSettings"]>,
  ): Promise<void> {
    if (!action.isDial()) {
      return;
    }
    await action.setFeedback({
      canvas: renderAirconDialCanvas(state),
    });
  }

  private scheduleSend(
    action:
      | DialRotateEvent<AirconDialSettings>["action"]
      | TouchTapEvent<AirconDialSettings>["action"],
    state: ReturnType<AirconDialAction["normalizeSettings"]>,
  ): void {
    this.debouncer.schedule(action.id, async () => {
      try {
        await smartHome.setAircon(state);
      } catch (error) {
        streamDeck.logger.error(
          `AirconDial send error: ${error instanceof Error ? error.message : String(error)}`,
        );
        await action.showAlert();
      }
    });
  }

  private async syncLiveStatus(
    action: WillAppearEvent<AirconDialSettings>["action"],
    baseState: ReturnType<AirconDialAction["normalizeSettings"]>,
  ): Promise<void> {
    try {
      const live = await smartHome.getAirconStatus();
      if (live) {
        const synced = this.normalizeSettings({
          ...baseState,
          power: live.power,
          mode: live.mode,
          temperature: live.mode === "auto" ? baseState.temperature : live.temperature,
          roomTemp: live.roomTemp,
        });
        await action.setSettings(synced);
        await this.updateDialFeedback(action, synced);
      }
    } catch {
      // ignore offline
    }
  }

  override async onWillAppear(ev: WillAppearEvent<AirconDialSettings>): Promise<void> {
    const state = this.normalizeSettings(ev.payload.settings);
    await ev.action.setSettings(state);
    if (ev.action.isDial()) {
      await ev.action.setFeedbackLayout(FULL_CANVAS_LAYOUT);
      await ev.action.setTriggerDescription({
        rotate: "温度 ±1°",
        push: "ON / OFF",
        touch: "モード切替",
      });
    }
    await this.updateDialFeedback(ev.action, state);

    const prevTimer = this.syncTimers.get(ev.action.id);
    if (prevTimer !== undefined) {
      clearInterval(prevTimer);
    }
    const timer = setInterval(() => {
      void (async () => {
        try {
          const cur = await ev.action.getSettings();
          await this.syncLiveStatus(ev.action, this.normalizeSettings(cur));
        } catch {
          // スリープ中や USB 切断時の getSettings タイムアウトを無視
        }
      })();
    }, 5 * 60_000);
    this.syncTimers.set(ev.action.id, timer);

    await this.syncLiveStatus(ev.action, state);
  }

  override onWillDisappear(ev: WillDisappearEvent<AirconDialSettings>): void {
    this.debouncer.cancel(ev.action.id);
    const prevTimer = this.syncTimers.get(ev.action.id);
    if (prevTimer !== undefined) {
      clearInterval(prevTimer);
      this.syncTimers.delete(ev.action.id);
    }
  }

  override async onDidReceiveSettings(
    ev: DidReceiveSettingsEvent<AirconDialSettings>,
  ): Promise<void> {
    const state = this.normalizeSettings(ev.payload.settings);
    await this.updateDialFeedback(ev.action, state);
  }

  override async onDialRotate(ev: DialRotateEvent<AirconDialSettings>): Promise<void> {
    const prev = this.normalizeSettings(ev.payload.settings);
    const nextTemp = Math.max(
      MIN_TEMP,
      Math.min(MAX_TEMP, prev.temperature + ev.payload.ticks),
    );
    const next = {
      ...prev,
      power: true,
      temperature: nextTemp,
    };

    await ev.action.setSettings(next);
    await this.updateDialFeedback(ev.action, next);
    this.scheduleSend(ev.action, next);
  }

  override async onDialDown(ev: DialDownEvent<AirconDialSettings>): Promise<void> {
    this.debouncer.cancel(ev.action.id);
    const prev = this.normalizeSettings(ev.payload.settings);
    const next = {
      ...prev,
      power: !prev.power,
    };

    await ev.action.setSettings(next);
    await this.updateDialFeedback(ev.action, next);

    try {
      await smartHome.setAircon(next);
    } catch (error) {
      streamDeck.logger.error(
        `AirconDial power error: ${error instanceof Error ? error.message : String(error)}`,
      );
      await ev.action.showAlert();
    }
  }

  override async onTouchTap(ev: TouchTapEvent<AirconDialSettings>): Promise<void> {
    const prev = this.normalizeSettings(ev.payload.settings);
    const nextMode = MODES[(MODES.indexOf(prev.mode) + 1) % MODES.length]!;
    const next = {
      ...prev,
      mode: nextMode,
    };

    await ev.action.setSettings(next);
    await this.updateDialFeedback(ev.action, next);
    if (next.power) {
      this.scheduleSend(ev.action, next);
    }
  }
}
