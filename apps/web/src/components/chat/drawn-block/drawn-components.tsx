import type { Component, JSX } from "solid-js";
import type { UiComponentName } from "@mage/shared/ui-catalog";
import { BarChart } from "./bar-chart";
import { Compare } from "./compare";
import { Badge, Code, Divider, Heading, List, Stat, Text } from "./content";
import { LineChart } from "./line-chart";
import { Flow } from "./flow";
import { Diagram } from "./diagram";
import { Details, Grid, Panel, Stack } from "./layout";
import { Meter } from "./meter";
import { Table } from "./table";
import { Timeline } from "./timeline";

export type DrawnProps = {
  props: Record<string, unknown>;
  live: boolean;
  /** No more text of this block arrives: its closing fence is there, or the reply is finished. */
  complete: boolean;
  /** The place of the component in its block. */
  path: string;
  /** The parser left out an entry that gives the values of this component their places. */
  moved: boolean;
  children?: JSX.Element;
};

const components: Record<UiComponentName, Component<DrawnProps>> = {
  Stack, Grid, Panel, Heading, Text, List, Badge, Divider, Code, Stat, Table, Compare, BarChart, Meter, Timeline, Details,
  LineChart, Flow, Diagram,
};

export const drawnComponents: Record<string, Component<DrawnProps>> = components;
