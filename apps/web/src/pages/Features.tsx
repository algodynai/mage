import { FeatureList } from "../components/features/FeatureList";
import { SettingsPage } from "../components/settings";
import { isDesktopWindow } from "../lib/desktop-window";
import type { GatewayName } from "../api/gateway";
import { AdminGatewayVisit, useAdminGateway } from "./admin/AdminGatewayVisit";

const lead = (place: string) => `Turn parts of Mage on or off for every agent on ${place}.`;

/** The features of this single-user gateway. */
export default function Features() {
  const place = () => isDesktopWindow() ? "this computer" : "this gateway";
  return <SettingsPage account title="Features" lead={lead(place())}>
    <FeatureList place={place()} />
  </SettingsPage>;
}

/** The features of a gateway, in Administration. */
export function AdminFeatures() {
  const gateway = useAdminGateway();
  const place = (name: GatewayName) => name ?? "this gateway";
  return <SettingsPage account title="Features" lead={lead(place(gateway()))}>
    <AdminGatewayVisit gateway={gateway} superadmin>
      {(visit) => <FeatureList gateway={visit.gateway} requester={visit.requester} place={place(visit.gateway)} />}
    </AdminGatewayVisit>
  </SettingsPage>;
}
