import Papa from "papaparse";
import { GuestContact, cleanPhoneDigits } from "../contacts-store";

function parseDateFlexible(str: any): string | null {
  if (!str) return null;
  if (str instanceof Date && !isNaN(str.getTime())) {
    return `${str.getFullYear()}-${String(str.getMonth() + 1).padStart(2, "0")}-${String(str.getDate()).padStart(2, "0")}`;
  }
  const s = String(str).trim();
  if (!s) return null;

  // YYYY-MM-DD
  const isoMatch = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (isoMatch) {
    return `${isoMatch[1]}-${isoMatch[2]}-${isoMatch[3]}`;
  }

  // DD/MM/YYYY or DD-MM-YYYY
  const brMatch = s.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})/);
  if (brMatch) {
    const [, d, m, y] = brMatch;
    return `${y}-${m.padStart(2, "0")}-${d.padStart(2, "0")}`;
  }

  // Portuguese text format like "25 de dez de 2026" or "25 dez 2026"
  const monthsPt: Record<string, string> = {
    jan: "01",
    fev: "02",
    mar: "03",
    abr: "04",
    mai: "05",
    jun: "06",
    jul: "07",
    ago: "08",
    set: "09",
    out: "10",
    nov: "11",
    dez: "12",
  };
  const ptMatch = s.toLowerCase().match(/(\d{1,2})\s*(?:de\s*)?([a-zç]{3})[a-zç]*\s*(?:de\s*)?(\d{4})/);
  if (ptMatch && monthsPt[ptMatch[2]]) {
    return `${ptMatch[3]}-${monthsPt[ptMatch[2]]}-${ptMatch[1].padStart(2, "0")}`;
  }

  return null;
}

function getField(row: Record<string, any>, candidates: string[]): string {
  const keys = Object.keys(row);
  for (const cand of candidates) {
    if (row[cand] !== undefined && row[cand] !== null && String(row[cand]).trim() !== "") {
      return String(row[cand]).trim();
    }
    const lowerCand = cand.toLowerCase();
    const matchedKey = keys.find((k) => k.trim().toLowerCase() === lowerCand);
    if (matchedKey && row[matchedKey] !== undefined && row[matchedKey] !== null && String(row[matchedKey]).trim() !== "") {
      return String(row[matchedKey]).trim();
    }
  }
  return "";
}

function detectPropertyFromUnit(unitStr: string): {
  propertyId: "flatincrivel-229" | "flatincrivel-320" | "copan";
  aptLabel: string;
} {
  const u = (unitStr || "").toLowerCase();
  if (u.includes("229") || u.includes("duplex") || u.includes("2 quarto")) {
    return { propertyId: "flatincrivel-229", aptLabel: "229" };
  }
  if (u.includes("copan")) {
    return { propertyId: "copan", aptLabel: "Copan" };
  }
  // Default for studio / 1 quarto / 320
  return { propertyId: "flatincrivel-320", aptLabel: "320" };
}

function parseGuestsCount(row: Record<string, any>): number {
  const totalRaw = getField(row, [
    "Pessoas",
    "Total de pessoas",
    "Hóspedes",
    "Total de hóspedes",
    "Nº de hóspedes",
    "Guests",
    "Persons",
    "People",
    "Quantidade de hóspedes",
  ]);
  const totalNum = parseInt(totalRaw, 10);
  if (!isNaN(totalNum) && totalNum > 0) return totalNum;

  const adultsRaw = getField(row, ["Adultos", "Adults", "Nº de adultos"]);
  const childrenRaw = getField(row, ["Crianças", "Children", "Nº de crianças"]);
  const adults = parseInt(adultsRaw, 10);
  const children = parseInt(childrenRaw, 10);
  const sum = (isNaN(adults) ? 0 : adults) + (isNaN(children) ? 0 : children);
  if (sum > 0) return sum;

  return 2; // sensible default if column is absent in export
}

export interface ParsedBookingReceptionResult {
  all: GuestContact[];
  monthFiltered: GuestContact[];
  activeCount: number;
  cancelledCount: number;
  withPhoneCount: number;
}

/**
 * Parses a Booking.com reservations report (CSV text) preserving BOTH active and cancelled reservations
 * and extracting guest names and phone numbers for WhatsApp marketing.
 */
export function parseBookingForReception(
  csvText: string,
  targetMonthKey?: string // "YYYY-MM" — filters monthFiltered by check-in month
): ParsedBookingReceptionResult {
  const parsed = Papa.parse(csvText, {
    header: true,
    skipEmptyLines: true,
  });

  const rows = (parsed.data as Record<string, any>[]) || [];
  const map = new Map<string, GuestContact>();
  const now = new Date().toISOString();
  let anonIdx = 0;

  for (const row of rows) {
    const entradaRaw = getField(row, ["Check-in", "Checkin", "Entrada", "Chegada", "Arrival"]);
    const saidaRaw = getField(row, ["Check-out", "Checkout", "Saída", "Partida", "Departure"]);

    const checkin = parseDateFlexible(entradaRaw);
    const checkout = parseDateFlexible(saidaRaw);
    if (!checkin && !checkout) continue;

    const finalCheckin = checkin || checkout!;
    const finalCheckout = checkout || checkin!;

    const statusRaw = getField(row, ["Estado", "Status", "status", "Situação"]);
    const statusLower = statusRaw.toLowerCase();
    const cancelDate = getField(row, ["Data de cancelamento", "Cancellation date", "Cancelamento"]);

    const isCancelled =
      statusLower.includes("cancel") ||
      statusLower.includes("noshow") ||
      statusLower.includes("no_show") ||
      statusLower.includes("no-show") ||
      statusLower.includes("recusad") ||
      statusLower.includes("não comparência") ||
      cancelDate !== "";

    const unitStr = getField(row, [
      "Tipo de unidade",
      "Unidade",
      "Unit type",
      "Quarto",
      "Acomodação",
      "Anúncio",
      "Room type",
    ]);
    const { propertyId, aptLabel } = detectPropertyFromUnit(unitStr);

    const numero = getField(row, [
      "Número da reserva",
      "Book Number",
      "Booking number",
      "Reserva",
      "Reservation number",
    ]);

    const name = getField(row, [
      "Nome do hóspede",
      "Nome(s) do(s) hóspede(s)",
      "Guest Name(s)",
      "Guest name",
      "Reservado por",
      "Booked by",
      "Hóspede",
    ]);

    const phone = getField(row, [
      "Número de telefone",
      "Telefone",
      "Telefone do hóspede",
      "Phone",
      "Phone number",
      "Guest phone",
      "Tel",
      "Celular",
      "Contato",
    ]);

    const guests = parseGuestsCount(row);
    const phoneClean = cleanPhoneDigits(phone);

    const id = numero
      ? `booking:${numero}`
      : `booking:${propertyId}:${finalCheckin}:${(name || "anon").toLowerCase().replace(/\s+/g, "_")}:${anonIdx++}`;

    const existing = map.get(id);
    if (!existing) {
      map.set(id, {
        id,
        reservationNumber: numero || undefined,
        propertyId,
        aptLabel,
        source: "booking",
        name: name || "Hóspede Booking",
        phone,
        phoneClean,
        checkin: finalCheckin,
        checkout: finalCheckout,
        guests,
        status: isCancelled ? "cancelada" : "ativa",
        rawStatus: statusRaw || (isCancelled ? "Cancelada" : "OK"),
        updatedAt: now,
      });
    } else {
      // Multi-row booking: keep richest phone/name and respect cancellation if flagged
      if (!existing.phone && phone) {
        existing.phone = phone;
        existing.phoneClean = phoneClean;
      }
      if (existing.name === "Hóspede Booking" && name) existing.name = name;
      if (isCancelled) existing.status = "cancelada";
    }
  }

  const all = Array.from(map.values()).sort((a, b) => a.checkin.localeCompare(b.checkin));
  const monthFiltered = targetMonthKey
    ? all.filter((c) => c.checkin.startsWith(targetMonthKey))
    : all;

  return {
    all,
    monthFiltered,
    activeCount: monthFiltered.filter((c) => c.status === "ativa").length,
    cancelledCount: monthFiltered.filter((c) => c.status === "cancelada").length,
    withPhoneCount: all.filter((c) => c.phoneClean.length >= 8).length,
  };
}

function formatDateBrShort(isoDate: string): string {
  if (!isoDate || !/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) return isoDate;
  const [, m, d] = isoDate.split("-");
  return `${d}/${m}`;
}

export function getMonthTitlePt(monthKey: string): string {
  const names = [
    "Janeiro",
    "Fevereiro",
    "Março",
    "Abril",
    "Maio",
    "Junho",
    "Julho",
    "Agosto",
    "Setembro",
    "Outubro",
    "Novembro",
    "Dezembro",
  ];
  const [y, m] = (monthKey || "").split("-");
  const idx = parseInt(m, 10) - 1;
  if (isNaN(idx) || idx < 0 || idx > 11) return monthKey;
  return `${names[idx]}/${y}`;
}

/**
 * Generates the exact clean email body for the reception (only non-cancelled reservations).
 * Intentionally omits internal details like "duplex", "com cozinha", or "sem cozinha".
 */
export function buildReceptionEmailText(
  reservations: GuestContact[],
  monthKey: string
): string {
  const active = reservations.filter((r) => r.status === "ativa");

  const apt229 = active
    .filter((r) => r.propertyId === "flatincrivel-229")
    .sort((a, b) => a.checkin.localeCompare(b.checkin));

  const apt320 = active
    .filter((r) => r.propertyId === "flatincrivel-320")
    .sort((a, b) => a.checkin.localeCompare(b.checkin));

  const formatLine = (r: GuestContact) => {
    const peopleText = r.guests === 1 ? "1 pessoa" : `${r.guests} pessoas`;
    return `- ${r.name} | ${formatDateBrShort(r.checkin)} a ${formatDateBrShort(r.checkout)} | ${peopleText}`;
  };

  const monthTitle = getMonthTitlePt(monthKey);

  const lines: string[] = [
    `Olá! Segue a lista de check-ins de ${monthTitle}:`,
    "",
    "Sem café da manhã | Sem pet | Enxoval incluso",
    "Check-in: 14h | Check-out: 12h",
    "",
    "APTO 229",
  ];

  if (apt229.length === 0) {
    lines.push("- Sem reservas previstas");
  } else {
    apt229.forEach((r) => lines.push(formatLine(r)));
  }

  lines.push("");
  lines.push("APTO 320");

  if (apt320.length === 0) {
    lines.push("- Sem reservas previstas");
  } else {
    apt320.forEach((r) => lines.push(formatLine(r)));
  }

  lines.push("");
  lines.push("Qualquer dúvida, estou à disposição. Obrigado!");

  return lines.join("\n");
}
