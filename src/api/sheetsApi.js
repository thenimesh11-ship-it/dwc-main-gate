const RAW_APPS_SCRIPT_URL = import.meta.env.VITE_APPS_SCRIPT_URL || "";
const APPS_SCRIPT_URL = String(RAW_APPS_SCRIPT_URL).trim();

export const isGoogleBackendConfigured = () =>
  Boolean(APPS_SCRIPT_URL && APPS_SCRIPT_URL.includes("/exec"));

function parseJsonSafe(rawText) {
  const text = String(rawText || "").trim();
  if (!text) {
    return { ok: false, error: "Empty response from Google backend" };
  }
  try {
    return JSON.parse(text);
  } catch {
    return { ok: false, error: `Non-JSON response: ${text.slice(0, 140)}` };
  }
}

export function normalizeDate(value) {
  if (!value) return "";
  const str = String(value).trim();
  return str.includes("T") ? str.slice(0, 10) : str;
}

export function normalizeTime(value) {
  if (!value) return "";
  const str = String(value).trim();
  if (!str.includes("T")) return str;
  const timePart = str.split("T")[1] || "";
  return timePart.replace("Z", "").slice(0, 8);
}

export function normalizeEntry(row = {}) {
  return {
    id: String(row.ID ?? row.id ?? "").trim(),
    date: normalizeDate(row.Date ?? row.date),
    inTime: normalizeTime(row.InTime ?? row.inTime),
    truckNo: String(row.TruckNo ?? row.truckNo ?? "").trim().toUpperCase(),
    trailerNo: String(row.TrailerNo ?? row.trailerNo ?? "").trim().toUpperCase(),
    trailerRtaNo: String(row.TrailerRtaNo ?? row.trailerRtaNo ?? "").trim().toUpperCase(),
    driverCode: String(row.DriverCode ?? row.driverCode ?? "").trim().toUpperCase(),
    department: String(row.Dept ?? row.department ?? "").trim(),
    dieselType: String(row.DieselType ?? row.dieselType ?? "").trim(),
    reeferDieselQty: Number(row.ReeferDieselQty ?? row.reeferDieselQty ?? 0),
    damageRemark: String(row.DamageRemark ?? row.damageRemark ?? "").trim(),
    loadStatus: String(row.LoadStatus ?? row.loadStatus ?? "").trim(),
    sealNo: String(row.SealNo ?? row.sealNo ?? "").trim(),
    photoLinks: String(row.PhotoLinks ?? row.photoLinks ?? "").trim(),
    officerId: String(row.OfficerID ?? row.officerId ?? "").trim().toUpperCase(),
  };
}

export function normalizeExit(row = {}) {
  return {
    id: String(row.ID ?? row.id ?? "").trim(),
    date: normalizeDate(row.Date ?? row.date),
    exitTime: normalizeTime(row.ExitTime ?? row.exitTime),
    truckNo: String(row.TruckNo ?? row.truckNo ?? "").trim().toUpperCase(),
    trailerNo: String(row.TrailerNo ?? row.trailerNo ?? "").trim().toUpperCase(),
    trailerRtaNo: String(row.TrailerRtaNo ?? row.trailerRtaNo ?? "").trim().toUpperCase(),
    driverCode: String(row.DriverCode ?? row.driverCode ?? "").trim().toUpperCase(),
    department: String(row.Dept ?? row.department ?? "").trim(),
    loadStatus: String(row.LoadStatus ?? row.loadStatus ?? "").trim(),
    sealNo: String(row.SealNo ?? row.sealNo ?? "").trim(),
    damageRemark: String(row.DamageRemark ?? row.damageRemark ?? "").trim(),
    photoLinks: String(row.PhotoLinks ?? row.photoLinks ?? "").trim(),
    officerId: String(row.OfficerID ?? row.officerId ?? "").trim().toUpperCase(),
  };
}

export function normalizeStaffLog(row = {}) {
  return {
    id: String(row.ID ?? row.id ?? "").trim(),
    date: normalizeDate(row.Date ?? row.date),
    vehicleNo: String(row.VehicleNo ?? row.vehicleNo ?? "").trim().toUpperCase(),
    staffName: String(row.StaffName ?? row.staffName ?? "").trim(),
    staffCode: String(row.StaffCode ?? row.staffCode ?? "").trim().toUpperCase(),
    inTime: normalizeTime(row.InTime ?? row.inTime),
    outTime: normalizeTime(row.OutTime ?? row.outTime),
    remark: String(row.Remark ?? row.remark ?? "").trim(),
    officerId: String(row.OfficerID ?? row.officerId ?? "").trim().toUpperCase(),
  };
}

export function normalizeVisitorLog(row = {}) {
  return {
    id: String(row.ID ?? row.id ?? "").trim(),
    date: normalizeDate(row.Date ?? row.date),
    vehicleNo: String(row.VehicleNo ?? row.vehicleNo ?? "").trim().toUpperCase(),
    name: String(row.Name ?? row.name ?? "").trim(),
    purpose: String(row.Purpose ?? row.purpose ?? "").trim(),
    allowedBy: String(row.AllowedBy ?? row.allowedBy ?? "").trim(),
    inTime: normalizeTime(row.InTime ?? row.inTime),
    exitTime: normalizeTime(row.ExitTime ?? row.exitTime),
    officerId: String(row.OfficerID ?? row.officerId ?? "").trim().toUpperCase(),
  };
}

export function normalizeInspection(row = {}) {
  return {
    id: String(row.ID ?? row.id ?? "").trim(),
    date: normalizeDate(row.Date ?? row.date),
    time: normalizeTime(row.Time ?? row.time),
    customer: String(row.Customer ?? row.customer ?? "").trim(),
    truckNo: String(row.TruckNo ?? row.truckNo ?? "").trim().toUpperCase(),
    trailerNo: String(row.TrailerNo ?? row.trailerNo ?? "").trim().toUpperCase(),
    status: String(row.Status ?? row.status ?? "").trim(),
    rejectReason: String(row.RejectReason ?? row.rejectReason ?? "").trim(),
    photoLinks: String(row.PhotoLinks ?? row.photoLinks ?? "").trim(),
    officerId: String(row.OfficerID ?? row.officerId ?? "").trim().toUpperCase(),
  };
}

export function normalizeControlQueue(row = {}) {
  return {
    id: String(row.ID ?? row.id ?? "").trim(),
    date: normalizeDate(row.Date ?? row.date),
    time: normalizeTime(row.Time ?? row.time),
    truckNo: String(row.TruckNo ?? row.truckNo ?? "").trim().toUpperCase(),
    action: String(row.Action ?? row.action ?? "").trim(),
    allowedBy: String(row.AllowedBy ?? row.allowedBy ?? "").trim(),
    status: String(row.Status ?? row.status ?? "Pending").trim(),
  };
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 20000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

export async function postToGoogle(payload) {
  if (!isGoogleBackendConfigured()) {
    return { ok: false, error: "VITE_APPS_SCRIPT_URL missing" };
  }
  try {
    const res = await fetchWithTimeout(APPS_SCRIPT_URL, {
      method: "POST",
      mode: "cors",
      redirect: "follow",
      cache: "no-store",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify(payload),
    });
    const text = await res.text();
    return parseJsonSafe(text);
  } catch (err) {
    return {
      ok: false,
      error: err && err.name === "AbortError"
        ? "Google backend request timed out"
        : err && err.message
          ? err.message
          : "Network error",
    };
  }
}

export async function sendBroadcastAlert({ userId, password, title, body }) {
  const cleanTitle = String(title || "DWC Main Gate Alert").trim() || "DWC Main Gate Alert";
  const cleanBody = String(body || "").trim();

  if (!cleanBody) {
    return { ok: false, error: "Notification message is required" };
  }

  const res = await postToGoogle({
    action: "sendBroadcast",
    userId: String(userId || "").trim().toUpperCase(),
    password: String(password || "").trim(),
    data: {
      title: cleanTitle,
      body: cleanBody,
    },
  });

  if (!res || res.ok === false) {
    return {
      ok: false,
      error: (res && res.error) || "Failed to send notification",
    };
  }

  return res;
}

export async function syncFromGoogle(role = "GATE") {
  if (!isGoogleBackendConfigured()) {
    return { ok: false, error: "VITE_APPS_SCRIPT_URL missing" };
  }
  try {
    const safeRole = String(role || "GATE").trim().toUpperCase();
    const url = `${APPS_SCRIPT_URL}?mode=sync&role=${encodeURIComponent(safeRole)}&_t=${Date.now()}`;
    const res = await fetchWithTimeout(url, {
      method: "GET",
      redirect: "follow",
      cache: "no-store",
    });
    const text = await res.text();
    const parsed = parseJsonSafe(text);

    if (!parsed || parsed.ok === false) {
      return {
        ok: false,
        error: (parsed && parsed.error) || "Sync failed",
        controlQueue: [],
        entries: [],
        exits: [],
        staffLogs: [],
        visitors: [],
        inspections: [],
      };
    }

    return {
      ...parsed,
      ok: true,
      controlQueue: Array.isArray(parsed.controlQueue)
        ? parsed.controlQueue.map(normalizeControlQueue)
        : [],
      entries: Array.isArray(parsed.entries)
        ? parsed.entries.map(normalizeEntry)
        : [],
      exits: Array.isArray(parsed.exits)
        ? parsed.exits.map(normalizeExit)
        : [],
      staffLogs: Array.isArray(parsed.staffLogs)
        ? parsed.staffLogs.map(normalizeStaffLog)
        : [],
      visitors: Array.isArray(parsed.visitors)
        ? parsed.visitors.map(normalizeVisitorLog)
        : [],
      inspections: Array.isArray(parsed.inspections)
        ? parsed.inspections.map(normalizeInspection)
        : [],
    };
  } catch (err) {
    return {
      ok: false,
      error: err && err.name === "AbortError"
        ? "Google backend sync timed out"
        : err && err.message
          ? err.message
          : "Sync network error",
      controlQueue: [],
      entries: [],
      exits: [],
      staffLogs: [],
      visitors: [],
      inspections: [],
    };
  }
}
