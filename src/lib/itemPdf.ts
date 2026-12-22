import { formatDateTime, formatQty } from "./format";
import type { ItemDetailData } from "./itemDetail";

/**
 * Minimal client-side PDF report for one item — no dependency, no
 * print window. Builds a plain uncompressed PDF (Helvetica, A4) with
 * the stock summary and the entries table, then downloads it.
 * Quantities only: there are no money columns anywhere in StockTrack.
 */

export interface PdfReportMeta {
  /** e.g. "All time" / "Today" / "This week" / "This month" */
  periodLabel: string;
  /** e.g. "All warehouses" / "GD" / "Glow" */
  warehouseLabel: string;
}

const PAGE_W = 595; // A4 pt
const PAGE_H = 842;
const MARGIN = 42;
const ROW_H = 17;

/** PDF text must be single-byte: fold common punctuation to ASCII. */
function ascii(s: string): string {
  return s
    .replace(/[·•]/g, "-")
    .replace(/[–—]/g, "-")
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[^\x20-\x7E]/g, "");
}

function clip(s: string, max: number): string {
  return s.length > max ? s.slice(0, max - 1) + "..." : s;
}

function esc(s: string): string {
  return ascii(s).replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
}

interface TextOp {
  x: number;
  y: number; // from top
  size: number;
  bold?: boolean;
  text: string;
  right?: boolean; // x is the right edge
}

function pageStream(ops: TextOp[], lines: { y: number }[]): string {
  const parts: string[] = [];
  for (const l of lines) {
    parts.push(
      `0.85 g 0.6 w ${MARGIN} ${PAGE_H - l.y} m ${PAGE_W - MARGIN} ${PAGE_H - l.y} l S`
    );
  }
  for (const op of ops) {
    const font = op.bold ? "F2" : "F1";
    // Rough Helvetica width estimate for right alignment.
    const w = op.text.length * op.size * 0.52;
    const x = op.right ? op.x - w : op.x;
    parts.push(
      `BT /${font} ${op.size} Tf 0 g ${x.toFixed(1)} ${(PAGE_H - op.y).toFixed(1)} Td (${esc(op.text)}) Tj ET`
    );
  }
  return parts.join("\n");
}

export function buildItemPdf(
  data: ItemDetailData,
  meta: PdfReportMeta
): Blob {
  const unit = data.unit;
  const qty = (n: number) => `${formatQty(n)} ${unit}`;
  const pages: { ops: TextOp[]; lines: { y: number }[] }[] = [];

  // Columns: Date | Warehouse | Entry | Added by | In | Out | Available
  const col = {
    date: MARGIN,
    warehouse: MARGIN + 118,
    entry: MARGIN + 178,
    addedBy: MARGIN + 262,
    inQty: PAGE_W - MARGIN - 150,
    outQty: PAGE_W - MARGIN - 78,
    available: PAGE_W - MARGIN,
  };

  let ops: TextOp[] = [];
  let lines: { y: number }[] = [];
  let y = MARGIN + 6;

  const newPage = (continued: boolean) => {
    ops = [];
    lines = [];
    y = MARGIN + 6;
    ops.push({ x: MARGIN, y, size: 17, bold: true, text: `${clip(data.name, 42)} stock` });
    y += 20;
    ops.push({
      x: MARGIN,
      y,
      size: 10,
      text: `${meta.periodLabel} - ${meta.warehouseLabel}${continued ? " (continued)" : ""}`,
    });
    y += 14;
    ops.push({
      x: MARGIN,
      y,
      size: 9,
      text: `Generated ${formatDateTime(new Date().toISOString())}`,
    });
    y += 10;
    lines.push({ y });
    y += 22;
  };

  const tableHeader = () => {
    const head: [number, string, boolean][] = [
      [col.date, "Date", false],
      [col.warehouse, "Warehouse", false],
      [col.entry, "Entry", false],
      [col.addedBy, "Added by", false],
      [col.inQty, "Stock In", true],
      [col.outQty, "Stock Out", true],
      [col.available, "Available", true],
    ];
    for (const [x, text, right] of head)
      ops.push({ x, y, size: 9, bold: true, text, right });
    y += 7;
    lines.push({ y });
    y += ROW_H;
  };

  newPage(false);

  // Summary block (first page only).
  ops.push({ x: MARGIN, y, size: 12, bold: true, text: "Stock Summary" });
  y += 20;
  const summary: [string, string][] = [
    ["Opening Stock", qty(data.opening)],
    ["Total Stock In", qty(data.totalIn)],
    ["Total Stock Out", qty(data.totalOut)],
    ["Remaining Stock", qty(data.remaining)],
  ];
  for (const [label, value] of summary) {
    ops.push({ x: MARGIN, y, size: 11, text: label });
    ops.push({ x: MARGIN + 230, y, size: 11, bold: true, text: value, right: true });
    y += ROW_H;
  }
  y += 12;
  ops.push({
    x: MARGIN,
    y,
    size: 12,
    bold: true,
    text: `All Entries (${data.entries.length})`,
  });
  y += 20;
  tableHeader();

  if (data.entries.length === 0) {
    ops.push({ x: MARGIN, y, size: 11, text: "No entries in this period." });
    y += ROW_H;
  }
  for (const e of data.entries) {
    if (y > PAGE_H - MARGIN - ROW_H) {
      pages.push({ ops, lines });
      newPage(true);
      tableHeader();
    }
    const isIn = e.type === "store_in";
    ops.push({ x: col.date, y, size: 9.5, text: formatDateTime(e.date) });
    ops.push({ x: col.warehouse, y, size: 9.5, text: clip(e.businessName, 11) });
    ops.push({
      x: col.entry,
      y,
      size: 9.5,
      text: clip(`${isIn ? "Store In" : "Store Out"} ${e.number}`, 17),
    });
    ops.push({ x: col.addedBy, y, size: 9.5, text: clip(e.addedBy, 16) });
    ops.push({
      x: col.inQty,
      y,
      size: 9.5,
      text: isIn ? formatQty(e.qty) : "-",
      right: true,
    });
    ops.push({
      x: col.outQty,
      y,
      size: 9.5,
      text: isIn ? "-" : formatQty(e.qty),
      right: true,
    });
    ops.push({
      x: col.available,
      y,
      size: 9.5,
      bold: true,
      text: formatQty(e.availableAfter),
      right: true,
    });
    y += ROW_H;
  }
  pages.push({ ops, lines });

  // Assemble the PDF with a correct xref table.
  const objects: string[] = [];
  const add = (body: string) => {
    objects.push(body);
    return objects.length; // 1-based object number
  };
  const fontRegular = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  const fontBold = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>");
  const pageIds: number[] = [];
  const contentIds: number[] = [];
  for (const p of pages) {
    const stream = pageStream(p.ops, p.lines);
    contentIds.push(
      add(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`)
    );
    pageIds.push(0); // filled after Pages object number is known
  }
  const pagesId = objects.length + pages.length + 1;
  pages.forEach((_, i) => {
    pageIds[i] = add(
      `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] ` +
        `/Resources << /Font << /F1 ${fontRegular} 0 R /F2 ${fontBold} 0 R >> >> ` +
        `/Contents ${contentIds[i]} 0 R >>`
    );
  });
  add(
    `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pages.length} >>`
  );
  const catalogId = add(`<< /Type /Catalog /Pages ${pagesId} 0 R >>`);

  let pdf = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((body, i) => {
    offsets.push(pdf.length);
    pdf += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xrefAt = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets)
    pdf += `${String(off).padStart(10, "0")} 00000 n \n`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R >>\nstartxref\n${xrefAt}\n%%EOF`;

  return new Blob([pdf], { type: "application/pdf" });
}

/** Build + download `<item>-stock-report.pdf`. */
export function downloadItemPdf(
  data: ItemDetailData,
  meta: PdfReportMeta
): void {
  const blob = buildItemPdf(data, meta);
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${data.name.trim().toLowerCase().replace(/[^\w]+/g, "-")}-stock-report.pdf`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}
