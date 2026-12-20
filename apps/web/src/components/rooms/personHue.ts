/** A stable 0-359 hue derived from a person's name, for tinted initial avatars. */
export function personHue(name: string) {
  let hash = 0;
  for (const char of name) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return hash % 360;
}
