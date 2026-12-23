"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useStore } from "@/lib/store";
import { Button, ErrorBanner, Field, inputClass } from "@/components/ui";

export default function LoginScreen() {
  const { actions } = useStore();
  const router = useRouter();
  const [id, setId] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);

  async function onSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (submitting) return;
    setSubmitting(true);
    setError("");
    const result = await actions.login(id, password);
    if (!result.ok) {
      setError(result.error);
      setPassword("");
      setSubmitting(false);
    } else {
      // Always land on the Stock home, whatever route logout happened on.
      router.replace("/");
    }
  }

  return (
    <div className="flex min-h-dvh flex-col px-6 py-10">
      <div className="mx-auto flex w-full max-w-sm flex-1 flex-col">
        <p className="font-serif text-[length:calc(22px_*_var(--st-font-scale,1))] font-medium text-ink">StockTrack</p>

        <div className="mt-16">
          <h1 className="font-serif text-[length:calc(44px_*_var(--st-font-scale,1))] leading-[calc(48px_*_var(--st-font-scale,1))] font-normal text-ink">
            Your stock,
            <br />
            in one place
          </h1>
          <p className="mt-4 text-[length:calc(15px_*_var(--st-font-scale,1))] leading-6 text-muted">
            Stock in and stock out entries for your business
          </p>
        </div>

        <form onSubmit={onSubmit} className="mt-12 space-y-4">
          <Field label="Login ID">
            <input
              className={inputClass}
              value={id}
              onChange={(e) => setId(e.target.value)}
              autoComplete="username"
              autoCapitalize="none"
              autoCorrect="off"
              placeholder="Enter your id"
            />
          </Field>
          <Field label="Password">
            <input
              className={inputClass}
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="current-password"
              placeholder="Enter your password"
            />
          </Field>
          <ErrorBanner message={error} />
          <Button type="submit" className="w-full" disabled={submitting}>
            {submitting ? "Logging in…" : "Log in"}
          </Button>
        </form>

        <p className="mt-5 text-center text-xs text-faint">
          Forgot your password? Ask the owner.
        </p>
      </div>
    </div>
  );
}
