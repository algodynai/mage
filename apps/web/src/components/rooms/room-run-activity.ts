import type { FeedDetail } from "@mage/shared/types";
import type { AnswerPart } from "../chat/FeedTranscript";

export function roomRunParts(rounds: Pick<FeedDetail, "parts" | "reasoning" | "toolCalls">[]): AnswerPart[] {
  return rounds.flatMap(({ parts, reasoning, toolCalls }) => parts ?? [
    ...reasoning.map((thinking) => ({ type: "thinking" as const, thinking })),
    ...toolCalls.map((call) => ({ type: "tool" as const, call })),
  ]);
}
