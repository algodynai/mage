import { createMemo, Index } from "solid-js";
import { fullRows, keptPlaces, list, shown } from "@mage/shared/ui-values";
import { Rich } from "./values";
import type { DrawnProps } from "./drawn-components";

export function Table(component: DrawnProps) {
  const columns = () => list(component.props.columns);
  const rows = createMemo(() => keptPlaces(fullRows(list(component.props.rows).filter(Array.isArray), (row: unknown[]) => row,
    columns().length, component.live), component.moved, component.live));
  return <div class="g-scroll">
    <table>
      <thead><tr><Index each={columns()}>{(column) => <th>{shown(column())}</th>}</Index></tr></thead>
      <tbody>
        <Index each={rows()}>{(row, index) => <tr classList={{ hi: component.props.highlightRow === index }}>
          <Index each={row() as unknown[]}>{(value) =>
            <td classList={{ "g-number": /^[-−+$€£]?[\d.,]+%?$/.test(shown(value())) }}><Rich text={value()} /></td>
          }</Index>
        </tr>}</Index>
      </tbody>
    </table>
  </div>;
}
