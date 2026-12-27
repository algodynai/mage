import { useNavigate } from "@solidjs/router";
import { Show, createEffect, createMemo, createSignal, onCleanup } from "solid-js";
import { AccessPage } from "../components/AccessPage";
import { GoogleLogo } from "../components/GoogleLogo";
import { Button } from "../components/ui/Button";
import { TextField } from "../components/ui/Field";
import { Icon } from "../components/ui/Icon";
import { Notice } from "../components/ui/Notice";
import { capabilities } from "../lib/capabilities";
import { isDesktopWindow } from "../lib/desktop-window";
import { onOAuthReturn, openOAuthPopup } from "../lib/oauth-popup";
import { usePendingApprovalRefresh } from "../auth/approval";
import { signIn, signUp, useSession } from "../auth/client";
import { safeReturnTo } from "../auth/return-to";

type SessionUser = {
  id?: string;
  approved?: boolean | null;
};

const INVALID_CREDENTIALS = "INVALID_EMAIL_OR_PASSWORD";
/** The Mac app closes the window with this name after the sign-in. */
const SIGN_IN_WINDOW = "mage-oauth-sign-in";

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

  // The Google window of the Mac app signs in this page too. The page learns it when it gets the focus again.
  const desktop = isDesktopWindow();
  if (desktop) onCleanup(onOAuthReturn(() => void session().refetch()));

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
        // In the Mac app, a redirect of this window opens the system browser, which cannot finish the sign-in.
        ...(desktop ? { disableRedirect: true } : {}),
      });
      if (result?.error) {
        setError(result.error.message ?? "Sign-in failed.");
      } else if (desktop && result?.data?.url) {
        openOAuthPopup(result.data.url, SIGN_IN_WINDOW)?.focus();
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
