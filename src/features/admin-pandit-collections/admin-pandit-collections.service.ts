import PDFDocument from "pdfkit";
import { ApiError } from "../../lib/api-error.js";
import { BookingModel, type BookingDocument } from "../../models/booking.model.js";
import { PanditDepositModel } from "../../models/pandit-deposit.model.js";
import { PanditModel } from "../../models/pandit.model.js";
import { getPanditById } from "../admin-pandits/admin-pandits.service.js";
import { recordPanditSettlement } from "../../lib/pandit-settlements.js";
import type { HydratedDocument } from "mongoose";

type BookingDoc = HydratedDocument<BookingDocument>;
type CollectionView = "all" | "online" | "offline" | "settlements";
const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

type FinancialBooking = {
  id: string;
  bookingId: string;
  quantity: number;
  panditId: string;
  panditName: string;
  pujaName: string;
  customerName: string;
  bookingDate: string;
  completedAt: string;
  totalAmount: number;
  onlineAmount: number;
  platformOnlineAmount: number;
  panditOnlineReported: number;
  offlineAmount: number;
  reportedAmount: number;
  submittedToAdmin: number;
  settledAmount: number;
  commission: number;
  panditShare: number;
  pendingAmount: number;
  paymentType: "online" | "offline" | "mixed" | "unrecorded";
  paymentStatus: string;
  settlementStatus: "pending" | "partially_settled" | "settled";
};

type SettlementRow = {
  id: string;
  panditId: string;
  panditName: string;
  amount: number;
  method: string;
  transactionRef: string | null;
  remarks: string;
  source: string;
  recordedBy: string | null;
  paidAt: string;
  bookings: { id: string; bookingId: string; amount: number }[];
};

export type CollectionFilters = {
  panditId?: string;
  panditName?: string;
  pujaName?: string;
  bookingId?: string;
  from?: string;
  to?: string;
  paymentType?: string;
  status?: string;
  page?: number;
  limit?: number;
  view?: CollectionView;
};

function roundMoney(value: number) {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function splitMoney(total: number, weights: number[]) {
  const normalized = weights.map((weight) => Math.max(0, weight));
  const weightTotal = normalized.reduce((sum, weight) => sum + weight, 0);
  const effective = weightTotal > 0 ? normalized : normalized.map(() => 1);
  const denominator = effective.reduce((sum, weight) => sum + weight, 0);
  let remaining = roundMoney(total);
  return effective.map((weight, index) => {
    const value = index === effective.length - 1 ? remaining : roundMoney((total * weight) / denominator);
    remaining = roundMoney(remaining - value);
    return value;
  });
}

function stringField(value: unknown, key: string): string | undefined {
  if (!value || typeof value !== "object" || !(key in value)) return undefined;
  const field = (value as Record<string, unknown>)[key];
  return typeof field === "string" ? field : undefined;
}

function numberField(value: unknown, key: string): number | undefined {
  if (!value || typeof value !== "object" || !(key in value)) return undefined;
  const field = (value as Record<string, unknown>)[key];
  return typeof field === "number" ? field : undefined;
}

function objectField(value: unknown, key: string): Record<string, unknown> | undefined {
  if (!value || typeof value !== "object" || !(key in value)) return undefined;
  const field = (value as Record<string, unknown>)[key];
  return field && typeof field === "object" ? (field as Record<string, unknown>) : undefined;
}

function refId(value: unknown) {
  if (value && typeof value === "object" && "_id" in value) {
    return String((value as { _id: unknown })._id);
  }
  return value == null ? "" : String(value);
}

function isWithinRange(value: Date, from?: string, to?: string) {
  const day = new Date(value.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
  if (from && day < from) return false;
  if (to && day > to) return false;
  return true;
}

function isCompleted(booking: BookingDoc) {
  return Boolean(booking.panditExecution?.completedAt);
}

async function loadCompletedBookings(panditId?: string) {
  const filter: Record<string, unknown> = {
    "panditExecution.completedAt": { $ne: null },
    status: { $nin: ["cancelled", "refund_requested", "refunded"] },
  };
  if (panditId) filter.pandit = panditId;
  return BookingModel.find(filter)
    .populate("pandit", "fullName commissionPercent")
    .populate("customer", "name")
    .populate("pooja", "name")
    .populate("festival", "name")
    .sort({ "panditExecution.completedAt": -1, _id: -1 });
}

async function loadSettlements(panditId?: string) {
  const filter = panditId ? { pandit: panditId } : {};
  return PanditDepositModel.find(filter)
    .populate("pandit", "fullName")
    .populate("recordedBy", "name")
    .populate("bookings", "bookingId panditExecution.companyDueAmount panditExecution.depositId")
    .populate("allocations.booking", "bookingId")
    .sort({ paidAt: -1, _id: -1 });
}

function buildRows(bookings: BookingDoc[], settlements: Awaited<ReturnType<typeof loadSettlements>>): FinancialBooking[] {
  const bookingById = new Map(bookings.map((booking) => [booking._id.toString(), booking]));
  const allocatedSettlements = new Map<string, number>();
  const submittedSettlements = new Map<string, number>();

  for (const settlement of settlements) {
    const allocations = settlement.allocations ?? [];
    if (allocations.length) {
      for (const allocation of allocations) {
        const id = refId(allocation.booking);
        allocatedSettlements.set(id, (allocatedSettlements.get(id) ?? 0) + allocation.amount);
        if (settlement.source === "pandit_app") {
          submittedSettlements.set(id, (submittedSettlements.get(id) ?? 0) + allocation.amount);
        }
      }
      continue;
    }

    // Older deposits only stored booking IDs; the booking's depositId identifies
    // which legacy deposit settled its full company due.
    for (const id of settlement.bookings ?? []) {
      const key = refId(id);
      const booking = bookingById.get(key);
      if (!booking || booking.panditExecution?.depositId?.toString() !== settlement._id.toString()) continue;
      const due = booking.panditExecution.companyDueAmount ?? 0;
      allocatedSettlements.set(key, Math.max(allocatedSettlements.get(key) ?? 0, due));
      if (settlement.source === "pandit_app") submittedSettlements.set(key, Math.max(submittedSettlements.get(key) ?? 0, due));
    }
  }

  return bookings.filter(isCompleted).flatMap((booking) => {
    const execution = booking.panditExecution!;
    const id = booking._id.toString();
    const totalAmount = Math.max(0, booking.pricing?.finalAmount ?? booking.pricing?.packagePrice ?? 0);
    const gatewayAmount = roundMoney(
      (booking.payments ?? [])
        .filter((payment) => payment.status === "success")
        .reduce((sum, payment) => sum + payment.amount, 0),
    );
    const reportedAmount = Math.max(0, execution.collectedAmount ?? 0);
    const onlineAmount =
      execution.paymentMethod === "online"
        ? Math.min(totalAmount, Math.max(gatewayAmount, reportedAmount))
        : Math.min(totalAmount, gatewayAmount);
    const offlineAmount =
      execution.paymentMethod === "cash"
        ? Math.min(Math.max(0, totalAmount - onlineAmount), reportedAmount)
        : 0;
    const grossDue =
      execution.paymentMethod === "cash"
        ? Math.min(
            execution.companyDueAmount || totalAmount,
            Math.max(0, totalAmount - onlineAmount),
          )
        : 0;
    const settledCash = Math.min(grossDue, allocatedSettlements.get(id) ?? 0);
    const pendingAmount = Math.max(0, grossDue - settledCash);
    const commissionPercent = Math.min(100, Math.max(0, numberField(booking.pandit, "commissionPercent") ?? 0));
    const panditShare = roundMoney((totalAmount * commissionPercent) / 100);
    const commission = roundMoney(totalAmount - panditShare);
    const items = booking.pujaItems?.length
      ? booking.pujaItems.map((item) => ({ name: item.name, quantity: item.quantity, weight: item.subtotal }))
      : [{
          name: stringField(booking.pooja, "name") ?? stringField(booking.festival, "name") ?? "Puja",
          quantity: 1,
          weight: totalAmount,
        }];
    const weights = items.map((item) => item.weight);
    const lineTotals = splitMoney(totalAmount, weights);
    const lineOnline = splitMoney(onlineAmount, weights);
    const linePlatformOnline = splitMoney(Math.min(totalAmount, gatewayAmount), weights);
    const linePanditOnline = splitMoney(
      execution.paymentMethod === "online" ? Math.min(totalAmount, reportedAmount) : 0,
      weights,
    );
    const lineOffline = splitMoney(offlineAmount, weights);
    const lineReported = splitMoney(Math.min(totalAmount, reportedAmount), weights);
    const lineSubmitted = splitMoney(submittedSettlements.get(id) ?? 0, weights);
    const lineSettled = splitMoney(onlineAmount + settledCash, weights);
    const lineCommission = splitMoney(commission, weights);
    const linePanditShare = splitMoney(panditShare, weights);
    const linePending = splitMoney(pendingAmount, weights);

    return items.map((item, index) => {
      const lineHasSettlement = lineSettled[index] > lineOnline[index];
      const lineSettlementStatus =
        linePending[index] <= 0
          ? "settled"
          : lineHasSettlement
            ? "partially_settled"
            : "pending";
      const paymentType =
        lineOnline[index] > 0 && lineOffline[index] > 0
          ? "mixed"
          : lineOnline[index] > 0
            ? "online"
            : lineOffline[index] > 0
              ? "offline"
              : "unrecorded";
      return {
        id: `${id}:${index}`,
        bookingId: booking.bookingId,
        quantity: item.quantity,
        panditId: refId(booking.pandit),
        panditName: stringField(booking.pandit, "fullName") ?? "Pandit",
        pujaName: item.name,
        customerName: booking.customerSnapshot?.name ?? stringField(booking.customer, "name") ?? "Customer",
        bookingDate: booking.poojaDate.toISOString(),
        completedAt: execution.completedAt!.toISOString(),
        totalAmount: lineTotals[index],
        onlineAmount: lineOnline[index],
        platformOnlineAmount: linePlatformOnline[index],
        panditOnlineReported: linePanditOnline[index],
        offlineAmount: lineOffline[index],
        reportedAmount: lineReported[index],
        submittedToAdmin: lineSubmitted[index],
        settledAmount: lineSettled[index],
        commission: lineCommission[index],
        panditShare: linePanditShare[index],
        pendingAmount: linePending[index],
        paymentType,
        paymentStatus: execution.paymentStatus ?? "pending",
        settlementStatus: lineSettlementStatus,
      };
    });
  });
}

function buildSettlementRows(settlements: Awaited<ReturnType<typeof loadSettlements>>): SettlementRow[] {
  return settlements.map((settlement) => ({
    id: settlement._id.toString(),
    panditId: refId(settlement.pandit),
    panditName: stringField(settlement.pandit, "fullName") ?? "Pandit",
    amount: settlement.amount,
    method: settlement.method,
    transactionRef: settlement.gatewayRef ?? null,
    remarks: settlement.remarks ?? "",
    source: settlement.source ?? "pandit_app",
    recordedBy: stringField(settlement.recordedBy, "name") ?? null,
    paidAt: settlement.paidAt.toISOString(),
    bookings: settlement.allocations?.length
      ? settlement.allocations.map((allocation) => ({
          id: refId(allocation.booking),
          bookingId: stringField(allocation.booking, "bookingId") ?? refId(allocation.booking),
          amount: allocation.amount,
        }))
      : (settlement.bookings ?? []).map((booking) => ({
          id: refId(booking),
          bookingId: stringField(booking, "bookingId") ?? refId(booking),
          amount:
            refId(objectField(booking, "panditExecution")?.depositId) === settlement._id.toString()
              ? numberField(objectField(booking, "panditExecution"), "companyDueAmount") ?? 0
              : 0,
        })),
  }));
}

function filterSettlementRows(rows: SettlementRow[], filters: CollectionFilters) {
  const term = filters.panditName?.trim().toLowerCase();
  const bookingTerm = filters.bookingId?.trim().toLowerCase();
  return rows.filter((row) => {
    if (filters.panditId && row.panditId !== filters.panditId) return false;
    if (term && !row.panditName.toLowerCase().includes(term)) return false;
    if (!isWithinRange(new Date(row.paidAt), filters.from, filters.to)) return false;
    if (bookingTerm && !row.bookings.some((booking) => booking.bookingId.toLowerCase().includes(bookingTerm))) return false;
    if (filters.paymentType === "offline" && row.method !== "cash") return false;
    if (filters.paymentType === "online" && row.method === "cash") return false;
    return true;
  });
}

function filterRows(rows: FinancialBooking[], filters: CollectionFilters) {
  const panditTerm = filters.panditName?.trim().toLowerCase();
  const pujaTerm = filters.pujaName?.trim().toLowerCase();
  const bookingTerm = filters.bookingId?.trim().toLowerCase();
  return rows.filter((row) => {
    if (filters.panditId && row.panditId !== filters.panditId) return false;
    if (panditTerm && !row.panditName.toLowerCase().includes(panditTerm)) return false;
    if (pujaTerm && !row.pujaName.toLowerCase().includes(pujaTerm)) return false;
    if (bookingTerm && !row.bookingId.toLowerCase().includes(bookingTerm)) return false;
    if (!isWithinRange(new Date(row.completedAt), filters.from, filters.to)) return false;
    if (filters.paymentType === "online" && !["online", "mixed"].includes(row.paymentType)) return false;
    if (filters.paymentType === "offline" && !["offline", "mixed"].includes(row.paymentType)) return false;
    if (filters.status && filters.status !== "all" && row.settlementStatus !== filters.status) return false;
    if (filters.view === "online" && row.onlineAmount <= 0) return false;
    if (filters.view === "offline" && row.offlineAmount <= 0) return false;
    return true;
  });
}

function summarize(rows: FinancialBooking[]) {
  return rows.reduce(
    (summary, row) => {
      summary.totalPayable += row.totalAmount;
      summary.collectedByPandit += row.onlineAmount + row.offlineAmount;
      summary.reportedByPandit += row.reportedAmount;
      summary.settledWithAdmin += row.settledAmount;
      summary.onlineCollected += row.onlineAmount;
      summary.platformOnlineCollected += row.platformOnlineAmount;
      summary.offlineCollected += row.offlineAmount;
      summary.pendingToCollect += row.pendingAmount;
      summary.panditShare += row.panditShare;
      summary.adminCommission += row.commission;
      summary.remainingPending += row.pendingAmount;
      return summary;
    },
    {
      totalPayable: 0,
      collectedByPandit: 0,
      reportedByPandit: 0,
      settledWithAdmin: 0,
      onlineCollected: 0,
      platformOnlineCollected: 0,
      offlineCollected: 0,
      pendingToCollect: 0,
      panditShare: 0,
      adminCommission: 0,
      remainingPending: 0,
    },
  );
}

function paginate<T>(items: T[], page = 1, limit = 25) {
  const safePage = Math.max(1, page);
  const safeLimit = Math.min(100, Math.max(1, limit));
  const start = (safePage - 1) * safeLimit;
  return {
    items: items.slice(start, start + safeLimit),
    total: items.length,
    page: safePage,
    limit: safeLimit,
    totalPages: Math.max(1, Math.ceil(items.length / safeLimit)),
  };
}

async function allRows(filters: CollectionFilters = {}) {
  const [bookings, settlements] = await Promise.all([
    loadCompletedBookings(filters.panditId),
    loadSettlements(filters.panditId),
  ]);
  return { rows: buildRows(bookings, settlements), settlements: buildSettlementRows(settlements) };
}

export async function getCollectionOverview(filters: CollectionFilters = {}) {
  const { rows } = await allRows(filters);
  const filteredRows = filterRows(rows, filters);
  const [pandits] = await Promise.all([
    PanditModel.find({}).select("fullName mobile commissionPercent").sort({ fullName: 1 }).lean(),
  ]);
  const panditRows = pandits.filter((pandit) => !filters.panditId || String(pandit._id) === filters.panditId).map((pandit) => {
    const ownRows = filteredRows.filter((row) => row.panditId === String(pandit._id));
    if (filters.panditName && !pandit.fullName.toLowerCase().includes(filters.panditName.toLowerCase())) return null;
    if ((filters.status && filters.status !== "all") || filters.paymentType) {
      if (!ownRows.length) return null;
    }
    return {
      panditId: String(pandit._id),
      panditName: pandit.fullName,
      mobile: pandit.mobile,
      ...summarize(ownRows),
      bookingCount: new Set(ownRows.map((row) => row.bookingId)).size,
      pujaCount: ownRows.reduce((count, row) => count + row.quantity, 0),
    };
  }).filter((row): row is NonNullable<typeof row> => row !== null);
  return {
    summary: summarize(filteredRows),
    pandits: panditRows,
    bookingCount: new Set(filteredRows.map((row) => row.bookingId)).size,
  };
}

export async function getCollectionBookings(filters: CollectionFilters = {}) {
  const { rows } = await allRows(filters);
  const filtered = filterRows(rows, filters);
  return { ...paginate(filtered, filters.page, filters.limit), summary: summarize(filtered) };
}

export async function getPanditCollectionLedger(panditId: string, filters: CollectionFilters = {}) {
  await getPanditById(panditId);
  const { rows, settlements } = await allRows({ ...filters, panditId });
  const filtered = filterRows(rows, { ...filters, panditId });
  const ownSettlements = settlements.filter((settlement) => settlement.panditId === panditId);
  return {
    summary: summarize(filtered),
    bookings: paginate(filtered, filters.page, filters.limit),
    settlements: paginate(ownSettlements, 1, 50),
  };
}

export async function getCollectionSettlements(filters: CollectionFilters = {}) {
  const { settlements } = await allRows(filters);
  return paginate(filterSettlementRows(settlements, filters), filters.page, filters.limit);
}

export async function createCollectionSettlement(
  input: {
    panditId: string;
    amount: number;
    method: string;
    transactionRef?: string;
    remarks?: string;
    idempotencyKey: string;
    settlementDate?: string;
  },
  adminId: string,
) {
  await getPanditById(input.panditId);
  return recordPanditSettlement({
    ...input,
    source: "admin",
    recordedBy: adminId,
  });
}

const BOOKING_HEADERS: [keyof FinancialBooking, string][] = [
  ["panditName", "Pandit"],
  ["pujaName", "Puja / service"],
  ["quantity", "Quantity"],
  ["bookingId", "Booking ID"],
  ["customerName", "Customer"],
  ["bookingDate", "Booking date"],
  ["completedAt", "Completed at"],
  ["totalAmount", "Puja amount"],
  ["onlineAmount", "Online received"],
  ["platformOnlineAmount", "Platform online success"],
  ["panditOnlineReported", "Pandit-reported online"],
  ["offlineAmount", "Cash / offline received"],
  ["commission", "Admin commission"],
  ["panditShare", "Pandit share"],
  ["reportedAmount", "Reported by pandit"],
  ["submittedToAdmin", "Submitted to admin"],
  ["settledAmount", "Settled with admin"],
  ["pendingAmount", "Pending settlement"],
  ["paymentStatus", "Payment status"],
  ["settlementStatus", "Status"],
];

function escapeXml(value: unknown) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function xlsWorkbook(headers: string[], rows: unknown[][], worksheetName: string) {
  const cells = (values: unknown[]) =>
    `<Row>${values
      .map((value) => {
        const type = typeof value === "number" ? "Number" : "String";
        return `<Cell><Data ss:Type="${type}">${escapeXml(value)}</Data></Cell>`;
      })
      .join("")}</Row>`;
  const header = cells(headers);
  const body = rows.map((row) => cells(row)).join("");
  return `<?xml version="1.0"?><?mso-application progid="Excel.Sheet"?><Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet"><Worksheet ss:Name="${escapeXml(worksheetName)}"><Table>${header}${body}</Table></Worksheet></Workbook>`;
}

async function createPdf(rows: FinancialBooking[], title: string) {
  const document = new PDFDocument({ size: "A4", layout: "landscape", margin: 28, bufferPages: true });
  const chunks: Buffer[] = [];
  const finished = new Promise<Buffer>((resolve, reject) => {
    document.on("data", (chunk: Buffer) => chunks.push(chunk));
    document.on("end", () => resolve(Buffer.concat(chunks)));
    document.on("error", reject);
  });
  document.fontSize(16).text(title, { align: "left" });
  document.moveDown(0.5).fontSize(8).text(`Generated ${new Date().toLocaleString("en-IN")}`);
  document.moveDown();

  const columns: [keyof FinancialBooking, string, number][] = [
    ["panditName", "Pandit", 48],
    ["pujaName", "Puja / service", 60],
    ["quantity", "Qty", 25],
    ["bookingId", "Booking", 40],
    ["customerName", "Customer", 50],
    ["completedAt", "Completed", 40],
    ["totalAmount", "Total", 40],
    ["onlineAmount", "Online", 40],
    ["platformOnlineAmount", "Platform", 40],
    ["panditOnlineReported", "Reported online", 40],
    ["offlineAmount", "Cash", 40],
    ["commission", "Admin", 40],
    ["panditShare", "Pandit", 40],
    ["reportedAmount", "Reported", 40],
    ["submittedToAdmin", "Submitted", 40],
    ["settledAmount", "Settled", 40],
    ["pendingAmount", "Pending", 40],
    ["settlementStatus", "Settlement", 50],
    ["paymentStatus", "Payment", 45],
  ];
  const rowHeight = 24;
  const drawHeader = () => {
    const y = document.y;
    let x = document.page.margins.left;
    document.font("Helvetica-Bold").fontSize(7);
    for (const [, label, width] of columns) {
      document.text(label, x, y, { width, height: rowHeight, ellipsis: true });
      x += width;
    }
    document.moveDown(1.2);
    document.font("Helvetica").fontSize(7);
  };
  drawHeader();
  for (const row of rows) {
    if (document.y > document.page.height - document.page.margins.bottom - rowHeight) {
      document.addPage();
      drawHeader();
    }
    const y = document.y;
    let x = document.page.margins.left;
    for (const [key, , width] of columns) {
      const value = typeof row[key] === "number" ? Number(row[key]).toFixed(2) : String(row[key] ?? "");
      document.text(value, x, y, { width, height: rowHeight, ellipsis: true });
      x += width;
    }
    document.moveDown(1.2);
  }
  document.end();
  return finished;
}

async function createSettlementPdf(rows: SettlementRow[]) {
  const columns: { label: string; width: number; value: (row: SettlementRow) => string }[] = [
    { label: "Date", width: 80, value: (row) => new Date(row.paidAt).toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata" }) },
    { label: "Pandit", width: 90, value: (row) => row.panditName },
    { label: "Amount", width: 55, value: (row) => row.amount.toFixed(2) },
    { label: "Mode", width: 55, value: (row) => row.method },
    { label: "Reference", width: 75, value: (row) => row.transactionRef ?? "—" },
    { label: "Booking allocations", width: 120, value: (row) => row.bookings.map((item) => `${item.bookingId} ₹${item.amount.toFixed(2)}`).join(", ") },
    { label: "Source", width: 60, value: (row) => row.source },
    { label: "Recorded by", width: 70, value: (row) => row.recordedBy ?? "Pandit app" },
    { label: "Remarks", width: 150, value: (row) => row.remarks },
  ];
  const document = new PDFDocument({ size: "A4", layout: "landscape", margin: 28 });
  const chunks: Buffer[] = [];
  const finished = new Promise<Buffer>((resolve, reject) => {
    document.on("data", (chunk: Buffer) => chunks.push(chunk));
    document.on("end", () => resolve(Buffer.concat(chunks)));
    document.on("error", reject);
  });
  document.fontSize(16).text("Pandit Settlement History");
  document.moveDown(0.5).fontSize(8).text(`Generated ${new Date().toLocaleString("en-IN")}`);
  document.moveDown();
  const drawHeader = () => {
    const y = document.y;
    let x = document.page.margins.left;
    document.font("Helvetica-Bold").fontSize(7);
    for (const column of columns) {
      document.text(column.label, x, y, { width: column.width, height: 24, ellipsis: true });
      x += column.width;
    }
    document.moveDown(1.2).font("Helvetica").fontSize(7);
  };
  drawHeader();
  for (const row of rows) {
    if (document.y > document.page.height - document.page.margins.bottom - 24) {
      document.addPage();
      drawHeader();
    }
    const y = document.y;
    let x = document.page.margins.left;
    for (const column of columns) {
      document.text(column.value(row), x, y, { width: column.width, height: 24, ellipsis: true });
      x += column.width;
    }
    document.moveDown(1.2);
  }
  document.end();
  return finished;
}

export async function exportCollectionReport(
  filters: CollectionFilters & { format: "xls" | "pdf"; view?: CollectionView },
) {
  if (filters.view === "settlements") {
    const { settlements } = await allRows(filters);
    const rows = filterSettlementRows(settlements, filters);
    const headers = ["Pandit", "Date", "Amount", "Mode", "Reference", "Booking allocations", "Recorded via", "Recorded by", "Remarks"];
    const records = rows.map((row) => [
      row.panditName,
      row.paidAt,
      row.amount,
      row.method,
      row.transactionRef ?? "",
      row.bookings.map((booking) => `${booking.bookingId}: ${booking.amount.toFixed(2)}`).join("; "),
      row.source,
      row.recordedBy ?? "Pandit app",
      row.remarks,
    ]);
    return filters.format === "xls"
      ? {
          contentType: "application/vnd.ms-excel; charset=utf-8",
          filename: "pandit-settlements.xls",
          body: Buffer.from(xlsWorkbook(headers, records, "Settlements"), "utf8"),
        }
      : {
          contentType: "application/pdf",
          filename: "pandit-settlements.pdf",
          body: await createSettlementPdf(rows),
        };
  }
  const { rows } = await allRows(filters);
  const filtered = filterRows(rows, filters);
  if (filters.format === "xls") {
    return {
      contentType: "application/vnd.ms-excel; charset=utf-8",
      filename: "pandit-collections.xls",
      body: Buffer.from(
        xlsWorkbook(
          BOOKING_HEADERS.map(([, label]) => label),
          filtered.map((row) => BOOKING_HEADERS.map(([key]) => row[key])),
          "Collection",
        ),
        "utf8",
      ),
    };
  }
  return {
    contentType: "application/pdf",
    filename: "pandit-collections.pdf",
    body: await createPdf(filtered, "Pandit Collection & Settlement Report"),
  };
}

export function asCollectionView(value?: string): CollectionView {
  if (value === "online" || value === "offline" || value === "settlements") return value;
  return "all";
}

export function ensurePanditId(id: string) {
  if (!/^[a-f\d]{24}$/i.test(id)) throw ApiError.notFound("Pandit not found.");
  return id;
}
