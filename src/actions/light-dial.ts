import streamDeck, {
  SingletonAction,
  type DialDownEvent,
  type DialRotateEvent,
  type DidReceiveSettingsEvent,
  type TouchTapEvent,
  type WillAppearEvent,
  type WillDisappearEvent,
} from "@elgato/streamdeck";
import { smartHome, type LightTarget } from "../controller.ts";
import { KeyedDebouncer } from "../utils/debounce.ts";
import {
  escapeXml,
  FONT_STACK,
  FULL_CANVAS_LAYOUT,
  kelvinToDisplayHex,
  svgToDataUrl,
} from "../utils/visuals.ts";

export type LightDialControlMode = "brightness" | "colorTemp";

export type LightDialSettings = {
  target?: LightTarget;
  controlMode?: LightDialControlMode;
  step?: number;
  tempStep?: number;
  brightness?: number;
  colorTemp?: number;
  isOn?: boolean;
};

const TARGET_LABELS: Record<LightTarget, string> = {
  all: "全灯",
  ceiling: "天井",
  floor: "フロア",
  tapo: "背面",
};

const MIN_TEMP_K = 2700;
const MAX_TEMP_K = 6500;

function renderLightDialCanvas(state: Required<LightDialSettings>): string {
  const targetLabel = TARGET_LABELS[state.target];
  const isTemp = state.controlMode === "colorTemp";
  const modeText = isTemp ? "色味" : "明るさ";
  const modeAccent = !state.isOn
    ? "#64748B"
    : isTemp
      ? kelvinToDisplayHex(state.colorTemp)
      : "#FBBF24";

  const mainValue = !state.isOn
    ? "OFF"
    : isTemp
      ? `${state.colorTemp}K`
      : `${state.brightness}%`;

  const ratio = !state.isOn
    ? 0
    : isTemp
      ? (state.colorTemp - MIN_TEMP_K) / (MAX_TEMP_K - MIN_TEMP_K)
      : state.brightness / 100;
  const barWidth = 168;
  const fillWidth = Math.max(0, Math.min(barWidth, Math.round(barWidth * ratio)));
  const knobX = 16 + fillWidth;

  const barSvg = isTemp
    ? `<defs>
        <linearGradient id="ctGrad" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0%" stop-color="#FF9436"/>
          <stop offset="55%" stop-color="#FFF5E1"/>
          <stop offset="100%" stop-color="#7DD3FC"/>
        </linearGradient>
      </defs>
      <rect x="16" y="81" width="${barWidth}" height="8" rx="4" fill="url(#ctGrad)" fill-opacity="${state.isOn ? "0.9" : "0.22"}"/>
      ${state.isOn ? `<circle cx="${knobX}" cy="85" r="6" fill="#FFFFFF" stroke="#0F172A" stroke-width="2"/>` : ""}`
    : `<rect x="16" y="81" width="${barWidth}" height="8" rx="4" fill="#1E293B"/>
       ${fillWidth > 0 ? `<rect x="16" y="81" width="${fillWidth}" height="8" rx="4" fill="#FBBF24"/>` : ""}`;

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100" viewBox="0 0 200 100">
    <rect x="2" y="2" width="196" height="96" rx="14" fill="#0F172A" stroke="#334155" stroke-width="2"/>
    <text x="16" y="25" fill="#CBD5E1" font-family="${FONT_STACK}" font-size="16" font-weight="700">${escapeXml(targetLabel)}</text>
    <rect x="128" y="10" width="56" height="20" rx="10" fill="${modeAccent}" fill-opacity="0.2" stroke="${modeAccent}" stroke-width="1.5"/>
    <text x="156" y="24" text-anchor="middle" fill="${modeAccent}" font-family="${FONT_STACK}" font-size="12" font-weight="800">${modeText}</text>
    <text x="100" y="66" text-anchor="middle" fill="${state.isOn ? "#FFFFFF" : "#64748B"}" font-family="${FONT_STACK}" font-size="34" font-weight="800">${mainValue}</text>
    ${barSvg}
  </svg>`;

  return svgToDataUrl(svg);
}

export class LightDialAction extends SingletonAction<LightDialSettings> {
  override readonly manifestId = "com.actlam.smart-home.light-dial";
  private readonly debouncer = new KeyedDebouncer(450);

  private normalizeSettings(raw: LightDialSettings): Required<LightDialSettings> {
    const target: LightTarget =
      raw.target && ["all", "ceiling", "floor", "tapo"].includes(raw.target) ? raw.target : "all";
    const controlMode: LightDialControlMode =
      raw.controlMode === "colorTemp" ? "colorTemp" : "brightness";
    const step = Number.isFinite(Number(raw.step))
      ? Math.max(1, Math.min(25, Math.round(Number(raw.step))))
      : 5;
    const tempStep = Number.isFinite(Number(raw.tempStep))
      ? Math.max(100, Math.min(1000, Math.round(Number(raw.tempStep))))
      : 200;
    const brightness = Number.isFinite(Number(raw.brightness))
      ? Math.max(1, Math.min(100, Math.round(Number(raw.brightness))))
      : 70;
    const colorTemp = Number.isFinite(Number(raw.colorTemp))
      ? Math.max(MIN_TEMP_K, Math.min(MAX_TEMP_K, Math.round(Number(raw.colorTemp))))
      : 4500;
    const isOn = raw.isOn ?? true;
    return { target, controlMode, step, tempStep, brightness, colorTemp, isOn };
  }

  private async updateDialFeedback(
    action: WillAppearEvent<LightDialSettings>["action"],
    state: Required<LightDialSettings>,
  ): Promise<void> {
    if (!action.isDial()) {
      return;
    }
    await action.setFeedback({
      canvas: renderLightDialCanvas(state),
    });
  }

  override async onWillAppear(ev: WillAppearEvent<LightDialSettings>): Promise<void> {
    const state = this.normalizeSettings(ev.payload.settings);
    await ev.action.setSettings(state);
    if (ev.action.isDial()) {
      await ev.action.setFeedbackLayout(FULL_CANVAS_LAYOUT);
      await ev.action.setTriggerDescription({
        rotate: "明るさ / 色味",
        push: "ON / OFF",
        touch: "明るさ⇄色味",
      });
    }
    await this.updateDialFeedback(ev.action, state);

    // 実機の現在ステータスと非同期同期
    try {
      const live = await smartHome.getLightStatus(state.target);
      if (live) {
        const synced: Required<LightDialSettings> = {
          ...state,
          isOn: live.isOn,
          ...(live.brightness !== undefined ? { brightness: live.brightness } : {}),
          ...(live.colorTemp !== undefined ? { colorTemp: live.colorTemp } : {}),
        };
        await ev.action.setSettings(synced);
        await this.updateDialFeedback(ev.action, synced);
      }
    } catch {
      // ignore offline
    }
  }

  override onWillDisappear(ev: WillDisappearEvent<LightDialSettings>): void {
    this.debouncer.cancel(ev.action.id);
  }

  override async onDidReceiveSettings(
    ev: DidReceiveSettingsEvent<LightDialSettings>,
  ): Promise<void> {
    const state = this.normalizeSettings(ev.payload.settings);
    await this.updateDialFeedback(ev.action, state);
  }

  override async onDialRotate(ev: DialRotateEvent<LightDialSettings>): Promise<void> {
    const prev = this.normalizeSettings(ev.payload.settings);
    const dialAction = ev.action;

    if (prev.controlMode === "colorTemp") {
      const nextTemp = Math.max(
        MIN_TEMP_K,
        Math.min(MAX_TEMP_K, prev.colorTemp + ev.payload.ticks * prev.tempStep),
      );
      const next: Required<LightDialSettings> = {
        ...prev,
        isOn: true,
        colorTemp: nextTemp,
      };
      await ev.action.setSettings(next);
      await this.updateDialFeedback(ev.action, next);

      this.debouncer.schedule(dialAction.id, async () => {
        try {
          const res = await smartHome.setLightsColorTemperature(next.target, next.colorTemp);
          if (res.failed.length > 0 && res.succeeded.length === 0) {
            await dialAction.showAlert();
          }
        } catch (error) {
          streamDeck.logger.error(
            `LightDial colorTemp error: ${error instanceof Error ? error.message : String(error)}`,
          );
          await dialAction.showAlert();
        }
      });
      return;
    }

    const nextBrightness = Math.max(
      1,
      Math.min(100, prev.brightness + ev.payload.ticks * prev.step),
    );
    const next: Required<LightDialSettings> = {
      ...prev,
      isOn: true,
      brightness: nextBrightness,
    };

    await ev.action.setSettings(next);
    await this.updateDialFeedback(ev.action, next);

    this.debouncer.schedule(dialAction.id, async () => {
      try {
        const res = await smartHome.setLightsBrightness(next.target, next.brightness);
        if (res.failed.length > 0 && res.succeeded.length === 0) {
          await dialAction.showAlert();
        }
      } catch (error) {
        streamDeck.logger.error(
          `LightDial brightness error: ${error instanceof Error ? error.message : String(error)}`,
        );
        await dialAction.showAlert();
      }
    });
  }

  override async onDialDown(ev: DialDownEvent<LightDialSettings>): Promise<void> {
    this.debouncer.cancel(ev.action.id);
    const prev = this.normalizeSettings(ev.payload.settings);
    const next: Required<LightDialSettings> = {
      ...prev,
      isOn: !prev.isOn,
    };

    await ev.action.setSettings(next);
    await this.updateDialFeedback(ev.action, next);

    try {
      const res = await smartHome.setLightsPower(next.target, next.isOn);
      if (res.failed.length > 0 && res.succeeded.length === 0) {
        await ev.action.showAlert();
      }
    } catch (error) {
      streamDeck.logger.error(
        `LightDial toggle error: ${error instanceof Error ? error.message : String(error)}`,
      );
      await ev.action.showAlert();
    }
  }

  override async onTouchTap(ev: TouchTapEvent<LightDialSettings>): Promise<void> {
    this.debouncer.cancel(ev.action.id);
    const prev = this.normalizeSettings(ev.payload.settings);
    const nextMode: LightDialControlMode =
      prev.controlMode === "brightness" ? "colorTemp" : "brightness";
    const next: Required<LightDialSettings> = {
      ...prev,
      controlMode: nextMode,
    };
    await ev.action.setSettings(next);
    await this.updateDialFeedback(ev.action, next);
  }
}
