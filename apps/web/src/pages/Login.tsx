import { useNavigate } from "@solidjs/router";
import { Show, createEffect, createMemo, createSignal } from "solid-js";
import { AccessPage } from "../components/AccessPage";
import { Button } from "../components/ui/Button";
import { TextField } from "../components/ui/Field";
import { Icon } from "../components/ui/Icon";
import { Notice } from "../components/ui/Notice";
import { capabilities } from "../lib/capabilities";
import { usePendingApprovalRefresh } from "../auth/approval";
import { signIn, signUp, useSession } from "../auth/client";
import { safeReturnTo } from "../auth/return-to";

type SessionUser = {
  id?: string;
  approved?: boolean | null;
};

const INVALID_CREDENTIALS = "INVALID_EMAIL_OR_PASSWORD";

function GoogleLogo() {
  return (
    <svg class="ui-access-google-logo" viewBox="0 0 24 24" aria-hidden="true">
      <path fill="#4285F4" d="M23.5 12.3c0-.8-.1-1.6-.2-2.3H12v4.5h6.5a5.6 5.6 0 0 1-2.4 3.6v3h3.9c2.2-2.1 3.5-5.1 3.5-8.8z" />
      <path fill="#34A853" d="M12 24c3.2 0 6-1.1 7.9-2.9l-3.9-3c-1.1.7-2.4 1.2-4 1.2-3.1 0-5.7-2.1-6.6-4.9H1.4v3.1A12 12 0 0 0 12 24z" />
      <path fill="#FBBC05" d="M5.4 14.4a7.2 7.2 0 0 1 0-4.7V6.6h-4a12 12 0 0 0 0 10.9l4-3.1z" />
      <path fill="#EA4335" d="M12 4.8c1.7 0 3.3.6 4.6 1.8l3.4-3.4A12 12 0 0 0 1.4 6.6l4 3.1C6.3 6.9 8.9 4.8 12 4.8z" />
    </svg>
  );
}

export default function LoginPage() {
  const navigate = useNavigate();
  const session = useSession();
  const returnTo = safeReturnTo(window.location.search);
  const callbackURL = new URL(
    returnTo ?? import.meta.env.BASE_URL,
    window.location.origin
  ).href;
  const [googlePending, setGooglePending] = createSignal(false);
  const [passwordPending, setPasswordPending] = createSignal(false);
  const [invalidCredentials, setInvalidCredentials] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const [mode, setMode] = createSignal<"signIn" | "signUp">("signIn");
  const [name, setName] = createSignal("");
  const [email, setEmail] = createSignal("");
  const [password, setPassword] = createSignal("");
  // Older gateways omit authMethods; they only supported Google.
  const googleEnabled = () => capabilities.authMethods?.google ?? true;
  const passwordEnabled = () =>
    capabilities.authMethods?.emailAndPassword ?? false;
  const pending = () => googlePending() || passwordPending();
  const title = () => (mode() === "signUp" ? "Create your account" : "Sign in");
  const user = createMemo(
    () => (session().data?.user ?? null) as SessionUser | null
  );
  const approvedFromMe = usePendingApprovalRefresh(user);
  const hasAccess = createMemo(
    () => session().data && (user()?.approved !== false || approvedFromMe())
  );

  createEffect(() => {
    if (!capabilities.multiUser) {
      void navigate("/", { replace: true });
      return;
    }
    if (hasAccess()) {
      window.location.assign(callbackURL);
    }
  });

  function clearError() {
    setError(null);
    setInvalidCredentials(false);
  }

  async function handleGoogleSignIn() {
    setGooglePending(true);
    clearError();
    try {
      const result = await signIn.social({
        provider: "google",
        callbackURL,
      });
      if (result?.error) {
        setError(result.error.message ?? "Sign-in failed.");
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Sign-in failed.");
    } finally {
      setGooglePending(false);
    }
  }

  async function handlePasswordSubmit(event: SubmitEvent) {
    event.preventDefault();
    setPasswordPending(true);
    clearError();
    try {
      // On success the session refreshes and the effect above performs the
      // same post-login redirect as the Google flow.
      const result =
        mode() === "signUp"
          ? await signUp.email({
              name: name().trim() || email(),
              email: email(),
              password: password(),
            })
          : await signIn.email({ email: email(), password: password() });
      if (result?.error) {
        if (result.error.code === INVALID_CREDENTIALS) {
          setError("That email and password don’t match.");
          setInvalidCredentials(true);
        } else {
          setError(result.error.message ?? "Sign-in failed.");
        }
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Sign-in failed.");
    } finally {
      setPasswordPending(false);
    }
  }

  function switchMode() {
    clearError();
    setMode(mode() === "signUp" ? "signIn" : "signUp");
  }

  const errorLine = () => (
    <Show when={error()}>
      {(message) => (
        <p class="ui-access-error" role="alert">
          <Icon name="circle-alert" aria-hidden="true" />
          <span>{message()}</span>
        </p>
      )}
    </Show>
  );

  return (
    <AccessPage title={title()}>
      <Show when={session().data && user()?.approved === false && !approvedFromMe()}>
        <Notice tone="neutral" role="note">
          Signed in already. Your account is waiting for admin approval.
        </Notice>
      </Show>
      <Show when={googleEnabled()}>
        <Button
          class="ui-access-google"
          variant="secondary"
          size="xl"
          block
          type="button"
          disabled={pending()}
          onClick={() => void handleGoogleSignIn()}
        >
          <GoogleLogo />
          <span>{googlePending() ? "Redirecting to Google…" : "Continue with Google"}</span>
        </Button>
      </Show>
      <Show when={googleEnabled() && passwordEnabled()}>
        <div class="ui-access-or"><span>or</span></div>
      </Show>
      <Show when={passwordEnabled()}>
        <form class="ui-access-form" onSubmit={(event) => void handlePasswordSubmit(event)}>
          <Show when={mode() === "signUp"}>
            <TextField
              variant="access"
              label="Name"
              type="text"
              name="name"
              autocomplete="name"
              value={name()}
              onInput={(event) => setName(event.currentTarget.value)}
            />
          </Show>
          <TextField
            variant="access"
            label="Email"
            type="email"
            name="email"
            autocomplete="email"
            required
            value={email()}
            onInput={(event) => setEmail(event.currentTarget.value)}
            aria-invalid={invalidCredentials() ? "true" : undefined}
          />
          <TextField
            variant="access"
            label="Password"
            type="password"
            name="password"
            autocomplete={mode() === "signUp" ? "new-password" : "current-password"}
            required
            value={password()}
            onInput={(event) => setPassword(event.currentTarget.value)}
            aria-invalid={invalidCredentials() ? "true" : undefined}
          />
          {errorLine()}
          <Button type="submit" variant="primary" size="xl" block disabled={pending()}>
            {mode() === "signUp" ? "Create account" : "Sign in"}
          </Button>
        </form>
      </Show>
      <Show when={!passwordEnabled()}>{errorLine()}</Show>
      <Show when={passwordEnabled()}>
        <p class="ui-access-swap">
          {mode() === "signUp" ? "Have an account? " : "No account? "}
          <button type="button" onClick={switchMode}>
            {mode() === "signUp" ? "Sign in" : "Create one"}
          </button>
        </p>
      </Show>
    </AccessPage>
  );
}
