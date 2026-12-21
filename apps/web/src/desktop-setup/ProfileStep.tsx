import { Show, createEffect, createSignal, onCleanup } from "solid-js";
import { isProfileEmail, profileFieldErrors } from "@mage/shared/local-profile";
import { useLocalProfile } from "../api/local-profile";
import { UserAvatar } from "../components/UserAvatar";
import { Button } from "../components/ui/Button";
import { TextField } from "../components/ui/Field";
import { Icon } from "../components/ui/Icon";

export function ProfileStep(props: { busy: boolean; error?: string; onSave: (name: string, email: string) => void }) {
  const profile = useLocalProfile();
  const [draftName, setName] = createSignal<string>();
  const [draftEmail, setEmail] = createSignal<string>();
  const name = () => draftName() ?? profile()?.name ?? "";
  const email = () => draftEmail() ?? profile()?.email ?? "";
  const [nameError, setNameError] = createSignal(false);
  const [emailError, setEmailError] = createSignal(false);
  const [gravatar, setGravatar] = createSignal<string>();
  let form!: HTMLFormElement;

  createEffect(() => {
    const value = email().trim().toLowerCase();
    setGravatar(undefined);
    if (!isProfileEmail(value) || !globalThis.crypto?.subtle) return;
    let active = true;
    const timer = setTimeout(async () => {
      try {
        const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
        if (!active) return;
        const hash = Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0")).join("");
        setGravatar(`https://gravatar.com/avatar/${hash}?s=256&d=404`);
      } catch {
        // Keep the decorative icon if hashing is unavailable.
      }
    }, 350);
    onCleanup(() => { active = false; clearTimeout(timer); });
  });

  function save() {
    if (props.busy) return;
    const validName = !!name().trim();
    const validEmail = isProfileEmail(email());
    setNameError(!validName);
    setEmailError(!validEmail);
    if (!validName) form.querySelector<HTMLInputElement>("#setup-profile-name")?.focus();
    else if (!validEmail) form.querySelector<HTMLInputElement>("#setup-profile-email")?.focus();
    else props.onSave(name().trim(), email().trim());
  }

  const failed = () => !!props.error && !props.busy;
  const locked = () => props.busy || failed();

  function submit(event: SubmitEvent) {
    event.preventDefault();
    save();
  }

  return <>
    <UserAvatar iconFallback fallbackIcon="user-round" image={profile()?.photoUrl} fallbackImage={gravatar()} class="wizard-avatar" />
    <h1 class="ui-access__title">What should your agents call you?</h1>
    <form ref={form} class="wizard-form" noValidate onSubmit={submit}>
      <TextField variant="access" label="Name" id="setup-profile-name" autocomplete="name" value={name()} disabled={locked()}
        aria-invalid={nameError() ? "true" : undefined}
        aria-describedby={nameError() ? "setup-profile-name-error" : undefined}
        onInput={(event) => {
          setName(event.currentTarget.value);
          if (nameError()) setNameError(!name().trim());
        }} />
      <Show when={nameError()}>
        <p id="setup-profile-name-error" role="status" class="wizard-field-error">
          <Icon name="circle-alert" aria-hidden="true" />{profileFieldErrors.name}
        </p>
      </Show>
      <TextField variant="access" label="Email" id="setup-profile-email" type="email" autocomplete="email" placeholder="name@example.com"
        value={email()} disabled={locked()}
        aria-invalid={emailError() ? "true" : undefined}
        aria-describedby={emailError() ? "setup-profile-email-error" : "setup-profile-email-help"}
        onInput={(event) => {
          setEmail(event.currentTarget.value);
          if (emailError()) setEmailError(!isProfileEmail(email()));
        }} onBlur={() => { if (email().trim()) setEmailError(!isProfileEmail(email())); }} />
      <Show when={emailError()} fallback={
        <p id="setup-profile-email-help" class="wizard-help">If this email has a Gravatar, it becomes your photo.</p>
      }>
        <p id="setup-profile-email-error" role="status" class="wizard-field-error">
          <Icon name="circle-alert" aria-hidden="true" />{profileFieldErrors.email}
        </p>
      </Show>
      <Show when={props.error}>
        {(message) => <p class="wizard-field-error" role="alert">
          <Icon name="circle-alert" aria-hidden="true" />{message()}{" "}<button type="button" class="wizard-retry" disabled={props.busy} onClick={save}>Try again</button>
        </p>}
      </Show>
      <Button variant="primary" size="lg" class="wizard-cta" type="submit" disabled={locked()}>{props.busy ? "Saving…" : "Continue"}</Button>
    </form>
  </>;
}
