import { createContext, createEffect, createMemo, untrack, useContext } from "solid-js";
import { boundVariable, controlValue } from "@mage/shared/ui-values";
import type { DrawnProps } from "./drawn-components";

/** The values of one block, and whether the person can change them. */
export type Values = {
  /** Reads the store and follows it. */
  read: (variable: string) => unknown;
  write: (variable: string, value: unknown) => void;
  /** A change by the person. */
  change: (variable: string, value: unknown) => void;
  enabled: () => boolean;
  /** What a `Button` of this block needs. */
  button: {
    off: () => boolean;
    error: (path: string) => string | undefined;
    press: (path: string, sentence: string) => void;
  };
  /** The count of changes by the person, and that count at the last correction of each control. */
  changes: number;
  corrected: Map<string, number>;
};

export const ValuesContext = createContext<Values>();

/** Connects one control to its variable. `range` names what its corrected value depends on, next to the value. */
export function useControl(component: DrawnProps, range: () => string = () => "") {
  const values = useContext(ValuesContext)!;
  const variable = () => boundVariable(component.props.value);
  const held = () => variable() === undefined ? component.props.value : values.read(variable()!);
  // One time for each change, also when each of many buttons asks for it.
  const value = createMemo(() => controlValue(component.typeName, component.props, held()));
  const limits = createMemo(range);
  createEffect(() => {
    limits();
    if (component.live) return;
    untrack(() => {
      const name = variable();
      // One correction for each change, so a range that depends on its own value cannot change for ever.
      if (name === undefined || values.corrected.get(component.path) === values.changes) return;
      const current = held();
      const next = value();
      if (Object.is(current, next)) return;
      values.corrected.set(component.path, values.changes);
      values.write(name, next);
    });
  });
  return {
    value,
    disabled: () => component.live || !values.enabled() || variable() === undefined,
    change: (next: unknown) => {
      const name = variable();
      if (name !== undefined) values.change(name, next);
    },
  };
}
