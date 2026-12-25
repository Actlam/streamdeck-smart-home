import type { LightTargetPreset, RoomLightPreset } from "../config.ts";

export const FULL_CANVAS_LAYOUT = "layouts/full-canvas.json";

export const FONT_STACK = "-apple-system, BlinkMacSystemFont, 'Hiragino Sans', 'Segoe UI', sans-serif";

export function escapeXml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function svgToDataUrl(svg: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

export function kelvinToDisplayHex(kelvin: number): string {
  if (kelvin <= 3000) return "#FFA14A";
  if (kelvin <= 3800) return "#FFC478";
  if (kelvin <= 4600) return "#FFE8BF";
  if (kelvin <= 5400) return "#FFF8EB";
  return "#D6F1FF";
}

export interface LampVisual {
  on: boolean;
  fill: string;
  stroke: string;
  opacity: number;
}

export function resolveLampVisual(spec: LightTargetPreset | undefined): LampVisual {
  if (!spec || !spec.on) {
    return {
      on: false,
      fill: "#1E293B",
      stroke: "#475569",
      opacity: 0.35,
    };
  }

  const color = spec.color
    ? spec.color
    : spec.colorTemp !== undefined
      ? kelvinToDisplayHex(spec.colorTemp)
      : "#FFE8BF";

  const bri = spec.brightness ?? 80;
  // 暗い常夜灯でも色が視認できるよう 0.45〜1.0 にマッピング
  const opacity = Number((0.45 + (Math.max(1, Math.min(100, bri)) / 100) * 0.55).toFixed(2));

  return {
    on: true,
    fill: color,
    stroke: color,
    opacity,
  };
}

/**
 * 左から [天井ドーム] [フロア縦バー] [モニター背面] の3灯プレビュー SVG グループを返す。
 * 文字なしで「どのライトが何色で点くか」が一瞬で判別できる。
 */
export function renderThreeLampsGroup(
  preset: RoomLightPreset | undefined,
  centerX: number,
  centerY: number,
  scale = 1,
): string {
  const ceiling = resolveLampVisual(preset?.ceiling);
  const floor = resolveLampVisual(preset?.floor);
  const tapo = resolveLampVisual(preset?.tapo);

  // 基準幅 約108px (-54 .. +54)、高さ 約24px (-12 .. +12)
  return `<g transform="translate(${centerX}, ${centerY}) scale(${scale})">
    <!-- 1. 天井シーリング (丸ドーム) -->
    <circle cx="-38" cy="0" r="10" fill="${ceiling.fill}" fill-opacity="${ceiling.on ? ceiling.opacity : 1}" stroke="${ceiling.stroke}" stroke-width="2.2"/>
    <!-- 2. フロアライト (縦スリムバー) -->
    <rect x="-5" y="-11" width="10" height="22" rx="5" fill="${floor.fill}" fill-opacity="${floor.on ? floor.opacity : 1}" stroke="${floor.stroke}" stroke-width="2.2"/>
    <!-- 3. モニター背面テープライト (横ワイドモニター枠) -->
    <rect x="24" y="-9" width="26" height="18" rx="4" fill="${tapo.fill}" fill-opacity="${tapo.on ? tapo.opacity : 1}" stroke="${tapo.stroke}" stroke-width="2.5"/>
  </g>`;
}

export function fitFontSize(text: string, basePx: number, maxFullChars: number, minPx = 16): number {
  const len = [...text].length;
  if (len <= maxFullChars) {
    return basePx;
  }
  const scaled = Math.floor((basePx * maxFullChars) / len);
  return Math.max(minPx, scaled);
}
