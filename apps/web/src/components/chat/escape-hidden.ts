// Control characters (but not new line and tab), format, surrogate, private, unassigned, and line separator characters,
// default-ignorable characters (variation selectors, tag characters, U+034F, U+2061), and the backslash.
const HIDDEN = /(?![\n\t])[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Cn}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\\]/gu;

/** The agent selects these texts. Each hidden character shows as an escape such as \u202E. A backslash shows as two. */
export function escapeHidden(value: string): string {
  return value.replace(HIDDEN, (char) => {
    if (char === "\\") return "\\\\";
    const code = (char.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0");
    return code.length > 4 ? `\\u{${code}}` : `\\u${code}`;
  });
}
