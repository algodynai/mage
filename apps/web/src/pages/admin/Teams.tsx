import { SettingsPage } from "../../components/settings";
import { Teams } from "../Teams";
import { AdminGatewayVisit, useAdminGateway } from "./AdminGatewayVisit";

export default function AdminTeamsPage() {
  const gateway = useAdminGateway();
  return <SettingsPage surface>
    <AdminGatewayVisit gateway={gateway} localRedirect="/agents">
      {(visit) => <Teams gateway={visit.gateway} requester={visit.requester} />}
    </AdminGatewayVisit>
  </SettingsPage>;
}
