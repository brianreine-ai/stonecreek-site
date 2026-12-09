// Builds the SAMPLE / TEST lease PDF for SignWell. This is placeholder text only, NOT a legal lease.
// Real lease wording (Louisiana) must be supplied and approved by Brian / counsel before any live use.
// No SSN, date of birth, ID or bank numbers appear here and none are collected.
import { PDFDocument, StandardFonts, rgb } from "npm:pdf-lib@1.17.1";

export interface LeaseTerms {
  signer_name: string;
  unit_label: string;       // e.g. "404 Joseph Street, Unit 05"
  monthly_rent: number;
  security_deposit: number;
  start_date: string;       // YYYY-MM-DD
  end_date: string;
  property_line: string;    // "Stone Creek Apartments, 400 Joseph St, Slidell, LA 70458"
  office_phone: string;
}

const money = (n: number) => "$" + n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const longDate = (d: string) => {
  const [y, m, dd] = d.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, dd)).toLocaleDateString("en-US", { timeZone: "UTC", month: "long", day: "numeric", year: "numeric" });
};
// pdf-lib's standard fonts only do Latin-1; drop anything else so a stray character cannot break the build.
const clean = (s: string) => s.replace(/[^\x20-\x7E\u00A0-\u00FF]/g, "");

// SignWell wants pixels at 96/inch from the TOP-left. PDF points are 72/inch.
const px = (pt: number) => Math.round(pt * (4 / 3) * 100) / 100;

export interface FieldBox { type: "signature" | "autofill_date_signed"; page: number; x: number; y: number; width: number; height: number; api_id: string; label?: string; value?: string }

export async function buildSampleLease(t: LeaseTerms): Promise<{ bytes: Uint8Array; fields: FieldBox[] }> {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const W = 612, H = 792, M = 64;
  const red = rgb(0.72, 0.1, 0.1), ink = rgb(0.1, 0.1, 0.12), grey = rgb(0.4, 0.4, 0.4);

  const banner = (page: ReturnType<typeof pdf.addPage>) => {
    page.drawRectangle({ x: 0, y: H - 34, width: W, height: 34, color: rgb(1, 0.93, 0.93) });
    page.drawText("SAMPLE / TEST LEASE - NOT A LEGAL DOCUMENT - FOR SOFTWARE TESTING ONLY", { x: M, y: H - 22, size: 9.5, font: bold, color: red });
    page.drawText(clean(t.property_line), { x: M, y: 28, size: 8, font, color: grey });
    page.drawText("Sample text. Real lease wording will replace this before any live use.", { x: W - M - 250, y: 28, size: 8, font, color: grey });
  };
  const wrap = (text: string, size: number, maxW: number, f = font) => {
    const words = clean(text).split(/\s+/); const lines: string[] = []; let cur = "";
    for (const w of words) { const tryL = cur ? cur + " " + w : w; if (f.widthOfTextAtSize(tryL, size) > maxW && cur) { lines.push(cur); cur = w; } else cur = tryL; }
    if (cur) lines.push(cur); return lines;
  };

  // ---------- page 1: terms ----------
  const p1 = pdf.addPage([W, H]); banner(p1);
  let y = H - 78;
  p1.drawText("SAMPLE RESIDENTIAL LEASE", { x: M, y, size: 20, font: bold, color: ink }); y -= 20;
  p1.drawText("Stone Creek Apartments", { x: M, y, size: 12, font, color: grey }); y -= 30;
  const rows: [string, string][] = [
    ["Property", t.property_line],
    ["Apartment", t.unit_label],
    ["Resident", t.signer_name],
    ["Lease start", longDate(t.start_date)],
    ["Lease end", longDate(t.end_date)],
    ["Monthly rent", money(t.monthly_rent)],
    ["Security deposit", money(t.security_deposit)],
    ["Office", t.office_phone],
  ];
  for (const [k, v] of rows) {
    p1.drawText(k, { x: M, y, size: 10.5, font: bold, color: ink });
    const lines = wrap(v, 11, W - M * 2 - 130);
    lines.forEach((ln, i) => p1.drawText(ln, { x: M + 130, y: y - i * 14, size: 11, font, color: ink }));
    y -= Math.max(1, lines.length) * 14 + 8;
  }
  y -= 8;
  p1.drawLine({ start: { x: M, y }, end: { x: W - M, y }, thickness: 0.7, color: rgb(0.75, 0.75, 0.75) }); y -= 22;
  const clauses = [
    "1. Placeholder - Term. This sample shows the lease start and end dates above. Real term, renewal and notice wording goes here.",
    "2. Placeholder - Rent. This sample shows the monthly rent above. Real due date, late fee, and payment wording goes here.",
    "3. Placeholder - Security deposit. This sample shows the deposit amount above. Real deposit and refund wording goes here.",
    "4. Placeholder - Use, pets, utilities and repairs. Real wording goes here.",
    "5. Placeholder - Rules and notices. Real wording goes here.",
    "This page is a software test. Signing it creates no lease, no obligation and no rights for anyone.",
  ];
  for (const c of clauses) {
    const lines = wrap(c, 10.5, W - M * 2);
    for (const ln of lines) { p1.drawText(ln, { x: M, y, size: 10.5, font, color: ink }); y -= 14; }
    y -= 8;
  }

  // ---------- page 2: signature ----------
  const p2 = pdf.addPage([W, H]); banner(p2);
  let y2 = H - 78;
  p2.drawText("Signature (sample)", { x: M, y: y2, size: 16, font: bold, color: ink }); y2 -= 24;
  for (const ln of wrap("By signing, the resident confirms only that this is a test of the online signing process. This sample is not a lease.", 10.5, W - M * 2)) {
    p2.drawText(ln, { x: M, y: y2, size: 10.5, font, color: ink }); y2 -= 14;
  }
  // signature box: top at 200pt from the top of the page
  const sigTopPt = 210, sigH = 40, sigW = 260, sigX = M;
  p2.drawText("Resident signature", { x: sigX, y: H - sigTopPt + sigH + 8, size: 9.5, font: bold, color: ink });
  p2.drawLine({ start: { x: sigX, y: H - sigTopPt - 2 }, end: { x: sigX + sigW, y: H - sigTopPt - 2 }, thickness: 0.8, color: ink });
  p2.drawText(clean(t.signer_name), { x: sigX, y: H - sigTopPt - 16, size: 10, font, color: grey });
  const dX = sigX + sigW + 36, dW = 140;
  p2.drawText("Date signed", { x: dX, y: H - sigTopPt + sigH + 8, size: 9.5, font: bold, color: ink });
  p2.drawLine({ start: { x: dX, y: H - sigTopPt - 2 }, end: { x: dX + dW, y: H - sigTopPt - 2 }, thickness: 0.8, color: ink });
  p2.drawText("Landlord countersignature: not part of this sample.", { x: M, y: H - 330, size: 9.5, font, color: grey });

  const fields: FieldBox[] = [
    { type: "signature", page: 2, x: px(sigX), y: px(sigTopPt - sigH), width: px(sigW), height: px(sigH), api_id: "resident_signature" },
    { type: "autofill_date_signed", page: 2, x: px(dX), y: px(sigTopPt - 26), width: px(dW), height: px(24), api_id: "date_signed" },
  ];
  return { bytes: await pdf.save(), fields };
}
