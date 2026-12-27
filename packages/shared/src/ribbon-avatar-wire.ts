export const ribbonShapes = ["petal", "round", "kite", "wave"] as const;
export const ribbonMoods = ["calm", "happy", "curious", "focused"] as const;
export const ribbonColors = ["periwinkle", "mint", "blue", "rose", "sand", "lime", "plum", "coral", "ink"] as const;

export type RibbonAvatar = {
  shape: (typeof ribbonShapes)[number];
  mood: (typeof ribbonMoods)[number];
  color: (typeof ribbonColors)[number];
};

export function isRibbonAvatar(value: unknown): value is RibbonAvatar {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  if (Object.keys(value).length !== 3) return false;
  const { shape, mood, color } = value as Record<string, unknown>;
  return (
    typeof shape === "string" && (ribbonShapes as readonly string[]).includes(shape) &&
    typeof mood === "string" && (ribbonMoods as readonly string[]).includes(mood) &&
    typeof color === "string" && (ribbonColors as readonly string[]).includes(color)
  );
}

export function encodeRibbonAvatar({ shape, mood, color }: RibbonAvatar): string {
  return `ribbon:v1:${shape}:${mood}:${color}`;
}

export function decodeRibbonAvatar(value?: string | null): RibbonAvatar | undefined {
  if (!value?.startsWith("ribbon:v1:")) return undefined;
  const [shape, mood, color, ...extra] = value.slice(10).split(":");
  if (extra.length) return undefined;
  const candidate = { shape, mood, color };
  return isRibbonAvatar(candidate) ? candidate : undefined;
}

export function agentIdFromName(name: string): string {
  return name.replace(/[^a-zA-Z0-9]+/g, "-").toLowerCase().replace(/^-|-$/g, "") || "agent";
}
