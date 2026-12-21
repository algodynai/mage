import { configuredPlatformName } from "../lib/capabilities";
import { EmptyState } from "../components/ui/EmptyState";

export function RemovedFeature() {
  return (
    <EmptyState variant="page" icon="archive" title="This feature was removed"
      actions={[{ label: "Go to Chats", href: "/" }]}>
      This bookmark points to a retired {configuredPlatformName()} feature.
    </EmptyState>
  );
}
