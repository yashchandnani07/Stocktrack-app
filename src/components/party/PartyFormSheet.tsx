"use client";

import { useEffect, useState } from "react";
import { Button, ErrorBanner, Field, Sheet, inputClass } from "@/components/ui";

export interface PartyFormValues {
  name: string;
  phone: string;
}

/**
 * Add / edit party bottom sheet. `onSave` returns an error string to show,
 * or null on success (the sheet then closes itself).
 */
export default function PartyFormSheet({
  open,
  onClose,
  title,
  initial,
  saveLabel,
  onSave,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  initial?: PartyFormValues;
  saveLabel: string;
  onSave: (values: PartyFormValues) => Promise<string | null>;
}) {
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  // Reset the form every time the sheet is opened.
  useEffect(() => {
    if (!open) return;
    setName(initial?.name ?? "");
    setPhone(initial?.phone ?? "");
    setError("");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  async function handleSave() {
    if (saving) return;
    if (!name.trim()) {
      setError("Enter a party name.");
      return;
    }
    setSaving(true);
    const err = await onSave({ name: name.trim(), phone: phone.trim() });
    setSaving(false);
    if (err) {
      setError(err);
      return;
    }
    onClose();
  }

  return (
    <Sheet open={open} onClose={onClose} title={title}>
      <div className="space-y-4">
        <ErrorBanner message={error} />

        <Field label="Name">
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g. Alto"
            autoFocus
            className={inputClass}
          />
        </Field>

        <Field label="Phone" hint="Optional. Used for tap-to-call.">
          <input
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            placeholder="e.g. 98765 43210"
            type="tel"
            inputMode="tel"
            autoComplete="tel"
            className={inputClass}
          />
        </Field>

        <div className="flex gap-3 pt-1">
          <Button variant="outline" onClick={onClose} className="flex-1">
            Cancel
          </Button>
          <Button onClick={handleSave} className="flex-1" disabled={saving}>
            {saving ? "Saving…" : saveLabel}
          </Button>
        </div>
      </div>
    </Sheet>
  );
}
