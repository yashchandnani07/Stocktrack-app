"use client";

import { useStore } from "@/lib/store";
import BottomNav from "@/components/BottomNav";
import LoginScreen from "@/components/LoginScreen";
import { Button, Card } from "@/components/ui";

/**
 * Shows the login screen until someone logs in. The session lives in an
 * httpOnly cookie; the store loads identity + data from the API on mount.
 */
export default function AuthGate({ children }: { children: React.ReactNode }) {
  const { state, hydrated, loadError, retryLoad } = useStore();

  if (!hydrated) {
    return (
      <div className="flex min-h-dvh flex-col items-center justify-center px-4">
        <p className="text-[length:calc(15px_*_var(--st-font-scale,1))] font-semibold text-ink">StockTrack</p>
        <p className="mt-1 text-sm text-muted">Loading…</p>
      </div>
    );
  }
  if (loadError) {
    return (
      <div className="flex min-h-dvh flex-col justify-center px-4 py-10">
        <div className="mx-auto w-full max-w-sm">
          <Card className="p-5 text-center">
            <h1 className="text-lg font-bold text-ink">
              Could not load StockTrack
            </h1>
            <p className="mt-2 text-sm text-muted">{loadError}</p>
            <Button onClick={retryLoad} className="mt-4 w-full">
              Retry
            </Button>
          </Card>
        </div>
      </div>
    );
  }
  if (!state.session.authId) {
    return <LoginScreen />;
  }
  return (
    <>
      <div className="mx-auto w-full max-w-3xl min-h-dvh">
        <main className="pb-28">{children}</main>
      </div>
      <BottomNav />
    </>
  );
}
