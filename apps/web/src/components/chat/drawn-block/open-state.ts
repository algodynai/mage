import type { Answered, AnswerValues } from "@mage/shared/types";
import { createContext } from "solid-js";

/** The answer of one reply through a `Button`. Each accessor is reactive, because a block is its own Solid root. */
export type Answering = {
  record: () => Answered | undefined;
  /** The name of the person who answered, when this is another person. */
  otherName?: () => string | undefined;
  /** A press can send now. */
  open: () => boolean;
  pending: () => boolean;
  /** Why the last press of this button failed. */
  error: (button: string) => string | undefined;
  press: (button: string, sentence: string, values: AnswerValues) => void;
  /** True once, for the block where the person pressed. */
  takeFocus: (block: string) => boolean;
};

/** Where a block keeps what the person opened and chose, outside its components. */
export type OpenState = { disclosures: Map<string, boolean>; values?: Map<string, unknown>; block: string };

export const OpenStateContext = createContext<OpenState>();
