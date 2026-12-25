import streamDeck, {
  SingletonAction,
  type DialDownEvent,
  type DidReceiveSettingsEvent,
  type KeyDownEvent,
  type TouchTapEvent,
  type WillAppearEvent,
  type WillDisappearEvent,
} from "@elgato/streamdeck";
import { smartHome, type Co2SensorReading } from "../controller.ts";
import { FONT_STACK, FULL_CANVAS_LAYOUT, svgToDataUrl } from "../utils/visuals.ts";

export type Co2MonitorSettings = {
  refreshMinutes?: number;
  warnThreshold?: number;
  alertThreshold?: number;
  showClimate?: boolean;
};

interface AlertLevelStyle {
  accent: string;
  subText: string;
  bg: string;
  border: string;
}

function getAlertStyle(
  co2: number,
  warnThreshold: number,
  alertThreshold: number,
): AlertLevelStyle {
  if (co2 >= alertThreshold) {
    return {
      accent: "#EF4444",
      subText: "#FCA5A5",
      bg: "#3B0D0D",
      border: "#EF4444",
    };
  }
  if (co2 >= warnThreshold) {
    return {
      accent: "#F59E0B",
      subText: "#FDE68A",
      bg: "#2E1A05",
      border: "#F59E0B",
    };
  }
  return {
    accent: "#10B981",
    subText: "#94A3B8",
    bg: "#0F172A",
    border: "#10B981",
  };
}

function renderCo2KeySvg(
  reading: Co2SensorReading | null,
  style: AlertLevelStyle,
  showClimate: boolean,
): string {
  if (!reading) {
    const loadingSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="144" height="144" viewBox="0 0 144 144">
      <rect x="4" y="4" width="136" height="136" rx="22" fill="#0F172A" stroke="#334155" stroke-width="2.5"/>
      <text x="72" y="78" text-anchor="middle" fill="#94A3B8" font-family="${FONT_STACK}" font-size="20" font-weight="700">CO₂</text>
    </svg>`;
    return svgToDataUrl(loadingSvg);
  }

  // 文字ラベル（「快適」「換気!」等）を廃し、上部のスリムな色バー＋背景色で状態を直感表現して余白を確保
  if (!showClimate) {
    const singleSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="144" height="144" viewBox="0 0 144 144">
      <rect x="4" y="4" width="136" height="136" rx="22" fill="${style.bg}" stroke="${style.border}" stroke-opacity="0.75" stroke-width="3"/>
      <rect x="52" y="26" width="40" height="6" rx="3" fill="${style.accent}"/>
      <text x="72" y="88" text-anchor="middle" fill="#FFFFFF" font-family="${FONT_STACK}" font-size="36" font-weight="800">${reading.co2}</text>
    </svg>`;
    return svgToDataUrl(singleSvg);
  }

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="144" height="144" viewBox="0 0 144 144">
    <rect x="4" y="4" width="136" height="136" rx="22" fill="${style.bg}" stroke="${style.border}" stroke-opacity="0.75" stroke-width="3"/>
    <rect x="54" y="22" width="36" height="5" rx="2.5" fill="${style.accent}"/>
    <text x="72" y="74" text-anchor="middle" fill="#FFFFFF" font-family="${FONT_STACK}" font-size="34" font-weight="800">${reading.co2}</text>
    <text x="72" y="112" text-anchor="middle" fill="${style.subText}" font-family="${FONT_STACK}" font-size="16" font-weight="600">${Math.round(reading.temperature)}° · ${reading.humidity}%</text>
  </svg>`;

  return svgToDataUrl(svg);
}

function renderCo2DialCanvas(
  reading: Co2SensorReading | null,
  style: AlertLevelStyle,
  showClimate: boolean,
): string {
  if (!reading) {
    const loadingSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100" viewBox="0 0 200 100">
      <rect x="2" y="2" width="196" height="96" rx="14" fill="#0F172A" stroke="#334155" stroke-width="2"/>
      <text x="100" y="57" text-anchor="middle" fill="#94A3B8" font-family="${FONT_STACK}" font-size="20" font-weight="700">CO₂</text>
    </svg>`;
    return svgToDataUrl(loadingSvg);
  }

  const ratio = Math.max(0, Math.min(1, (reading.co2 - 400) / 1600));
  const barWidth = 168;
  const fillWidth = Math.round(barWidth * ratio);
  const climateText = showClimate
    ? `${reading.temperature.toFixed(1)}° · ${reading.humidity}%`
    : "";

  // 照明・エアコンダイヤルと同じ3段構成（上段: 左ラベル＋右温湿度、中段: 中央に数値のみ、下段: バー）で横衝突を解消
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100" viewBox="0 0 200 100">
    <rect x="2" y="2" width="196" height="96" rx="14" fill="${style.bg}" stroke="${style.border}" stroke-opacity="0.7" stroke-width="2"/>
    <circle cx="21" cy="20" r="4.5" fill="${style.accent}"/>
    <text x="31" y="25" fill="#CBD5E1" font-family="${FONT_STACK}" font-size="14" font-weight="700">CO₂</text>
    <text x="184" y="25" text-anchor="end" fill="${style.subText}" font-family="${FONT_STACK}" font-size="14" font-weight="600">${climateText}</text>
    <text x="100" y="65" text-anchor="middle" fill="#FFFFFF" font-family="${FONT_STACK}" font-size="33" font-weight="800">${reading.co2}</text>
    <rect x="16" y="82" width="${barWidth}" height="6" rx="3" fill="#1E293B"/>
    ${fillWidth > 0 ? `<rect x="16" y="82" width="${fillWidth}" height="6" rx="3" fill="${style.accent}"/>` : ""}
  </svg>`;

  return svgToDataUrl(svg);
}

export class Co2MonitorAction extends SingletonAction<Co2MonitorSettings> {
  override readonly manifestId = "com.actlam.smart-home.co2-monitor";
  private readonly timers = new Map<string, ReturnType<typeof setInterval>>();

  private normalize(raw: Co2MonitorSettings): Required<Co2MonitorSettings> {
    const refreshMinutes = Number.isFinite(Number(raw.refreshMinutes))
      ? Math.max(1, Math.min(60, Math.round(Number(raw.refreshMinutes))))
      : 5;
    const warnThreshold = Number.isFinite(Number(raw.warnThreshold))
      ? Math.max(600, Math.min(3000, Math.round(Number(raw.warnThreshold))))
      : 1000;
    const alertThreshold = Number.isFinite(Number(raw.alertThreshold))
      ? Math.max(warnThreshold + 100, Math.min(5000, Math.round(Number(raw.alertThreshold))))
      : 1500;
    const showClimate = raw.showClimate !== false;
    return { refreshMinutes, warnThreshold, alertThreshold, showClimate };
  }

  private async refreshAndRender(
    action: WillAppearEvent<Co2MonitorSettings>["action"],
    settings: Required<Co2MonitorSettings>,
    force = false,
  ): Promise<boolean> {
    try {
      const reading = await smartHome.getCo2Status({
        force,
        maxAgeMs: settings.refreshMinutes * 60_000 - 5_000,
      });
      const style = getAlertStyle(reading.co2, settings.warnThreshold, settings.alertThreshold);

      if (action.isKey()) {
        await action.setImage(renderCo2KeySvg(reading, style, settings.showClimate));
      } else if (action.isDial()) {
        await action.setFeedback({
          canvas: renderCo2DialCanvas(reading, style, settings.showClimate),
        });
      }
      return true;
    } catch (error) {
      streamDeck.logger.error(
        `Co2Monitor refresh error: ${error instanceof Error ? error.message : String(error)}`,
      );
      return false;
    }
  }

  private scheduleTimer(
    action: WillAppearEvent<Co2MonitorSettings>["action"],
    settings: Required<Co2MonitorSettings>,
  ): void {
    const prev = this.timers.get(action.id);
    if (prev !== undefined) {
      clearInterval(prev);
    }
    const timer = setInterval(() => {
      void this.refreshAndRender(action, settings, false);
    }, settings.refreshMinutes * 60_000);
    this.timers.set(action.id, timer);
  }

  override async onWillAppear(ev: WillAppearEvent<Co2MonitorSettings>): Promise<void> {
    const settings = this.normalize(ev.payload.settings);
    await ev.action.setSettings(settings);
    const defaultStyle = getAlertStyle(400, settings.warnThreshold, settings.alertThreshold);

    if (ev.action.isKey()) {
      await ev.action.setImage(renderCo2KeySvg(null, defaultStyle, settings.showClimate));
    } else if (ev.action.isDial()) {
      await ev.action.setFeedbackLayout(FULL_CANVAS_LAYOUT);
      await ev.action.setTriggerDescription({
        push: "更新",
        touch: "更新",
      });
      await ev.action.setFeedback({
        canvas: renderCo2DialCanvas(null, defaultStyle, settings.showClimate),
      });
    }

    this.scheduleTimer(ev.action, settings);
    await this.refreshAndRender(ev.action, settings, false);
  }

  override onWillDisappear(ev: WillDisappearEvent<Co2MonitorSettings>): void {
    const prev = this.timers.get(ev.action.id);
    if (prev !== undefined) {
      clearInterval(prev);
      this.timers.delete(ev.action.id);
    }
  }

  override async onDidReceiveSettings(
    ev: DidReceiveSettingsEvent<Co2MonitorSettings>,
  ): Promise<void> {
    const settings = this.normalize(ev.payload.settings);
    this.scheduleTimer(ev.action, settings);
    await this.refreshAndRender(ev.action, settings, false);
  }

  override async onKeyDown(ev: KeyDownEvent<Co2MonitorSettings>): Promise<void> {
    const settings = this.normalize(ev.payload.settings);
    const ok = await this.refreshAndRender(ev.action, settings, true);
    if (ok) {
      await ev.action.showOk();
    } else {
      await ev.action.showAlert();
    }
  }

  override async onDialDown(ev: DialDownEvent<Co2MonitorSettings>): Promise<void> {
    const settings = this.normalize(ev.payload.settings);
    const ok = await this.refreshAndRender(ev.action, settings, true);
    if (!ok) {
      await ev.action.showAlert();
    }
  }

  override async onTouchTap(ev: TouchTapEvent<Co2MonitorSettings>): Promise<void> {
    const settings = this.normalize(ev.payload.settings);
    const ok = await this.refreshAndRender(ev.action, settings, true);
    if (!ok) {
      await ev.action.showAlert();
    }
  }
}
