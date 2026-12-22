/** Below this OKLCH chroma a color reads as gray, so a team tile shows no hue (the default team color #6b7280 is about 0.02). */
const GRAY_CHROMA = 0.05;

const linear = (channel: number) => channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;

/** The OKLCH hue in degrees of a `#rgb` or `#rrggbb` team color, or `undefined` for no color, a gray or anything else. */
export function teamHue(color: string | null | undefined): number | undefined {
  const match = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(color?.trim() ?? "");
  if (!match) return;
  const digits = match[1]!.length === 3 ? [...match[1]!].map((digit) => digit + digit).join("") : match[1]!;
  const [r, g, b] = [0, 2, 4].map((at) => linear(parseInt(digits.slice(at, at + 2), 16) / 255)) as [number, number, number];
  // sRGB to OKLab (Ottosson).
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const a = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const bAxis = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  if (Math.hypot(a, bAxis) < GRAY_CHROMA) return;
  return (Math.atan2(bAxis, a) * 180 / Math.PI + 360) % 360;
}
/** The ten selectable team colors. Users pick these, so they stay literal. */
export const TEAM_COLOR_OPTIONS = [
  { hex: "#6b7280", name: "Gray" },
  { hex: "#ef4444", name: "Red" },
  { hex: "#f97316", name: "Orange" },
  { hex: "#eab308", name: "Yellow" },
  { hex: "#22c55e", name: "Green" },
  { hex: "#14b8a6", name: "Teal" },
  { hex: "#3b82f6", name: "Blue" },
  { hex: "#6366f1", name: "Indigo" },
  { hex: "#a855f7", name: "Purple" },
  { hex: "#ec4899", name: "Pink" },
] as const;
