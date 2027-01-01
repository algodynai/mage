import { createContext } from "solid-js";

/** Where a block keeps what the person opened and chose, outside its components. */
export type OpenState = { disclosures: Map<string, boolean>; values?: Map<string, unknown>; block: string };

export const OpenStateContext = createContext<OpenState>();
