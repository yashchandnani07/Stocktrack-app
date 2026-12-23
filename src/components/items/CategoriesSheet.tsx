"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useStore, categoryItemCount } from "@/lib/store";
import { Button, ErrorBanner, Sheet, inputClass } from "@/components/ui";
import { PencilIcon, PlusIcon, TrashIcon } from "./icons";

/**
 * Manage categories for the current business: add, rename inline,
 * delete with confirm (items become uncategorized — handled by store).
 * Rendered fresh each time it opens, so local state starts clean.
 */
export default function CategoriesSheet({ onClose }: { onClose: () => void }) {
  const { state, actions } = useStore();
  const [newName, setNewName] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftName, setDraftName] = useState("");
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const confirmRef = useRef<HTMLDivElement | null>(null);

  // The confirm box opens under the row, often below the sheet's
  // visible area at larger font sizes: bring it into view.
  useEffect(() => {
    if (confirmDeleteId)
      confirmRef.current?.scrollIntoView({ block: "center" });
  }, [confirmDeleteId]);

  const categories = useMemo(
    () =>
      state.categories
        .filter((c) => c.businessId === state.currentBusinessId)
        .sort((a, b) => a.name.localeCompare(b.name)),
    [state.categories, state.currentBusinessId]
  );

  async function handleAdd(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    const result = await actions.addCategory(newName);
    setBusy(false);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setNewName("");
    setError("");
  }

  function startRename(id: string, name: string) {
    setEditingId(id);
    setDraftName(name);
    setConfirmDeleteId(null);
    setError("");
  }

  async function handleRename(id: string) {
    if (busy) return;
    setBusy(true);
    const result = await actions.renameCategory(id, draftName);
    setBusy(false);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setEditingId(null);
    setError("");
  }

  async function handleDelete(id: string) {
    if (busy) return;
    setBusy(true);
    const result = await actions.deleteCategory(id);
    setBusy(false);
    if (!result.ok) {
      setError(result.error);
      setConfirmDeleteId(null);
      return;
    }
    setConfirmDeleteId(null);
    setError("");
  }

  return (
    <Sheet open onClose={onClose} title="Categories">
      <div className="space-y-4 pb-16">
        <ErrorBanner message={error} />

        <form onSubmit={handleAdd} className="flex gap-2">
          <input
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            placeholder="New category name"
            autoComplete="off"
            className={inputClass}
          />
          <Button type="submit" className="shrink-0 px-4" disabled={busy}>
            <PlusIcon size={16} />
            Add
          </Button>
        </form>

        {categories.length === 0 ? (
          <p className="py-8 text-center text-sm text-muted">
            No categories yet. Add your first category above.
          </p>
        ) : (
          <div className="bg-card border border-line rounded-card shadow-card divide-y divide-line overflow-hidden">
            {categories.map((category) => {
              const count = categoryItemCount(state, category.id);
              const isEditing = editingId === category.id;
              const isConfirmingDelete = confirmDeleteId === category.id;
              return (
                <div key={category.id} className="px-4 py-3">
                  {isEditing ? (
                    <div className="flex items-center gap-2">
                      <input
                        value={draftName}
                        onChange={(e) => setDraftName(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") handleRename(category.id);
                          if (e.key === "Escape") setEditingId(null);
                        }}
                        autoFocus
                        autoComplete="off"
                        aria-label={`Rename ${category.name}`}
                        className={inputClass}
                      />
                      <Button
                        onClick={() => handleRename(category.id)}
                        className="shrink-0 px-4"
                        disabled={busy}
                      >
                        Save
                      </Button>
                      <Button
                        variant="outline"
                        onClick={() => setEditingId(null)}
                        className="shrink-0 px-4"
                      >
                        Cancel
                      </Button>
                    </div>
                  ) : (
                    <div className="flex items-center gap-2">
                      <div className="flex-1 min-w-0">
                        <p className="text-[length:calc(15px_*_var(--st-font-scale,1))] font-semibold text-ink truncate">
                          {category.name}
                        </p>
                        <p className="text-[length:calc(13px_*_var(--st-font-scale,1))] text-muted">
                          {count} {count === 1 ? "item" : "items"}
                        </p>
                      </div>
                      <button
                        onClick={() => startRename(category.id, category.name)}
                        aria-label={`Rename ${category.name}`}
                        className="w-11 h-11 shrink-0 rounded-xl flex items-center justify-center text-muted border border-line bg-card active:bg-paper"
                      >
                        <PencilIcon size={17} />
                      </button>
                      <button
                        onClick={() => {
                          setConfirmDeleteId(category.id);
                          setEditingId(null);
                          setError("");
                        }}
                        aria-label={`Delete ${category.name}`}
                        className="w-11 h-11 shrink-0 rounded-xl flex items-center justify-center text-danger border border-line bg-card active:bg-danger-soft"
                      >
                        <TrashIcon size={17} />
                      </button>
                    </div>
                  )}

                  {isConfirmingDelete && (
                    <div ref={confirmRef} className="mt-3 rounded-xl bg-danger-soft border border-danger/25 px-4 py-3">
                      <p className="text-sm font-medium text-ink">
                        Delete &ldquo;{category.name}&rdquo;?
                        {count > 0
                          ? ` Its ${count} ${count === 1 ? "item" : "items"} will become uncategorized.`
                          : ""}
                      </p>
                      <div className="mt-3 flex gap-2">
                        <Button
                          variant="outline"
                          onClick={() => setConfirmDeleteId(null)}
                          className="flex-1 whitespace-nowrap px-3"
                        >
                          Cancel
                        </Button>
                        <Button
                          variant="danger"
                          onClick={() => handleDelete(category.id)}
                          className="flex-1 whitespace-nowrap px-3"
                          disabled={busy}
                        >
                          Delete Category
                        </Button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}

        <p className="text-[length:calc(13px_*_var(--st-font-scale,1))] text-muted">
          Deleting a category does not delete its items. They stay under
          &ldquo;No category&rdquo;.
        </p>
      </div>
    </Sheet>
  );
}
