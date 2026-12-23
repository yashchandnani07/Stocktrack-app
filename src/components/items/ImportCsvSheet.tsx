"use client";

import { useMemo, useRef, useState } from "react";
import { useStore } from "@/lib/store";
import {
  MAX_IMPORT_BYTES,
  parseItemsCsv,
  type ImportSummary,
  type ParsedCsv,
} from "@/lib/csv";
import { formatQty } from "@/lib/format";
import { Button, ErrorBanner, Sheet } from "@/components/ui";

type Step = "choose" | "preview" | "done";

/**
 * CSV bulk import (owner only — the entry button is owner-gated and the
 * API enforces it). Three steps, one decision each:
 * choose file -> preview (counts, new categories, problem rows,
 * duplicate choice) -> done summary. Imports into the currently
 * selected business, named explicitly on the preview.
 */
export default function ImportCsvSheet({ onClose }: { onClose: () => void }) {
  const { state, actions, currentBusiness } = useStore();
  const [step, setStep] = useState<Step>("choose");
  const [fileName, setFileName] = useState("");
  const [parsed, setParsed] = useState<ParsedCsv | null>(null);
  const [duplicateMode, setDuplicateMode] = useState<"update" | "skip">(
    "update"
  );
  const [error, setError] = useState("");
  const [importing, setImporting] = useState(false);
  const [result, setResult] = useState<ImportSummary | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const existingCategoryNames = useMemo(
    () =>
      new Set(
        state.categories
          .filter((c) => c.businessId === state.currentBusinessId)
          .map((c) => c.name.toLowerCase())
      ),
    [state.categories, state.currentBusinessId]
  );

  const newCategories = useMemo(() => {
    if (!parsed) return [];
    const seen = new Map<string, string>();
    for (const row of parsed.rows) {
      if (!row.category) continue;
      const key = row.category.toLowerCase();
      if (!existingCategoryNames.has(key) && !seen.has(key)) {
        seen.set(key, row.category);
      }
    }
    return [...seen.values()];
  }, [parsed, existingCategoryNames]);

  async function handleFile(file: File) {
    setError("");
    if (file.size > MAX_IMPORT_BYTES) {
      setError(
        "This file is larger than 2 MB. Split it into smaller files and import them one by one."
      );
      return;
    }
    let text: string;
    try {
      text = await file.text();
    } catch {
      setError("Could not read this file. Please try again.");
      return;
    }
    const result = parseItemsCsv(text);
    if (result.fatalError) {
      setError(result.fatalError);
      return;
    }
    setFileName(file.name);
    setParsed(result);
    setStep("preview");
  }

  async function handleImport() {
    if (!parsed || importing || parsed.rows.length === 0) return;
    setImporting(true);
    setError("");
    const res = await actions.importItems(parsed.rows, duplicateMode);
    setImporting(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    // Merge preview issues (rows never sent to the server) into the
    // summary so skipped count/reasons cover the whole file.
    setResult({
      ...res.value,
      skipped: res.value.skipped + parsed.issues.length,
      issues: [...parsed.issues, ...res.value.issues].sort(
        (a, b) => a.rowNumber - b.rowNumber
      ),
    });
    setStep("done");
  }

  const ready = parsed?.rows.length ?? 0;
  const problems = parsed?.issues.length ?? 0;

  return (
    <Sheet open onClose={onClose} title="Import CSV">
      <div className="space-y-4">
        <ErrorBanner message={error} />

        {step === "choose" && (
          <>
            <p className="text-sm text-muted">
              Importing into{" "}
              <span className="font-bold text-ink">{currentBusiness.name}</span>
              . One row per item. Name is required; category, unit, stock,
              barcode and low stock threshold are optional.
            </p>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="w-full min-h-[120px] rounded-card border-2 border-dashed border-line bg-card px-4 py-6 text-center active:bg-paper"
            >
              <span className="block text-[length:calc(15px_*_var(--st-font-scale,1))] font-bold text-ink">
                Choose CSV file
              </span>
              <span className="block text-sm text-muted mt-1">
                Tap to pick a .csv file from this phone
              </span>
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept=".csv,text/csv"
              aria-label="Choose CSV file"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = "";
                if (file) void handleFile(file);
              }}
            />
            <p className="text-center">
              <a
                href="/sample-items.csv"
                download
                className="inline-flex items-center min-h-[44px] px-2 text-sm font-semibold text-accent active:opacity-70"
              >
                Download sample CSV
              </a>
            </p>
          </>
        )}

        {step === "preview" && parsed && (
          <>
            <div>
              <p className="text-[length:calc(15px_*_var(--st-font-scale,1))] font-bold text-ink">
                Importing into {currentBusiness.name}
              </p>
              <p className="text-sm text-muted mt-0.5">
                {fileName} · {ready} {ready === 1 ? "item" : "items"} ready
                {newCategories.length > 0 &&
                  ` · ${newCategories.length} new ${
                    newCategories.length === 1 ? "category" : "categories"
                  }`}
                {problems > 0 &&
                  ` · ${problems} ${problems === 1 ? "row has" : "rows have"} problems`}
              </p>
            </div>

            {newCategories.length > 0 && (
              <div>
                <p className="text-sm font-semibold text-ink mb-2">
                  New categories will be created
                </p>
                <div className="flex flex-wrap gap-2">
                  {newCategories.map((name) => (
                    <span
                      key={name}
                      className="min-h-[36px] px-3.5 inline-flex items-center rounded-full border border-line bg-card text-sm font-semibold text-ink"
                    >
                      {name}
                    </span>
                  ))}
                </div>
              </div>
            )}

            {problems > 0 && (
              <div>
                <p className="text-sm font-semibold text-ink mb-1.5">
                  These rows will be skipped
                </p>
                <ul className="text-sm text-muted space-y-1">
                  {parsed.issues.slice(0, 30).map((issue) => (
                    <li key={`${issue.rowNumber}-${issue.reason}`}>
                      Row {issue.rowNumber}: {issue.reason}
                    </li>
                  ))}
                  {problems > 30 && <li>and {problems - 30} more</li>}
                </ul>
              </div>
            )}

            {ready > 0 && (
              <div className="bg-card border border-line rounded-card overflow-hidden">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-line text-left">
                      <th className="px-3 py-2.5 font-semibold text-muted">Name</th>
                      <th className="px-3 py-2.5 font-semibold text-muted">Category</th>
                      <th className="px-3 py-2.5 font-semibold text-muted text-right">Stock</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {parsed.rows.slice(0, 10).map((row) => (
                      <tr key={row.rowNumber}>
                        <td className="px-3 py-2.5 font-semibold text-ink break-words">
                          {row.name}
                        </td>
                        <td className="px-3 py-2.5 text-muted break-words">
                          {row.category || "—"}
                        </td>
                        <td className="px-3 py-2.5 text-ink text-right">
                          {formatQty(row.openingStock)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {ready > 10 && (
                  <p className="px-3 py-2.5 text-sm text-muted border-t border-line">
                    and {ready - 10} more
                  </p>
                )}
              </div>
            )}

            <fieldset>
              <legend className="text-sm font-semibold text-ink mb-2">
                If an item already exists
              </legend>
              <div className="space-y-2">
                <label className="flex items-start gap-3 min-h-[52px] px-4 py-3 rounded-card border border-line bg-card cursor-pointer">
                  <input
                    type="radio"
                    name="duplicate-mode"
                    value="update"
                    checked={duplicateMode === "update"}
                    onChange={() => setDuplicateMode("update")}
                    className="mt-1 w-5 h-5 shrink-0"
                  />
                  <span>
                    <span className="block text-[length:calc(15px_*_var(--st-font-scale,1))] font-semibold text-ink">
                      Update existing items
                    </span>
                    <span className="block text-[length:calc(13px_*_var(--st-font-scale,1))] text-muted">
                      Category, unit, barcode and low stock threshold are
                      replaced with the file&apos;s values. Opening stock of
                      items that already have entries is kept.
                    </span>
                  </span>
                </label>
                <label className="flex items-start gap-3 min-h-[52px] px-4 py-3 rounded-card border border-line bg-card cursor-pointer">
                  <input
                    type="radio"
                    name="duplicate-mode"
                    value="skip"
                    checked={duplicateMode === "skip"}
                    onChange={() => setDuplicateMode("skip")}
                    className="mt-1 w-5 h-5 shrink-0"
                  />
                  <span>
                    <span className="block text-[length:calc(15px_*_var(--st-font-scale,1))] font-semibold text-ink">
                      Skip existing items
                    </span>
                    <span className="block text-[length:calc(13px_*_var(--st-font-scale,1))] text-muted">
                      Only new items are added. Nothing existing changes.
                    </span>
                  </span>
                </label>
              </div>
            </fieldset>

            <div className="flex gap-2 pt-1">
              <Button
                variant="outline"
                onClick={() => {
                  setStep("choose");
                  setParsed(null);
                  setError("");
                }}
                className="flex-1"
                disabled={importing}
              >
                Back
              </Button>
              <Button
                onClick={handleImport}
                className="flex-[2]"
                disabled={importing || ready === 0}
              >
                {importing
                  ? "Importing…"
                  : `Import ${ready} ${ready === 1 ? "item" : "items"}`}
              </Button>
            </div>
          </>
        )}

        {step === "done" && result && (
          <>
            <div>
              <p className="text-[length:calc(17px_*_var(--st-font-scale,1))] font-bold text-ink">
                Imported {result.created + result.updated}{" "}
                {result.created + result.updated === 1 ? "item" : "items"}{" "}
                into {currentBusiness.name}.
              </p>
              <p className="text-sm text-muted mt-1">
                {result.created} new · {result.updated} updated ·{" "}
                {result.skipped}{" "}
                {result.skipped === 1 ? "row" : "rows"} skipped
                {result.categoriesCreated > 0 &&
                  ` · ${result.categoriesCreated} new ${
                    result.categoriesCreated === 1 ? "category" : "categories"
                  } created`}
              </p>
              {result.stockKept > 0 && (
                <p className="text-sm text-muted mt-1">
                  Opening stock was kept for {result.stockKept}{" "}
                  {result.stockKept === 1 ? "item" : "items"} that already{" "}
                  {result.stockKept === 1 ? "has" : "have"} entries.
                </p>
              )}
            </div>

            {result.issues.length > 0 && (
              <div>
                <p className="text-sm font-semibold text-ink mb-1.5">
                  Skipped rows
                </p>
                <ul className="text-sm text-muted space-y-1">
                  {result.issues.slice(0, 30).map((issue) => (
                    <li key={`${issue.rowNumber}-${issue.reason}`}>
                      Row {issue.rowNumber}: {issue.reason}
                    </li>
                  ))}
                  {result.issues.length > 30 && (
                    <li>and {result.issues.length - 30} more</li>
                  )}
                </ul>
                <p className="text-sm text-muted mt-2">
                  Fix these rows in your sheet and import again — importing
                  the same file twice is safe.
                </p>
              </div>
            )}

            <Button onClick={onClose} className="w-full">
              View items
            </Button>
          </>
        )}
      </div>
    </Sheet>
  );
}
