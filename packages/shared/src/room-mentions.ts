export function roomMentionId(agentId: string): string {
  const suffix = agentId.lastIndexOf("@");
  return suffix > 0 ? agentId.slice(0, suffix) : agentId;
}

export function roomMentionTokens(text: string, agentIds: readonly string[]): { agentId: string; index: number }[] {
  const mentions = [];
  const targets = [...new Set(agentIds)].map((agentId) => ({ agentId, rawId: roomMentionId(agentId) }));
  for (const match of text.matchAll(/(?<!\w)@([A-Za-z0-9_-]+)/g)) {
    const token = match[1];
    const candidates = targets.filter(({ rawId }) => rawId.toLowerCase() === token.toLowerCase());
    const exact = candidates.filter(({ rawId }) => rawId === token);
    const target = exact.length === 1 ? exact[0] : candidates.length === 1 ? candidates[0] : undefined;
    if (target) mentions.push({ agentId: target.agentId, index: match.index });
  }
  return mentions;
}

export function roomMentions(text: string, agentIds: readonly string[]): string[] {
  return [...new Set(roomMentionTokens(text, agentIds).map(({ agentId }) => agentId))];
}

export type ListedMention = { id: string; index: number; length: number };

/** The mentions of listed agent IDs in a direct chat. An ID can hold `@`, a dot or a space. */
export function listedMentions(text: string, agentIds: readonly string[]): ListedMention[] {
  const ids = [...new Set(agentIds)].sort((a, b) => b.length - a.length);
  const mentions: ListedMention[] = [];
  for (const { index } of text.matchAll(/(?<![\p{L}\p{N}_])@/gu)) {
    const start = index + 1;
    const fits = (id: string) => text.slice(start, start + id.length).toLowerCase() === id.toLowerCase() &&
      !/^(?:[\p{L}\p{N}_-]|@[\p{L}\p{N}_])/u.test(text.slice(start + id.length));
    const longest = ids.find(fits);
    if (longest === undefined) continue;
    const same = ids.filter((id) => id.length === longest.length && fits(id));
    const id = same.find((candidate) => text.startsWith(candidate, start)) ?? (same.length === 1 ? same[0] : undefined);
    if (id !== undefined) mentions.push({ id, index, length: id.length + 1 });
  }
  return mentions;
}
