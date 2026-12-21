"use client";

import { formatDateTime, formatINR, formatQty } from "@/lib/format";
import { entryTotal } from "@/lib/store";
import type { Entry } from "@/lib/types";
import { PARTY_LABEL, VOUCHER_TITLE, type ResolvedLine } from "./shared";

/**
 * Clean printable voucher. Staff see quantities only — no rates or totals.
 */
export default function Voucher({
  entry,
  businessName,
  partyName,
  lines,
  showMoney,
}: {
  entry: Entry;
  businessName: string;
  partyName: string | null;
  lines: ResolvedLine[];
  showMoney: boolean;
}) {
  const totalQty = lines.reduce((sum, l) => sum + l.qty, 0);

  return (
    <div className="bg-card border border-line rounded-card shadow-card p-5 print:border-0 print:shadow-none print:rounded-none print:p-0">
      <div className="text-center pb-4 border-b border-line">
        <p className="text-xl font-bold text-ink">{businessName}</p>
        <p className="text-[15px] font-semibold text-muted mt-1">
          {VOUCHER_TITLE[entry.type]}
        </p>
      </div>

      <dl className="py-4 space-y-1.5 text-sm border-b border-line">
        <div className="flex justify-between gap-3">
          <dt className="text-muted">Number</dt>
          <dd className="font-bold text-ink">{entry.number}</dd>
        </div>
        <div className="flex justify-between gap-3">
          <dt className="text-muted">Date</dt>
          <dd className="font-medium text-ink">{formatDateTime(entry.date)}</dd>
        </div>
        {partyName && (
          <div className="flex justify-between gap-3">
            <dt className="text-muted">{PARTY_LABEL[entry.type]}</dt>
            <dd className="font-medium text-ink">{partyName}</dd>
          </div>
        )}
      </dl>

      <table className="w-full text-sm mt-2">
        <thead>
          <tr className="text-left text-muted border-b border-line">
            <th className="py-2 pr-2 font-semibold">Item</th>
            <th className="py-2 px-2 font-semibold text-right">Qty</th>
            {showMoney && (
              <>
                <th className="py-2 px-2 font-semibold text-right">Rate</th>
                <th className="py-2 pl-2 font-semibold text-right">Amount</th>
              </>
            )}
          </tr>
        </thead>
        <tbody>
          {lines.map((line, i) => (
            <tr key={`${line.itemId}-${i}`} className="border-b border-line/60">
              <td className="py-2.5 pr-2 text-ink">{line.name}</td>
              <td className="py-2.5 px-2 text-right text-ink tabular-nums whitespace-nowrap">
                {formatQty(line.qty)} {line.unit}
              </td>
              {showMoney && (
                <>
                  <td className="py-2.5 px-2 text-right text-muted tabular-nums whitespace-nowrap">
                    {formatINR(line.rate)}
                  </td>
                  <td className="py-2.5 pl-2 text-right font-medium text-ink tabular-nums whitespace-nowrap">
                    {formatINR(line.qty * line.rate)}
                  </td>
                </>
              )}
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr className="font-bold text-ink">
            <td className="pt-3 pr-2">Total</td>
            <td className="pt-3 px-2 text-right tabular-nums">
              {formatQty(totalQty)}
            </td>
            {showMoney && (
              <>
                <td className="pt-3 px-2" />
                <td className="pt-3 pl-2 text-right tabular-nums whitespace-nowrap">
                  {formatINR(entryTotal(entry))}
                </td>
              </>
            )}
          </tr>
        </tfoot>
      </table>

      {entry.note && (
        <p className="text-sm text-muted mt-4">
          <span className="font-semibold text-ink">Note: </span>
          {entry.note}
        </p>
      )}

      <div className="flex items-end justify-between gap-6 mt-10 text-sm">
        <p className="text-muted">
          Added by <span className="font-semibold text-ink">{entry.addedBy}</span>
        </p>
        <div className="text-center">
          <div className="w-32 border-b border-line mb-1.5" />
          <p className="text-xs text-muted">Signature</p>
        </div>
      </div>
    </div>
  );
}
