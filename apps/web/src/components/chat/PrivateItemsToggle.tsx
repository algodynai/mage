import { Icon } from "../ui/Icon";
import { Tooltip } from "../ui/Tooltip";
import { usePrivateItemsVisibility } from "../../lib/private-items";
import "./PrivateItemsToggle.css";

/** The one global switch for other users' private dashboards and jobs. Only a superadmin of the gateway sees it. */
export function PrivateItemsToggle() {
  const { showPrivateItems, togglePrivateItems } = usePrivateItemsVisibility();
  return <Tooltip label={showPrivateItems() ? "Hide other users’ private items" : "Show other users’ private items"}>
    <button type="button" class="private-items-toggle" aria-label="Show other users’ private items"
      aria-pressed={showPrivateItems()} onClick={togglePrivateItems}>
      <Icon name={showPrivateItems() ? "eye" : "eye-off"} aria-hidden="true" />
    </button>
  </Tooltip>;
}
