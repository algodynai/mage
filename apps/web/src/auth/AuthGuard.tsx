import { useLocation, useNavigate } from "@solidjs/router";
import { Show, createEffect, createMemo, createSignal, type JSX } from "solid-js";
import { AccessPage, AccessWait } from "../components/AccessPage";
import { Button } from "../components/ui/Button";
import { signOut, useSession } from "./client";
import { usePendingApprovalRefresh } from "./approval";
import { capabilities, configuredPlatformName } from "../lib/capabilities";

type SessionUser = {
  id?: string;
  email?: string | null;
  approved?: boolean | null;
};

function PendingApproval(props: { email?: string | null }) {
  const [signingOut, setSigningOut] = createSignal(false);

  async function handleSignOut() {
    setSigningOut(true);
    try {
      await signOut();
    } finally {
      window.location.assign("/login");
    }
  }

  return (
    <AccessPage title="Waiting for approval">
      <p class="ui-access__lead">
        An admin of this gateway needs to approve <b>{props.email ?? ""}</b> before you can use{" "}
        {configuredPlatformName()}. This page updates as soon as they do.
      </p>
      <div class="ui-access__actions">
        <Button variant="secondary" size="md" class="ui-access__signout" disabled={signingOut()} onClick={() => void handleSignOut()}>
          {signingOut() ? "Signing out…" : "Sign out"}
        </Button>
      </div>
    </AccessPage>
  );
}

export default function AuthGuard(props: { children?: JSX.Element }) {
  const navigate = useNavigate();
  const location = useLocation();
  const session = useSession();
  const sessionState = createMemo(() => session());
  const user = createMemo(
    () => (sessionState().data?.user ?? null) as SessionUser | null
  );
  const approvedFromMe = usePendingApprovalRefresh(user);
  const hasAccess = createMemo(
    () => user()?.approved !== false || approvedFromMe()
  );

  createEffect(() => {
    if (!capabilities.multiUser) return;
    const state = sessionState();
    if (state.isPending) return;
    if (!state.data) {
      const returnTo = encodeURIComponent(location.pathname + location.search);
      void navigate(`/login?returnTo=${returnTo}`, { replace: true });
    }
  });

  return (
    <Show when={!capabilities.multiUser} fallback={
      <Show when={!sessionState().isPending} fallback={<AccessWait message="Checking your session…" />}>
        <Show when={sessionState().data} fallback={<AccessWait message="Redirecting to login…" />}>
          <Show when={hasAccess()} fallback={<PendingApproval email={user()?.email} />}>
            {props.children}
          </Show>
        </Show>
      </Show>
    }>
      {props.children}
    </Show>
  );
}
