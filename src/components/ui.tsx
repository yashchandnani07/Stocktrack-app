"use client";

import React from "react";

/* Shared UI primitives. Minimal, calm, big tap targets. No gradients/emoji. */

export function Card({
  children,
  className = "",
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div
      className={`bg-card border border-line rounded-card shadow-card ${className}`}
    >
      {children}
    </div>
  );
}

type ButtonVariant = "primary" | "danger" | "outline" | "ghost" | "dark";

export function Button({
  children,
  onClick,
  variant = "primary",
  className = "",
  disabled = false,
  type = "button",
}: {
  children: React.ReactNode;
  onClick?: () => void;
  variant?: ButtonVariant;
  className?: string;
  disabled?: boolean;
  type?: "button" | "submit";
}) {
  const styles: Record<ButtonVariant, string> = {
    primary: "bg-ink text-paper active:opacity-90",
    danger: "bg-out text-white active:opacity-90",
    dark: "bg-card text-ink border border-line active:opacity-90",
    outline: "bg-card text-ink border border-line active:bg-paper",
    ghost: "bg-transparent text-ink active:bg-card",
  };
  return (
    <button
      type={type}
      onClick={onClick}
      disabled={disabled}
      className={`min-h-[52px] px-6 rounded-full font-semibold text-[length:calc(15px_*_var(--st-font-scale,1))] inline-flex items-center justify-center gap-2 transition-opacity disabled:opacity-40 ${styles[variant]} ${className}`}
    >
      {children}
    </button>
  );
}

export function Chip({
  label,
  active,
  onClick,
}: {
  label: string;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button
      onClick={onClick}
      className={`shrink-0 min-h-[44px] px-4 rounded-full text-sm font-semibold border transition-colors ${
        active
          ? "bg-ink text-paper border-ink"
          : "bg-card text-muted border-line active:bg-paper"
      }`}
    >
      {label}
    </button>
  );
}

export function SearchInput({
  value,
  onChange,
  placeholder,
  autoFocus = false,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder: string;
  autoFocus?: boolean;
}) {
  return (
    <div className="relative">
      <svg
        className="absolute left-3.5 top-1/2 -translate-y-1/2 text-faint"
        width="18"
        height="18"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.2"
        strokeLinecap="round"
      >
        <circle cx="11" cy="11" r="7" />
        <path d="M20 20l-3.5-3.5" />
      </svg>
      <input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        autoFocus={autoFocus}
        className="w-full min-h-[48px] pl-11 pr-4 rounded-xl bg-card border border-line text-[length:calc(15px_*_var(--st-font-scale,1))] text-ink placeholder:text-faint outline-none focus:border-ink/40"
      />
    </div>
  );
}

export function Field({
  label,
  children,
  hint,
}: {
  label: string;
  children: React.ReactNode;
  hint?: string;
}) {
  return (
    <label className="block">
      <span className="block text-sm font-semibold text-ink mb-1.5">
        {label}
      </span>
      {children}
      {hint && <span className="block text-xs text-muted mt-1">{hint}</span>}
    </label>
  );
}

export const inputClass =
  "w-full min-h-[48px] px-4 rounded-xl bg-card border border-line text-[length:calc(15px_*_var(--st-font-scale,1))] text-ink placeholder:text-faint outline-none focus:border-ink/40";

export function Sheet({
  open,
  onClose,
  title,
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  children: React.ReactNode;
}) {
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center">
      <button
        aria-label="Close"
        onClick={onClose}
        className="absolute inset-0 bg-black/70"
      />
      <div className="relative w-full sm:max-w-lg max-h-[94dvh] flex flex-col bg-paper rounded-t-3xl sm:rounded-3xl shadow-sheet animate-sheet-up">
        <div className="flex items-center justify-between px-5 pt-5 pb-3">
          <h2 className="text-[length:calc(22px_*_var(--st-font-scale,1))] font-medium text-ink">{title}</h2>
          <button
            onClick={onClose}
            aria-label="Close"
            className="w-10 h-10 -mr-2 rounded-full flex items-center justify-center text-muted active:bg-accent-soft"
          >
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
              <path d="M5 5l14 14M19 5L5 19" />
            </svg>
          </button>
        </div>
        <div className="overflow-y-auto px-5 pb-6">{children}</div>
      </div>
    </div>
  );
}

export function EmptyState({
  title,
  message,
}: {
  title: string;
  message?: string;
}) {
  return (
    <div className="py-14 px-6 text-center">
      <p className="text-[length:calc(15px_*_var(--st-font-scale,1))] font-semibold text-ink">{title}</p>
      {message && <p className="text-sm text-muted mt-1">{message}</p>}
    </div>
  );
}

export function ErrorBanner({ message }: { message: string }) {
  if (!message) return null;
  return (
    <div className="rounded-xl bg-danger-soft border border-danger/25 px-4 py-3 text-sm font-medium text-danger">
      {message}
    </div>
  );
}

export function PageHeader({
  title,
  subtitle,
  right,
}: {
  title: string;
  subtitle?: string;
  right?: React.ReactNode;
}) {
  return (
    <header className="px-4 pt-6 pb-3 flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0">
        <h1 className="text-[length:calc(32px_*_var(--st-font-scale,1))] leading-9 font-normal text-ink">{title}</h1>
        {subtitle && <p className="text-sm text-muted mt-0.5">{subtitle}</p>}
      </div>
      {right}
    </header>
  );
}
