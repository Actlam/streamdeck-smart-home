import streamDeck, {
  SingletonAction,
  type DidReceiveSettingsEvent,
  type KeyDownEvent,
  type PropertyInspectorDidAppearEvent,
  type WillAppearEvent,
} from "@elgato/streamdeck";
import type { RoomLightPreset } from "../config.ts";
import { smartHome } from "../controller.ts";
import {
  escapeXml,
  fitFontSize,
  FONT_STACK,
  renderThreeLampsGroup,
  svgToDataUrl,
} from "../utils/visuals.ts";

export type LightPresetSettings = {
  presetId?: string;
};

export const PRESET_VISUALS: Record<string, { accent: string; defaultLabel: string }> = {
  work: { accent: "#38BDF8", defaultLabel: "作業" },
  bias: { accent: "#818CF8", defaultLabel: "背面光" },
  meeting: { accent: "#34D399", defaultLabel: "会議" },
  morning: { accent: "#22D3EE", defaultLabel: "覚醒" },
  cafe: { accent: "#F97316", defaultLabel: "カフェ" },
  relax: { accent: "#FB923C", defaultLabel: "くつろぎ" },
  movie: { accent: "#A855F7", defaultLabel: "映画" },
  night: { accent: "#F59E0B", defaultLabel: "常夜灯" },
  off: { accent: "#64748B", defaultLabel: "消灯" },
};

function renderPresetKeySvg(
  presetId: string,
  label: string,
  spec: RoomLightPreset | undefined,
): string {
  const accent = PRESET_VISUALS[presetId]?.accent ?? "#38BDF8";
  const fontSize = fitFontSize(label, 28, 4, 17);

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="144" height="144" viewBox="0 0 144 144">
    <rect x="3" y="3" width="138" height="138" rx="22" fill="#0F172A" stroke="${accent}" stroke-opacity="0.45" stroke-width="3"/>
    ${renderThreeLampsGroup(spec, 72, 50, 1.05)}
    <text x="72" y="109" text-anchor="middle" fill="#FFFFFF" font-family="${FONT_STACK}" font-size="${fontSize}" font-weight="800">${escapeXml(label)}</text>
  </svg>`;

  return svgToDataUrl(svg);
}

export class LightPresetAction extends SingletonAction<LightPresetSettings> {
  override readonly manifestId = "com.actlam.smart-home.light-preset";

  private async updateVisual(
    action:
      | WillAppearEvent<LightPresetSettings>["action"]
      | DidReceiveSettingsEvent<LightPresetSettings>["action"],
    settings: LightPresetSettings,
  ): Promise<void> {
    if (!action.isKey()) {
      return;
    }
    const presetId = settings.presetId || "work";
    const config = smartHome.getConfig();
    const spec = config.presets[presetId];
    const label = spec?.label ?? PRESET_VISUALS[presetId]?.defaultLabel ?? presetId;
    await action.setImage(renderPresetKeySvg(presetId, label, spec));
  }

  override async onWillAppear(ev: WillAppearEvent<LightPresetSettings>): Promise<void> {
    const presetId = ev.payload.settings.presetId || "work";
    if (!ev.payload.settings.presetId) {
      await ev.action.setSettings({ presetId });
    }
    await this.updateVisual(ev.action, { presetId });
  }

  override async onPropertyInspectorDidAppear(
    _ev: PropertyInspectorDidAppearEvent<LightPresetSettings>,
  ): Promise<void> {
    await streamDeck.ui.sendToPropertyInspector({
      type: "presetsList",
      presets: smartHome.listPresets(),
    });
  }

  override async onDidReceiveSettings(
    ev: DidReceiveSettingsEvent<LightPresetSettings>,
  ): Promise<void> {
    await this.updateVisual(ev.action, ev.payload.settings);
  }

  override async onKeyDown(ev: KeyDownEvent<LightPresetSettings>): Promise<void> {
    const presetId = ev.payload.settings.presetId || "work";
    try {
      const result = await smartHome.applyLightPreset(presetId);
      if (result.failed.length > 0) {
        streamDeck.logger.warn(
          `LightPreset "${presetId}" partial failure: ${JSON.stringify(result.failed)}`,
        );
        if (result.succeeded.length === 0) {
          await ev.action.showAlert();
          return;
        }
      }
      await ev.action.showOk();
    } catch (error) {
      streamDeck.logger.error(
        `LightPreset "${presetId}" failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      await ev.action.showAlert();
    }
  }
}
