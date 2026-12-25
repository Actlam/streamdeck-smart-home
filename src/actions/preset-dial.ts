import streamDeck, {
  SingletonAction,
  type DialDownEvent,
  type DialRotateEvent,
  type DidReceiveSettingsEvent,
  type TouchTapEvent,
  type WillAppearEvent,
  type WillDisappearEvent,
} from "@elgato/streamdeck";
import type { RoomLightPreset } from "../config.ts";
import { smartHome } from "../controller.ts";
import { KeyedDebouncer } from "../utils/debounce.ts";
import {
  escapeXml,
  fitFontSize,
  FONT_STACK,
  FULL_CANVAS_LAYOUT,
  renderThreeLampsGroup,
  svgToDataUrl,
} from "../utils/visuals.ts";
import { PRESET_VISUALS } from "./light-preset.ts";

export type PresetDialSettings = {
  selectedPresetId?: string;
  appliedPresetId?: string;
  applyOnRotate?: boolean;
};

function renderPresetDialCanvas(params: {
  presetId: string;
  label: string;
  spec: RoomLightPreset | undefined;
  index: number;
  total: number;
  isApplied: boolean;
}): string {
  const accent = PRESET_VISUALS[params.presetId]?.accent ?? "#38BDF8";
  const borderColor = params.isApplied ? accent : "#334155";
  const borderWidth = params.isApplied ? 3.5 : 2;
  const fontSize = fitFontSize(params.label, 30, 4, 18);

  // 下部ページドット（数字を読まずに位置がわかる）
  const maxDots = Math.min(params.total, 12);
  const spacing = 12;
  const startX = 100 - ((maxDots - 1) * spacing) / 2;
  const activeDot = params.index % Math.max(1, maxDots);
  let dotsSvg = "";
  for (let i = 0; i < maxDots; i++) {
    const cx = startX + i * spacing;
    const isCurrent = i === activeDot;
    dotsSvg += `<circle cx="${cx}" cy="90" r="${isCurrent ? 3.6 : 2.1}" fill="${isCurrent ? accent : "#475569"}"/>`;
  }

  const activeBadge = params.isApplied
    ? `<circle cx="180" cy="18" r="5.5" fill="#10B981"/>`
    : "";

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100" viewBox="0 0 200 100">
    <rect x="2" y="2" width="196" height="96" rx="14" fill="#0F172A" stroke="${borderColor}" stroke-width="${borderWidth}"/>
    ${activeBadge}
    <text x="100" y="40" text-anchor="middle" fill="#FFFFFF" font-family="${FONT_STACK}" font-size="${fontSize}" font-weight="800">${escapeXml(params.label)}</text>
    ${renderThreeLampsGroup(params.spec, 100, 67, 0.92)}
    ${dotsSvg}
  </svg>`;

  return svgToDataUrl(svg);
}

export class PresetDialAction extends SingletonAction<PresetDialSettings> {
  override readonly manifestId = "com.actlam.smart-home.preset-dial";
  private readonly debouncer = new KeyedDebouncer(500);

  private normalize(raw: PresetDialSettings): Required<PresetDialSettings> {
    const presets = smartHome.listPresets();
    const fallbackId = presets[0]?.id ?? "work";
    const selectedPresetId =
      raw.selectedPresetId && presets.some((p) => p.id === raw.selectedPresetId)
        ? raw.selectedPresetId
        : fallbackId;
    const appliedPresetId = raw.appliedPresetId ?? "";
    const applyOnRotate = raw.applyOnRotate === true;
    return { selectedPresetId, appliedPresetId, applyOnRotate };
  }

  private async updateFeedback(
    action: WillAppearEvent<PresetDialSettings>["action"],
    state: Required<PresetDialSettings>,
  ): Promise<void> {
    if (!action.isDial()) {
      return;
    }
    const config = smartHome.getConfig();
    const entries = Object.entries(config.presets);
    const total = Math.max(1, entries.length);
    const idx = Math.max(
      0,
      entries.findIndex(([id]) => id === state.selectedPresetId),
    );
    const [presetId, spec] = entries[idx] ?? [state.selectedPresetId, undefined];
    const label = spec?.label ?? PRESET_VISUALS[presetId]?.defaultLabel ?? presetId;

    await action.setFeedback({
      canvas: renderPresetDialCanvas({
        presetId,
        label,
        spec,
        index: idx,
        total,
        isApplied: state.appliedPresetId === presetId,
      }),
    });
  }

  private async applySelected(
    action:
      | DialDownEvent<PresetDialSettings>["action"]
      | TouchTapEvent<PresetDialSettings>["action"]
      | DialRotateEvent<PresetDialSettings>["action"],
    state: Required<PresetDialSettings>,
  ): Promise<void> {
    try {
      const res = await smartHome.applyLightPreset(state.selectedPresetId);
      if (res.failed.length > 0 && res.succeeded.length === 0) {
        await action.showAlert();
        return;
      }
      const next: Required<PresetDialSettings> = {
        ...state,
        appliedPresetId: state.selectedPresetId,
      };
      await action.setSettings(next);
      await this.updateFeedback(action, next);
    } catch (error) {
      streamDeck.logger.error(
        `PresetDial apply error: ${error instanceof Error ? error.message : String(error)}`,
      );
      await action.showAlert();
    }
  }

  override async onWillAppear(ev: WillAppearEvent<PresetDialSettings>): Promise<void> {
    const state = this.normalize(ev.payload.settings);
    await ev.action.setSettings(state);
    if (ev.action.isDial()) {
      await ev.action.setFeedbackLayout(FULL_CANVAS_LAYOUT);
      await ev.action.setTriggerDescription({
        rotate: "プリセット選択",
        push: "適用",
        touch: "適用",
      });
    }
    await this.updateFeedback(ev.action, state);
  }

  override onWillDisappear(ev: WillDisappearEvent<PresetDialSettings>): void {
    this.debouncer.cancel(ev.action.id);
  }

  override async onDidReceiveSettings(
    ev: DidReceiveSettingsEvent<PresetDialSettings>,
  ): Promise<void> {
    const state = this.normalize(ev.payload.settings);
    await this.updateFeedback(ev.action, state);
  }

  override async onDialRotate(ev: DialRotateEvent<PresetDialSettings>): Promise<void> {
    const state = this.normalize(ev.payload.settings);
    const presets = smartHome.listPresets();
    if (presets.length === 0) {
      return;
    }
    const currentIdx = Math.max(
      0,
      presets.findIndex((p) => p.id === state.selectedPresetId),
    );
    const nextIdx =
      (((currentIdx + ev.payload.ticks) % presets.length) + presets.length) % presets.length;
    const nextPreset = presets[nextIdx]!;

    const next: Required<PresetDialSettings> = {
      ...state,
      selectedPresetId: nextPreset.id,
    };
    await ev.action.setSettings(next);
    await this.updateFeedback(ev.action, next);

    if (next.applyOnRotate) {
      const dialAction = ev.action;
      this.debouncer.schedule(dialAction.id, async () => {
        await this.applySelected(dialAction, next);
      });
    }
  }

  override async onDialDown(ev: DialDownEvent<PresetDialSettings>): Promise<void> {
    this.debouncer.cancel(ev.action.id);
    const state = this.normalize(ev.payload.settings);
    await this.applySelected(ev.action, state);
  }

  override async onTouchTap(ev: TouchTapEvent<PresetDialSettings>): Promise<void> {
    this.debouncer.cancel(ev.action.id);
    const state = this.normalize(ev.payload.settings);
    await this.applySelected(ev.action, state);
  }
}
