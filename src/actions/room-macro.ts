import streamDeck, {
  SingletonAction,
  type DidReceiveSettingsEvent,
  type KeyDownEvent,
  type WillAppearEvent,
} from "@elgato/streamdeck";
import { smartHome, type AcOperationMode, type RoomMacroType } from "../controller.ts";
import { FONT_STACK, svgToDataUrl } from "../utils/visuals.ts";

export type RoomMacroSettings = {
  macroType?: RoomMacroType;
  acMode?: AcOperationMode;
  acTemp?: number;
};

const MACRO_VISUALS: Record<
  RoomMacroType,
  { label: string; accent: string; iconSvg: string }
> = {
  "all-off": {
    label: "全OFF",
    accent: "#94A3B8",
    iconSvg: `<path d="M72 26v24M54 36a24 24 0 1 0 36 0" fill="none" stroke="#94A3B8" stroke-width="5.5" stroke-linecap="round"/>`,
  },
  "leave-clean": {
    label: "外出掃除",
    accent: "#2DD4BF",
    iconSvg: `<circle cx="72" cy="50" r="22" fill="#2DD4BF" fill-opacity="0.2" stroke="#2DD4BF" stroke-width="4.5"/><circle cx="72" cy="50" r="6" fill="#2DD4BF"/>`,
  },
  "welcome-work": {
    label: "作業開始",
    accent: "#38BDF8",
    iconSvg: `<circle cx="72" cy="50" r="20" fill="#38BDF8" fill-opacity="0.24" stroke="#38BDF8" stroke-width="4.5"/>`,
  },
};

function renderMacroSvg(state: Required<RoomMacroSettings>): string {
  const meta = MACRO_VISUALS[state.macroType];
  const fontSize = state.macroType === "all-off" ? 30 : 25;

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="144" height="144" viewBox="0 0 144 144">
    <rect x="3" y="3" width="138" height="138" rx="22" fill="#0F172A" stroke="${meta.accent}" stroke-opacity="0.45" stroke-width="3"/>
    ${meta.iconSvg}
    <text x="72" y="112" text-anchor="middle" fill="#FFFFFF" font-family="${FONT_STACK}" font-size="${fontSize}" font-weight="800">${meta.label}</text>
  </svg>`;
  return svgToDataUrl(svg);
}

export class RoomMacroAction extends SingletonAction<RoomMacroSettings> {
  override readonly manifestId = "com.actlam.smart-home.room-macro";

  private normalize(raw: RoomMacroSettings): Required<RoomMacroSettings> {
    const macroType: RoomMacroType =
      raw.macroType && ["all-off", "leave-clean", "welcome-work"].includes(raw.macroType)
        ? raw.macroType
        : "all-off";
    const acMode: AcOperationMode =
      raw.acMode && ["warm", "cool", "dry", "auto"].includes(raw.acMode) ? raw.acMode : "warm";
    const acTemp = Number.isFinite(Number(raw.acTemp))
      ? Math.max(16, Math.min(32, Math.round(Number(raw.acTemp))))
      : 22;
    return { macroType, acMode, acTemp };
  }

  override async onWillAppear(ev: WillAppearEvent<RoomMacroSettings>): Promise<void> {
    const state = this.normalize(ev.payload.settings);
    await ev.action.setSettings(state);
    if (ev.action.isKey()) {
      await ev.action.setImage(renderMacroSvg(state));
    }
  }

  override async onDidReceiveSettings(
    ev: DidReceiveSettingsEvent<RoomMacroSettings>,
  ): Promise<void> {
    const state = this.normalize(ev.payload.settings);
    if (ev.action.isKey()) {
      await ev.action.setImage(renderMacroSvg(state));
    }
  }

  override async onKeyDown(ev: KeyDownEvent<RoomMacroSettings>): Promise<void> {
    const state = this.normalize(ev.payload.settings);
    try {
      const res = await smartHome.runRoomMacro(state.macroType, {
        acMode: state.acMode,
        acTemp: state.acTemp,
      });
      if (res.failed.length > 0) {
        streamDeck.logger.warn(
          `RoomMacro "${state.macroType}" partial failure: ${JSON.stringify(res.failed)}`,
        );
        if (res.succeeded.length === 0) {
          await ev.action.showAlert();
          return;
        }
      }
      await ev.action.showOk();
    } catch (error) {
      streamDeck.logger.error(
        `RoomMacro "${state.macroType}" error: ${error instanceof Error ? error.message : String(error)}`,
      );
      await ev.action.showAlert();
    }
  }
}
