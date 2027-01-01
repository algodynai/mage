import { createContext } from "solid-js";

/** Where a block keeps what the person opened, outside its components. */
export type OpenState = { disclosures: Map<string, boolean>; block: string };

export const OpenStateContext = createContext<OpenState>();
