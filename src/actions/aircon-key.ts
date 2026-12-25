import streamDeck, {
  SingletonAction,
  type DidReceiveSettingsEvent,
  type KeyDownEvent,
  type WillAppearEvent,
} from "@elgato/streamdeck";
import { smartHome, type AcOperationMode } from "../controller.ts";
import { FONT_STACK, svgToDataUrl } from "../utils/visuals.ts";

export type AirconKeyActionType = "warm" | "cool" | "dry" | "auto" | "off";

export type AirconKeySettings = {
  actionType?: AirconKeyActionType;
  temperature?: number;
};

const ACTION_VISUALS: Record<AirconKeyActionType, { label: string; accent: string }> = {
  warm: { label: "暖房", accent: "#FB923C" },
  cool: { label: "冷房", accent: "#38BDF8" },
  dry: { label: "除湿", accent: "#2DD4BF" },
  auto: { label: "自動", accent: "#A78BFA" },
  off: { label: "AC", accent: "#64748B" },
};

function renderAirconKeySvg(actionType: AirconKeyActionType, temp: number): string {
  const meta = ACTION_VISUALS[actionType];
  const mainValue = actionType === "off" ? "OFF" : `${temp}°`;

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="144" height="144" viewBox="0 0 144 144">
    <rect x="3" y="3" width="138" height="138" rx="22" fill="#0F172A" stroke="${meta.accent}" stroke-opacity="0.5" stroke-width="3"/>
    <text x="72" y="54" text-anchor="middle" fill="${meta.accent}" font-family="${FONT_STACK}" font-size="26" font-weight="800">${meta.label}</text>
    <text x="72" y="108" text-anchor="middle" fill="#FFFFFF" font-family="${FONT_STACK}" font-size="40" font-weight="800">${mainValue}</text>
  </svg>`;
  return svgToDataUrl(svg);
}

export class AirconKeyAction extends SingletonAction<AirconKeySettings> {
  override readonly manifestId = "com.actlam.smart-home.aircon-key";

  private normalize(raw: AirconKeySettings): Required<AirconKeySettings> {
    const actionType: AirconKeyActionType =
      raw.actionType && ["warm", "cool", "dry", "auto", "off"].includes(raw.actionType)
        ? raw.actionType
        : "warm";
    const temperature = Number.isFinite(Number(raw.temperature))
      ? Math.max(16, Math.min(32, Math.round(Number(raw.temperature))))
      : 23;
    return { actionType, temperature };
  }

  private async updateVisual(
    action: WillAppearEvent<AirconKeySettings>["action"],
    state: Required<AirconKeySettings>,
  ): Promise<void> {
    if (!action.isKey()) {
      return;
    }
    await action.setImage(renderAirconKeySvg(state.actionType, state.temperature));
  }

  override async onWillAppear(ev: WillAppearEvent<AirconKeySettings>): Promise<void> {
    const state = this.normalize(ev.payload.settings);
    await ev.action.setSettings(state);
    await this.updateVisual(ev.action, state);
  }

  override async onDidReceiveSettings(
    ev: DidReceiveSettingsEvent<AirconKeySettings>,
  ): Promise<void> {
    const state = this.normalize(ev.payload.settings);
    await this.updateVisual(ev.action, state);
  }

  override async onKeyDown(ev: KeyDownEvent<AirconKeySettings>): Promise<void> {
    const state = this.normalize(ev.payload.settings);
    try {
      if (state.actionType === "off") {
        await smartHome.setAircon({
          power: false,
          mode: "warm",
          temperature: state.temperature,
        });
      } else {
        await smartHome.setAircon({
          power: true,
          mode: state.actionType as AcOperationMode,
          temperature: state.temperature,
        });
      }
      await ev.action.showOk();
    } catch (error) {
      streamDeck.logger.error(
        `AirconKey failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      await ev.action.showAlert();
    }
  }
}
