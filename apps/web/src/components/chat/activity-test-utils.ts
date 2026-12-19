import { queryAllByText } from "@testing-library/dom";

export function activityDisclosures(container: HTMLElement, label: string | RegExp) {
  return queryAllByText(container, label).flatMap((element) => {
    const summary = element.closest("summary");
    return summary ? [summary] : [];
  });
}

export function activityDisclosure(container: HTMLElement, label: string | RegExp) {
  const matches = activityDisclosures(container, label);
  if (matches.length !== 1) throw new Error(`Expected one disclosure for ${label}, found ${matches.length}`);
  return matches[0];
}
