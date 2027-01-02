/* "This name matches this text", for the palette of the web app and the chat search of the gateway. */

export const nameWords = (text: string) => text.toLowerCase().split(/\s+/).filter(Boolean);

/** A word matches the start of a word of the name. From 3 letters it also matches inside a word. */
export function matchesName(name: string, words: string[]) {
  const lower = name.toLowerCase();
  const parts = lower.split(/[^\p{L}\p{N}]+/u);
  return words.every((word) => parts.some((part) => part.startsWith(word)) || (word.length > 2 && lower.includes(word)));
}
