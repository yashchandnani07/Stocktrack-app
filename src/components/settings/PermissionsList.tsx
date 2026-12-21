"use client";

function CheckIcon() {
  return (
    <svg
      className="mt-0.5 shrink-0 text-accent"
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M4 12.5l5 5L20 6.5" />
    </svg>
  );
}

function CrossIcon() {
  return (
    <svg
      className="mt-0.5 shrink-0 text-danger"
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.4"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <path d="M6 6l12 12M18 6L6 18" />
    </svg>
  );
}

function List({
  title,
  items,
  icon,
}: {
  title: string;
  items: string[];
  icon: "check" | "cross";
}) {
  return (
    <div>
      <h3 className="text-sm font-bold text-ink">{title}</h3>
      <ul className="mt-2 space-y-2">
        {items.map((item) => (
          <li key={item} className="flex items-start gap-2.5 text-sm text-ink">
            {icon === "check" ? <CheckIcon /> : <CrossIcon />}
            <span>{item}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * Plain-language staff permissions.
 * variant "owner": explains the rules to the owner.
 * variant "staff": the same rules, addressed to the staff member.
 */
export default function PermissionsList({
  variant,
  warehouseName,
}: {
  variant: "owner" | "staff";
  warehouseName?: string | null;
}) {
  const warehouse = warehouseName ? `the ${warehouseName} warehouse` : "their assigned warehouse";
  const yourWarehouse = warehouseName
    ? `the ${warehouseName} warehouse`
    : "your assigned warehouse";

  if (variant === "staff") {
    return (
      <div className="space-y-4">
        <List
          title="You can"
          icon="check"
          items={[
            `Do Stock In and Stock Out in ${yourWarehouse} only`,
            "See the entries you added",
          ]}
        />
        <List
          title="You cannot"
          icon="cross"
          items={[
            "View inventory, stock quantities or reports",
            "Delete items",
            "Edit or delete previous entries",
            "Change items, categories or parties",
          ]}
        />
        <p className="border-t border-line pt-3 text-sm text-muted">
          Need a correction in an old entry? Ask the owner — only the owner can
          edit previous entries.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <List
        title="Staff can"
        icon="check"
        items={[
          `Do Stock In and Stock Out in ${warehouse} only`,
          "See the entries they added",
        ]}
      />
      <List
        title="Staff cannot"
        icon="cross"
        items={[
          "View inventory, stock quantities or reports",
          "Delete items",
          "Edit or delete previous entries",
          "Change items, categories or parties",
        ]}
      />
      <p className="border-t border-line pt-3 text-sm text-muted">
        The owner has full access: edit previous entries, manage staff and
        assign each staff member to a warehouse.
      </p>
    </div>
  );
}
