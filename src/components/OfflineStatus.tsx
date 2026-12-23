"use client";

import { useEffect, useRef, useState } from "react";
import { useStore } from "@/lib/store";

/**
 * Offline status bar + toasts + service-worker registration.
 *
 * The bar is text only and appears only when relevant (offline, pending,
 * syncing, needs attention) — nothing when online and clean. Tapping it
 * retries sync manually. Theme tokens only (ink/paper pair), so it
 * follows light/dark redesigns.
 */
export default function OfflineStatus() {
  const {
    state,
    online,
    usingCache,
    revalidating,
    lastSyncAt,
    outbox,
    syncing,
    syncNow,
    toast,
    dismissToast,
  } = useStore();
  const [updateReady, setUpdateReady] = useState(false);
  const waitingWorker = useRef<ServiceWorker | null>(null);
  const reloading = useRef(false);

  // Register the service worker; surface updates as a tap-to-reload toast
  // instead of swapping the UI mid-entry. Queue (IndexedDB) is untouched.
  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;

    const watch = (worker: ServiceWorker | null) => {
      if (!worker) return;
      worker.addEventListener("statechange", () => {
        if (
          worker.state === "installed" &&
          navigator.serviceWorker.controller
        ) {
          waitingWorker.current = worker;
          setUpdateReady(true);
        }
      });
    };

    navigator.serviceWorker
      .register("/sw.js")
      .then((reg) => {
        if (reg.waiting && navigator.serviceWorker.controller) {
          waitingWorker.current = reg.waiting;
          setUpdateReady(true);
        }
        reg.addEventListener("updatefound", () => watch(reg.installing));
      })
      .catch(() => {
        /* No SW (unsupported/insecure): app still works online, and the
           IndexedDB queue still flushes on foreground triggers. */
      });

    const onControllerChange = () => {
      if (reloading.current) return;
      // Only reload when the user tapped the update toast.
      if (waitingWorker.current) {
        reloading.current = true;
        window.location.reload();
      }
    };
    navigator.serviceWorker.addEventListener(
      "controllerchange",
      onControllerChange
    );
    return () => {
      navigator.serviceWorker.removeEventListener(
        "controllerchange",
        onControllerChange
      );
    };
  }, []);

  const pending = outbox.filter((r) => r.status === "pending").length;
  const failed = outbox.filter((r) => r.status === "failed").length;
  const loggedIn = Boolean(state.session.authId);

  let statusText: string | null = null;
  if (loggedIn) {
    if (syncing) statusText = "Syncing…";
    else if (!online || (usingCache && !revalidating)) {
      // Genuinely offline, or the fresh fetch after a snapshot paint
      // failed. While that fetch is still running online, no banner:
      // the data is being refreshed, not stale.
      const time = lastSyncAt
        ? new Date(lastSyncAt).toLocaleTimeString([], {
            hour: "numeric",
            minute: "2-digit",
          })
        : null;
      statusText = !online
        ? time
          ? `Offline — showing data from ${time}`
          : "Offline"
        : time
          ? `Can't reach server — showing data from ${time}`
          : "Can't reach server";
      if (pending > 0) statusText += ` · ${pending} pending`;
    } else if (failed > 0)
      statusText = `${failed} ${
        failed === 1 ? "entry needs" : "entries need"
      } attention`;
    else if (pending > 0) statusText = `${pending} pending`;
  }

  return (
    <>
      {statusText && (
        <button
          type="button"
          onClick={syncNow}
          aria-label={`${statusText}. Tap to sync now.`}
          className="sticky top-0 z-40 w-full bg-ink text-paper text-[length:calc(13px_*_var(--st-font-scale,1))] font-medium text-center px-4 py-2 print:hidden"
        >
          {statusText}
        </button>
      )}

      {(toast || updateReady) && (
        <div className="fixed inset-x-0 bottom-24 z-50 flex flex-col items-center gap-2 px-4 print:hidden">
          {updateReady && (
            <button
              type="button"
              onClick={() => {
                waitingWorker.current?.postMessage({ type: "SKIP_WAITING" });
                // Fallback if controllerchange does not fire promptly.
                setTimeout(() => {
                  if (!reloading.current) {
                    reloading.current = true;
                    window.location.reload();
                  }
                }, 1500);
              }}
              className="min-h-[48px] px-5 rounded-xl bg-ink text-paper text-sm font-semibold shadow-sheet"
            >
              Update available — tap to reload
            </button>
          )}
          {toast && (
            <button
              type="button"
              onClick={dismissToast}
              className="min-h-[48px] px-5 rounded-xl bg-ink text-paper text-sm font-medium shadow-sheet"
            >
              {toast}
            </button>
          )}
        </div>
      )}
    </>
  );
}
