"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useStore } from "@/lib/store";
import { Button, Card, ErrorBanner, Field, inputClass } from "@/components/ui";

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
    <div className="flex min-h-dvh flex-col justify-center px-4 py-10">
      <div className="mx-auto w-full max-w-sm">
        <div className="mb-8 flex flex-col items-center text-center">
          <span
            aria-hidden="true"
            className="flex h-16 w-16 items-center justify-center rounded-2xl bg-accent text-white"
          >
            <svg
              width="34"
              height="34"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M21 8l-9-5-9 5v8l9 5 9-5V8z" />
              <path d="M3 8l9 5 9-5" />
              <path d="M12 13v8" />
            </svg>
          </span>
          <h1 className="mt-4 text-2xl font-bold text-ink">StockTrack</h1>
          <p className="mt-1 text-sm text-muted">
            Stock, purchase and sales entries for your business
          </p>
        </div>

        <Card className="p-5">
          <form onSubmit={onSubmit} className="space-y-4">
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
        </Card>

        <p className="mt-5 text-center text-xs text-faint">
          Forgot your password? Ask the owner.
        </p>
      </div>
    </div>
  );
}
