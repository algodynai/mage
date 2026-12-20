import { Icon } from "../components/ui/Icon";
import { Show, createSignal, onCleanup } from "solid-js";
import { isProfileEmail, profileFieldErrors, profilePhotoError, profilePhotoLimit, profilePhotoTypes } from "@mage/shared/local-profile";
import { loadLocalProfile, profileLoadFailed, saveLocalPhoto, saveLocalProfile, useLocalProfile } from "../api/local-profile";
import { UserAvatar } from "../components/UserAvatar";
import { SettingRow, SettingsSection } from "../components/settings";
import { Button } from "../components/ui/Button";
import { Notice } from "../components/ui/Notice";
import "./LocalProfileSettings.css";

function ProfileField(props: {
  field: "name" | "email";
  label: string;
  description: string;
  placeholder: string;
  saved?: string | null;
  ready: boolean;
}) {
  const [draft, setDraft] = createSignal<string>();
  const [saving, setSaving] = createSignal(false);
  const [error, setError] = createSignal("");
  const [savedNotice, setSavedNotice] = createSignal(false);
  let timer: ReturnType<typeof setTimeout>;
  onCleanup(() => clearTimeout(timer));
  const value = () => draft() ?? props.saved ?? "";
  const invalid = () => error() === profileFieldErrors[props.field];

  function clearStatus() {
    clearTimeout(timer);
    setSavedNotice(false);
    setError("");
  }

  async function commit() {
    if (saving() || !props.ready) return;
    const trimmed = value().trim();
    if (trimmed === (props.saved ?? "")) {
      setDraft(undefined);
      setError("");
      return;
    }
    clearStatus();
    if (!trimmed || (props.field === "email" && !isProfileEmail(trimmed))) {
      setError(profileFieldErrors[props.field]);
      return;
    }
    setSaving(true);
    try {
      await saveLocalProfile({ [props.field]: trimmed });
      setDraft(undefined);
      setSavedNotice(true);
      timer = setTimeout(() => setSavedNotice(false), 2000);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not save your profile. Try again.");
    } finally {
      setSaving(false);
    }
  }

  return <SettingRow label={props.label} help={props.description} error={props.field === "email" && invalid()
    ? <>Enter an email like <a href="mailto:name@example.com">name@example.com</a>.</>
    : error() || undefined}>
    {(field) => <>
      <span role="status" class="setting-saved"><Show when={savedNotice()}><Icon name="check" aria-hidden="true" />Saved</Show></span>
      <input id={field.id} type={props.field === "email" ? "email" : "text"} autocomplete={props.field}
        class="setting-input" placeholder={props.placeholder} value={value()}
        aria-describedby={field.describedBy}
        aria-invalid={invalid()} disabled={!props.ready} readOnly={saving()}
        onInput={(event) => { setDraft(event.currentTarget.value); clearStatus(); }}
        onBlur={() => void commit()}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            void commit();
          } else if (event.key === "Escape") {
            setDraft(undefined);
            clearStatus();
          }
        }} />
    </>}
  </SettingRow>;
}

export function LocalProfileSettings() {
  const profile = useLocalProfile();
  const [photoError, setPhotoError] = createSignal("");
  const [changingPhoto, setChangingPhoto] = createSignal<"upload" | "remove">();
  const [loadedImage, setLoadedImage] = createSignal<string>();
  let fileInput!: HTMLInputElement;
  let uploadButton: HTMLButtonElement | undefined;
  const uploaded = () => profile()?.photoUrl;
  const gravatar = () => profile()?.gravatarUrl;
  const description = () => {
    if (uploaded()) return "Your uploaded photo. Remove it to go back to your Gravatar or the default icon.";
    if (gravatar() && gravatar() === loadedImage()) return `From Gravatar, for ${profile()?.email}.`;
    if (profile()?.email) return "No photo yet. Upload one here, or add one on Gravatar for your email.";
    return "Upload a photo, or add your email below to use your Gravatar.";
  };

  async function changePhoto(file?: File) {
    if (changingPhoto()) return;
    setPhotoError("");
    if (file && (!profilePhotoTypes.some((type) => type === file.type) || file.size > profilePhotoLimit)) {
      setPhotoError(profilePhotoError);
      return;
    }
    setChangingPhoto(file ? "upload" : "remove");
    try {
      await saveLocalPhoto(file);
    } catch (cause) {
      setPhotoError(cause instanceof Error ? cause.message : "Could not save your photo. Try again.");
    } finally {
      setChangingPhoto(undefined);
      uploadButton?.focus();
    }
  }

  return <SettingsSection title="Profile" help="What your agents call you, and what people see in shared rooms.">
    <Show when={profileLoadFailed()}>
      <Notice onAction={() => void loadLocalProfile()}>Could not load your profile.</Notice>
    </Show>
    <SettingRow label="Photo" help={description()} error={photoError() || undefined}>
      <UserAvatar image={uploaded()} fallbackImage={gravatar()} iconFallback class="profile-settings-avatar" onLoad={setLoadedImage}
        onError={(src) => { if (loadedImage() === src) setLoadedImage(undefined); }} />
      <input ref={fileInput} type="file" accept={profilePhotoTypes.join(",")} hidden onChange={(event) => {
        const file = event.currentTarget.files?.[0];
        event.currentTarget.value = "";
        if (file) void changePhoto(file);
      }} />
      <Button size="sm" ref={(button) => { uploadButton = button; }} disabled={!profile() || !!changingPhoto()}
        onClick={() => fileInput.click()}>
        {changingPhoto() === "upload" ? "Uploading…" : uploaded() ? "Change photo" : "Upload photo"}
      </Button>
      <Show when={uploaded()}>
        <Button size="sm" disabled={!!changingPhoto()} onClick={() => void changePhoto()}>Remove</Button>
      </Show>
    </SettingRow>
    <ProfileField field="name" label="Name" description="Used in chat and in rooms."
      placeholder="Your name" saved={profile()?.name} ready={!!profile()} />
    <ProfileField field="email" label="Email" description="Used to find your Gravatar photo. Never shown to others."
      placeholder="name@example.com" saved={profile()?.email} ready={!!profile()} />
  </SettingsSection>;
}
