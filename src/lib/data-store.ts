import { PropertyData } from "./types";
import initialCopanRaw from "../../data/copan.json";
import initial320Raw from "../../data/flatincrivel-320.json";
import initial229Raw from "../../data/flatincrivel-229.json";
import { PROPERTIES, PropertyMeta } from "./properties";

export { PROPERTIES };
export type { PropertyMeta };

// In-memory cache for local runtime & serverless instances
let inMemoryCache: Record<string, PropertyData> = {
  copan: initialCopanRaw as unknown as PropertyData,
  "flatincrivel-320": initial320Raw as unknown as PropertyData,
  "flatincrivel-229": initial229Raw as unknown as PropertyData,
};

// Tracks whether in-memory cache has unsaved runtime updates (e.g. serverless without Blob/KV)
const hasUnsavedMemoryChanges: Record<string, boolean> = {};

// Per-property async lock to serialize concurrent read-modify-write operations
const propertyLocks: Record<string, Promise<any>> = {};

export async function withPropertyLock<T>(
  rawPropertyId: string,
  fn: () => Promise<T>
): Promise<T> {
  const propertyId = normalizePropertyId(rawPropertyId);
  const previous = propertyLocks[propertyId] || Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  propertyLocks[propertyId] = previous.then(() => current, () => current);

  await previous.catch(() => {});
  try {
    return await fn();
  } finally {
    release();
  }
}

export function normalizePropertyId(id: string): string {
  const clean = id.toLowerCase().trim();
  if (clean === "320" || clean === "apto320" || clean === "ape320") return "flatincrivel-320";
  if (clean === "229" || clean === "apto229" || clean === "ape229") return "flatincrivel-229";
  return clean;
}

const HIDDEN_ROW_IDS = new Set([
  "diarias_airbnb",
  "diarias_booking",
  "checkins_airbnb",
  "checkins_booking",
]);

function sanitizePropertyData(data: PropertyData): PropertyData {
  if (!data || !Array.isArray(data.rows)) return data;
  return {
    ...data,
    rows: data.rows.filter((r) => !HIDDEN_ROW_IDS.has(r.id)),
  };
}

/**
 * Retrieves property data from Vercel KV, Vercel Blob, or local JSON.
 */
export async function getPropertyData(rawPropertyId: string = "copan"): Promise<PropertyData> {
  const propertyId = normalizePropertyId(rawPropertyId);

  // 1. Try Vercel KV (if connected on Vercel)
  if (process.env.KV_REST_API_URL && process.env.KV_REST_API_TOKEN) {
    try {
      const { kv } = await import("@vercel/kv");
      const remoteData = await kv.get<PropertyData>(`property:${propertyId}`);
      if (remoteData && remoteData.columns && remoteData.rows) {
        const sanitized = sanitizePropertyData(remoteData);
        inMemoryCache[propertyId] = sanitized;
        return sanitized;
      }
    } catch (err) {
      console.warn("Vercel KV fetch fallback:", err);
    }
  }

  // 2. Try Vercel Blob (if connected on Vercel)
  if (process.env.BLOB_READ_WRITE_TOKEN) {
    try {
      const { list } = await import("@vercel/blob");
      // Prefer immutable versioned blobs (v2) to completely bypass Edge CDN stale cache on overwrites
      const { blobs: v2Blobs } = await list({ prefix: `data/v2/${propertyId}/` });
      if (v2Blobs.length > 0) {
        const sortedV2 = [...v2Blobs].sort((a, b) => {
          const pathCmp = b.pathname.localeCompare(a.pathname);
          if (pathCmp !== 0) return pathCmp;
          return new Date(b.uploadedAt).getTime() - new Date(a.uploadedAt).getTime();
        });
        const res = await fetch(sortedV2[0].url, { cache: "no-store" });
        if (res.ok) {
          const blobData = (await res.json()) as PropertyData;
          if (blobData && blobData.columns && blobData.rows) {
            const sanitized = sanitizePropertyData(blobData);
            inMemoryCache[propertyId] = sanitized;
            return sanitized;
          }
        }
      }

      // Backward-compatible fallback to legacy single-pathname blob
      const { blobs: legacyBlobs } = await list({ prefix: `data/${propertyId}.json` });
      if (legacyBlobs.length > 0) {
        const sorted = [...legacyBlobs].sort(
          (a, b) => new Date(b.uploadedAt).getTime() - new Date(a.uploadedAt).getTime()
        );
        const res = await fetch(`${sorted[0].url}?_t=${Date.now()}`, { cache: "no-store" });
        if (res.ok) {
          const blobData = (await res.json()) as PropertyData;
          if (blobData && blobData.columns && blobData.rows) {
            const sanitized = sanitizePropertyData(blobData);
            inMemoryCache[propertyId] = sanitized;
            return sanitized;
          }
        }
      }
    } catch (err) {
      console.warn("Vercel Blob fetch fallback:", err);
    }
  }

  // 3. If in-memory cache holds runtime changes on a read-only server (no Blob/KV), prefer memory over static bundle
  if (hasUnsavedMemoryChanges[propertyId] && inMemoryCache[propertyId]) {
    return sanitizePropertyData(inMemoryCache[propertyId]);
  }

  // 4. Try reading directly from disk if in node environment
  if (typeof window === "undefined") {
    try {
      const fs = await import("fs");
      const path = await import("path");
      const filePath = path.join(process.cwd(), "data", `${propertyId}.json`);
      if (fs.existsSync(filePath)) {
        const raw = fs.readFileSync(filePath, "utf-8");
        const parsed = sanitizePropertyData(JSON.parse(raw) as PropertyData);
        inMemoryCache[propertyId] = parsed;
        return parsed;
      }
    } catch (e) {
      console.warn("Error reading local json file:", e);
    }
  }

  // 5. In-memory cache
  if (inMemoryCache[propertyId]) {
    return sanitizePropertyData(inMemoryCache[propertyId]);
  }

  // 6. Default static data
  if (propertyId === "flatincrivel-320") return sanitizePropertyData(initial320Raw as unknown as PropertyData);
  if (propertyId === "flatincrivel-229") return sanitizePropertyData(initial229Raw as unknown as PropertyData);
  return sanitizePropertyData(initialCopanRaw as unknown as PropertyData);
}

/**
 * Saves updated property data to Vercel KV, Vercel Blob, or local disk.
 */
export async function savePropertyData(
  rawPropertyId: string,
  updatedData: PropertyData
): Promise<{ success: boolean; storageType: string }> {
  const propertyId = normalizePropertyId(rawPropertyId);
  const sanitized = sanitizePropertyData(updatedData);

  // Always update in-memory cache
  inMemoryCache[propertyId] = sanitized;

  let storageType = "local-memory";

  // 1. Save to Vercel KV if available
  if (process.env.KV_REST_API_URL && process.env.KV_REST_API_TOKEN) {
    try {
      const { kv } = await import("@vercel/kv");
      await kv.set(`property:${propertyId}`, sanitized);
      hasUnsavedMemoryChanges[propertyId] = false;
      return { success: true, storageType: "vercel-kv" };
    } catch (err: any) {
      console.error("Failed to save to Vercel KV:", err);
    }
  }

  // 2. Save to Vercel Blob if available (using immutable versioned pathnames to avoid CDN stale cache)
  if (process.env.BLOB_READ_WRITE_TOKEN) {
    try {
      const { put, list, del } = await import("@vercel/blob");
      const ts = String(Date.now()).padStart(15, "0");
      await put(`data/v2/${propertyId}/${ts}.json`, JSON.stringify(sanitized, null, 2), {
        access: "public",
        addRandomSuffix: true,
        contentType: "application/json",
      });
      hasUnsavedMemoryChanges[propertyId] = false;

      // Best-effort cleanup of older versions (keep newest 2 versions)
      try {
        const { blobs } = await list({ prefix: `data/v2/${propertyId}/` });
        if (blobs.length > 2) {
          const sorted = [...blobs].sort((a, b) => {
            const pathCmp = b.pathname.localeCompare(a.pathname);
            if (pathCmp !== 0) return pathCmp;
            return new Date(b.uploadedAt).getTime() - new Date(a.uploadedAt).getTime();
          });
          const staleUrls = sorted.slice(2).map((b) => b.url);
          if (staleUrls.length > 0) {
            await del(staleUrls);
          }
        }
      } catch (cleanupErr) {
        console.warn("Non-critical Vercel Blob cleanup warning:", cleanupErr);
      }

      return { success: true, storageType: "vercel-blob" };
    } catch (err: any) {
      console.error("Failed to save to Vercel Blob:", err);
    }
  }

  // 3. If running locally or on writable server, save to local data/<propertyId>.json
  if (typeof window === "undefined") {
    try {
      const fs = await import("fs");
      const path = await import("path");
      const filePath = path.join(process.cwd(), "data", `${propertyId}.json`);
      if (fs.existsSync(path.dirname(filePath))) {
        await fs.promises.writeFile(filePath, JSON.stringify(sanitized, null, 2), "utf8");
        hasUnsavedMemoryChanges[propertyId] = false;
        storageType = "local-disk";
        return { success: true, storageType };
      }
    } catch (err) {
      // Read-only filesystem in serverless: mark inMemoryCache dirty so getPropertyData doesn't overwrite it from static disk
      hasUnsavedMemoryChanges[propertyId] = true;
    }
  }

  hasUnsavedMemoryChanges[propertyId] = true;
  return { success: true, storageType };
}
