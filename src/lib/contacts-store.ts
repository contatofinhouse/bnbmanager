export type ContactStatus = "ativa" | "cancelada";
export type ContactSource = "booking" | "airbnb" | "manual";

export interface GuestContact {
  id: string;
  reservationNumber?: string;
  propertyId: "flatincrivel-229" | "flatincrivel-320" | "copan";
  aptLabel: string; // "229", "320", "Copan"
  source: ContactSource;
  name: string;
  phone: string;
  phoneClean: string;
  checkin: string; // YYYY-MM-DD
  checkout: string; // YYYY-MM-DD
  guests: number;
  status: ContactStatus;
  rawStatus?: string;
  updatedAt: string;
}

const MAX_BLOB_VERSIONS = 2;

let inMemoryContacts: GuestContact[] = [];
let hasUnsavedMemoryContacts = false;
let contactsLock: Promise<void> = Promise.resolve();

async function withContactsLock<T>(fn: () => Promise<T>): Promise<T> {
  const prev = contactsLock;
  let release!: () => void;
  const curr = new Promise<void>((resolve) => {
    release = resolve;
  });
  contactsLock = prev.then(() => curr, () => curr);
  await prev.catch(() => {});
  try {
    return await fn();
  } finally {
    release();
  }
}

export function cleanPhoneDigits(raw: string | undefined | null): string {
  if (!raw) return "";
  let s = String(raw).trim();
  if (!s) return "";

  // Handle Excel scientific notation (e.g. "5.511987654321E+12")
  if (/^\d+(?:\.\d+)?e\+\d+$/i.test(s)) {
    const num = Number(s);
    if (Number.isFinite(num)) s = num.toFixed(0);
  }

  // Strip trailing ".0" or ",0" produced by Excel numeric cells
  s = s.replace(/[.,]0+$/, "");

  const hasPlus = s.startsWith("+");
  let digits = s.replace(/\D/g, "");
  if (!digits) return "";

  // Strip international exit code "00" (e.g. 005511999999999)
  if (digits.startsWith("00")) {
    digits = digits.slice(2);
  }

  // Handle Brazil +55 followed by leading 0 before DDD (e.g. +55 011 99999-9999)
  while (digits.startsWith("550") && (digits.length === 13 || digits.length === 14 || digits.length === 15)) {
    digits = "55" + digits.slice(3);
  }

  // Handle accidental double 55 prefix (e.g. 555511999999999 -> 5511999999999)
  if (digits.startsWith("5555") && (digits.length === 14 || digits.length === 15)) {
    digits = digits.slice(2);
  }

  // Strip leading 0 on local Brazilian numbers (e.g. 011999999999 -> 11999999999)
  if (!digits.startsWith("55") && digits.startsWith("0") && (digits.length === 11 || digits.length === 12)) {
    digits = digits.slice(1);
  }

  // Strip Brazilian carrier code "0XX" before DDD (e.g. 01511999999999 -> 11999999999)
  if (digits.startsWith("0") && (digits.length === 13 || digits.length === 14)) {
    digits = digits.slice(3);
  }

  // Prepend Brazil country code 55 if local 10 or 11 digit number (without explicit foreign "+")
  if (!hasPlus && (digits.length === 10 || digits.length === 11)) {
    digits = `55${digits}`;
  } else if (hasPlus && !digits.startsWith("55") && (digits.length === 10 || digits.length === 11) && /^[1-9]{2}9/.test(digits)) {
    // Edge case: "+11 98765-4321" where Booking/user put + before DDD
    digits = `55${digits}`;
  }

  return digits;
}

export function formatPhoneDisplay(raw: string | undefined | null, phoneClean?: string): string {
  const digits = cleanPhoneDigits(phoneClean || raw);
  if (!digits) return raw ? String(raw).trim() : "";

  // Brazil mobile: +55 11 98765-4321
  if (digits.startsWith("55") && digits.length === 13) {
    return `+55 ${digits.slice(2, 4)} ${digits.slice(4, 9)}-${digits.slice(9)}`;
  }
  // Brazil landline / 8-digit: +55 11 3456-7890
  if (digits.startsWith("55") && digits.length === 12) {
    return `+55 ${digits.slice(2, 4)} ${digits.slice(4, 8)}-${digits.slice(8)}`;
  }
  return `+${digits}`;
}

export function formatWhatsAppUrl(phoneRawOrClean: string, name?: string): string | null {
  const num = cleanPhoneDigits(phoneRawOrClean);
  if (!num || num.length < 10) return null;
  const greeting = name ? `?text=${encodeURIComponent(`Olá ${name.split(" ")[0]}! Tudo bem?`)}` : "";
  return `https://wa.me/${num}${greeting}`;
}

export async function getContacts(): Promise<{ contacts: GuestContact[]; storageType: string }> {
  // 1. Vercel KV
  if (process.env.KV_REST_API_URL && process.env.KV_REST_API_TOKEN) {
    try {
      const { kv } = await import("@vercel/kv");
      const remote = await kv.get<GuestContact[]>("contacts:all");
      if (Array.isArray(remote)) {
        inMemoryContacts = remote;
        return { contacts: remote, storageType: "vercel-kv" };
      }
    } catch (err) {
      console.warn("Vercel KV contacts fetch fallback:", err);
    }
  }

  // 2. Vercel Blob (versioned immutable files)
  if (process.env.BLOB_READ_WRITE_TOKEN) {
    try {
      const { list } = await import("@vercel/blob");
      const { blobs } = await list({ prefix: "data/v2/contacts/" });
      if (blobs.length > 0) {
        const sorted = [...blobs].sort((a, b) => {
          const cmp = b.pathname.localeCompare(a.pathname);
          if (cmp !== 0) return cmp;
          return new Date(b.uploadedAt).getTime() - new Date(a.uploadedAt).getTime();
        });
        const res = await fetch(sorted[0].url, { cache: "no-store" });
        if (res.ok) {
          const data = (await res.json()) as GuestContact[];
          if (Array.isArray(data)) {
            inMemoryContacts = data;
            return { contacts: data, storageType: "vercel-blob" };
          }
        }
      }
    } catch (err) {
      console.warn("Vercel Blob contacts fetch fallback:", err);
    }
  }

  // 3. Unsaved memory changes on read-only serverless
  if (hasUnsavedMemoryContacts && inMemoryContacts.length > 0) {
    return { contacts: inMemoryContacts, storageType: "local-memory" };
  }

  // 4. Local disk
  if (typeof window === "undefined") {
    try {
      const fs = await import("fs");
      const path = await import("path");
      const filePath = path.join(process.cwd(), "data", "contacts.json");
      if (fs.existsSync(filePath)) {
        const raw = fs.readFileSync(filePath, "utf-8");
        const parsed = JSON.parse(raw) as GuestContact[];
        if (Array.isArray(parsed)) {
          inMemoryContacts = parsed;
          return { contacts: parsed, storageType: "local-disk" };
        }
      }
    } catch (err) {
      console.warn("Error reading local contacts.json:", err);
    }
  }

  return { contacts: inMemoryContacts, storageType: "local-memory" };
}

async function persistContacts(contacts: GuestContact[]): Promise<string> {
  inMemoryContacts = contacts;

  // 1. Vercel KV
  if (process.env.KV_REST_API_URL && process.env.KV_REST_API_TOKEN) {
    try {
      const { kv } = await import("@vercel/kv");
      await kv.set("contacts:all", contacts);
      hasUnsavedMemoryContacts = false;
      return "vercel-kv";
    } catch (err) {
      console.error("Failed to save contacts to Vercel KV:", err);
    }
  }

  // 2. Vercel Blob
  if (process.env.BLOB_READ_WRITE_TOKEN) {
    try {
      const { put, list, del } = await import("@vercel/blob");
      const ts = String(Date.now()).padStart(15, "0");
      await put(`data/v2/contacts/${ts}.json`, JSON.stringify(contacts, null, 2), {
        access: "public",
        addRandomSuffix: true,
        contentType: "application/json",
      });
      hasUnsavedMemoryContacts = false;

      try {
        const { blobs } = await list({ prefix: "data/v2/contacts/" });
        if (blobs.length > MAX_BLOB_VERSIONS) {
          const sorted = [...blobs].sort((a, b) => {
            const cmp = b.pathname.localeCompare(a.pathname);
            if (cmp !== 0) return cmp;
            return new Date(b.uploadedAt).getTime() - new Date(a.uploadedAt).getTime();
          });
          const staleUrls = sorted.slice(MAX_BLOB_VERSIONS).map((b) => b.url);
          if (staleUrls.length > 0) await del(staleUrls);
        }
      } catch {
        // non-critical cleanup
      }

      return "vercel-blob";
    } catch (err) {
      console.error("Failed to save contacts to Vercel Blob:", err);
    }
  }

  // 3. Local disk
  if (typeof window === "undefined") {
    try {
      const fs = await import("fs");
      const path = await import("path");
      const filePath = path.join(process.cwd(), "data", "contacts.json");
      if (fs.existsSync(path.dirname(filePath))) {
        await fs.promises.writeFile(filePath, JSON.stringify(contacts, null, 2), "utf8");
        hasUnsavedMemoryContacts = false;
        return "local-disk";
      }
    } catch {
      // Read-only filesystem (serverless without Blob/KV)
    }
  }

  hasUnsavedMemoryContacts = true;
  return "local-memory";
}

export async function upsertContacts(
  incoming: GuestContact[]
): Promise<{
  contacts: GuestContact[];
  addedCount: number;
  updatedCount: number;
  storageType: string;
}> {
  return withContactsLock(async () => {
    const { contacts: existing } = await getContacts();
    const map = new Map<string, GuestContact>();
    for (const c of existing) {
      map.set(c.id, c);
    }

    let addedCount = 0;
    let updatedCount = 0;
    const now = new Date().toISOString();

    for (const item of incoming) {
      if (!item.name && !item.phone) continue;
      const phoneClean = item.phoneClean || cleanPhoneDigits(item.phone);
      const normalized: GuestContact = {
        ...item,
        name: (item.name || "Sem nome").trim(),
        phone: (item.phone || "").trim(),
        phoneClean,
        guests: Number.isFinite(item.guests) && item.guests > 0 ? item.guests : 1,
        updatedAt: now,
      };

      const prev = map.get(normalized.id);
      if (prev) {
        // Preserve existing phone if the new upload didn't have one
        map.set(normalized.id, {
          ...prev,
          ...normalized,
          phone: normalized.phone || prev.phone,
          phoneClean: normalized.phoneClean || prev.phoneClean,
        });
        updatedCount++;
      } else {
        map.set(normalized.id, normalized);
        addedCount++;
      }
    }

    const merged = Array.from(map.values()).sort((a, b) =>
      (b.checkin || "").localeCompare(a.checkin || "")
    );
    const storageType = await persistContacts(merged);

    return {
      contacts: merged,
      addedCount,
      updatedCount,
      storageType,
    };
  });
}

export async function deleteContact(
  id: string
): Promise<{ contacts: GuestContact[]; storageType: string }> {
  return withContactsLock(async () => {
    const { contacts: existing } = await getContacts();
    const filtered = existing.filter((c) => c.id !== id);
    const storageType = await persistContacts(filtered);
    return { contacts: filtered, storageType };
  });
}
