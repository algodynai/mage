import { ExtensionIcon } from "./ExtensionIcon";
import { ExtensionSettings, useExtensionSettings } from "./ExtensionSettings";
import { ReleaseCatalog } from "./ReleaseCatalog";

export default function AdminExtensionsPage() {
  const settings = useExtensionSettings();
  return <ReleaseCatalog gateway={settings.gateway()} ready={settings.choice.ready()} canWrite={settings.canWrite()}
    icon={(src) => <ExtensionIcon src={src} />}
    frame={(actions, content) => (
      <ExtensionSettings kind="extensions" settings={settings} actions={actions}>
        <div hidden={settings.visibility()}>{content}</div>
      </ExtensionSettings>
    )} />;
}
