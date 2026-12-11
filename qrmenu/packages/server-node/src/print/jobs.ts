/** Builds and queues the slips: KOT routing by category printer, bills, test print, day report, drawer. */
import {
  buildBillSlip,
  buildDayReportSlip,
  buildDrawerSlip,
  buildKotSlip,
  buildTestSlip,
  type Bill,
  type BusinessDay,
  type Order,
  type OrderItem,
  type SlipLang,
} from '@qrmenu/shared';
import type { Ctx } from '../context.js';
import { getOrder } from '../repo/orders.js';
import { billPrinter, defaultKitchenPrinter, insertJob, listPrinterRows, utcOffsetMinutes, type PrintJobRow, type PrinterRow } from '../repo/printers.js';
import { getSettingsRow } from '../repo/settings.js';

function slipLang(ctx: Ctx): SlipLang {
  return getSettingsRow(ctx.db).slip_lang as SlipLang;
}

/**
 * Queue the KOTs of an order that just became "new" (spec Section 5): every printer gets only
 * the items of its categories; categories without a printer go to the kitchen printer.
 * Must be called inside the order's transaction so an order is never saved without its KOTs.
 */
export function queueKots(ctx: Ctx, orderId: string, opts: { heading?: 'CANCEL'; items?: OrderItem[] } = {}): PrintJobRow[] {
  const order = getOrder(ctx.db, orderId);
  if (!order) return [];
  const printers = new Map(listPrinterRows(ctx.db).filter((p) => p.active).map((p) => [p.id, p]));
  if (printers.size === 0) return [];
  const fallback = defaultKitchenPrinter(ctx.db);
  const catOf = ctx.db.prepare('SELECT c.printer_id FROM items i JOIN categories c ON c.id = i.category_id WHERE i.id = ?');
  const groups = new Map<string, { printer: PrinterRow; items: OrderItem[] }>();
  for (const it of opts.items ?? order.items) {
    if (it.cancelled && opts.heading !== 'CANCEL') continue;
    const catPrinterId = (catOf.get(it.item_id) as { printer_id: string | null } | undefined)?.printer_id ?? null;
    const target = (catPrinterId ? printers.get(catPrinterId) : undefined) ?? fallback;
    if (!target) continue;
    const g = groups.get(target.id) ?? { printer: target, items: [] };
    g.items.push(it);
    groups.set(target.id, g);
  }
  const lang = slipLang(ctx);
  const jobs: PrintJobRow[] = [];
  for (const { printer, items } of groups.values()) {
    const slip = buildKotSlip({
      paper: printer.paper_width,
      lang,
      order,
      items,
      printer_name: printer.name,
      heading: opts.heading ?? (order.is_addon ? 'ADD-ON' : null),
      utc_offset_minutes: utcOffsetMinutes(order.created_at),
    });
    jobs.push(insertJob(ctx, { printer, slip, refType: 'order', refId: order.id, createdBy: order.created_by }));
  }
  return jobs;
}

export function queueBill(ctx: Ctx, bill: Bill, opts: { copy: boolean; userId: string | null }): PrintJobRow | null {
  const printer = billPrinter(ctx.db);
  if (!printer) return null;
  const s = getSettingsRow(ctx.db);
  const now = ctx.clock.now();
  const slip = buildBillSlip({
    paper: printer.paper_width,
    lang: s.slip_lang as SlipLang,
    restaurant: { name: s.restaurant_name, name_ur: s.restaurant_name_ur, address: s.address, phone: s.phone, ntn: s.ntn, footer: s.bill_footer, has_logo: !!s.logo_path },
    bill,
    utc_offset_minutes: utcOffsetMinutes(now),
    copy: opts.copy,
    printed_at: now,
  });
  return insertJob(ctx, { printer, slip, refType: 'bill', refId: bill.id, createdBy: opts.userId });
}

/** Cash drawer on the bill printer (only if the printer has "open drawer" on). */
export function queueDrawer(ctx: Ctx, billId: string, userId: string | null): PrintJobRow | null {
  const printer = billPrinter(ctx.db);
  if (!printer || !printer.open_drawer) return null;
  return insertJob(ctx, { printer, slip: buildDrawerSlip(printer.paper_width), refType: 'bill', refId: billId, createdBy: userId });
}

export function queueTest(ctx: Ctx, printer: PrinterRow, userId: string | null): PrintJobRow {
  const now = ctx.clock.now();
  const slip = buildTestSlip({
    paper: printer.paper_width,
    printer_name: printer.name,
    connection: printer.connection.toUpperCase(),
    address: printer.address,
    restaurant_name: getSettingsRow(ctx.db).restaurant_name,
    at: now,
    utc_offset_minutes: utcOffsetMinutes(now),
  });
  return insertJob(ctx, { printer, slip, refType: 'printer', refId: printer.id, createdBy: userId });
}

export function queueDayReport(ctx: Ctx, day: BusinessDay, userId: string | null): PrintJobRow | null {
  const printer = billPrinter(ctx.db);
  if (!printer) return null;
  const slip = buildDayReportSlip({
    paper: printer.paper_width,
    restaurant_name: getSettingsRow(ctx.db).restaurant_name,
    day,
    utc_offset_minutes: utcOffsetMinutes(day.closed_at ?? ctx.clock.now()),
  });
  return insertJob(ctx, { printer, slip, refType: 'day', refId: day.id, createdBy: userId });
}

export type { Order };
