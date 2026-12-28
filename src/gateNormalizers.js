export function normalizeDate(value) {
  if (!value) return "";
  const str = String(value);
  return str.includes("T") ? str.slice(0, 10) : str;
}

export function normalizeTime(value) {
  if (!value) return "";
  const str = String(value);
  if (!str.includes("T")) return str;
  const timePart = str.split("T")[1] || "";
  return timePart.slice(0, 8);
}

export function normalizeEntry(row = {}) {
  return {
    id: row.ID ?? row.id ?? "",
    date: normalizeDate(row.Date ?? row.date),
    inTime: normalizeTime(row.InTime ?? row.inTime),
    truckNo: String(row.TruckNo ?? row.truckNo ?? "").trim(),
    trailerNo: String(row.TrailerNo ?? row.trailerNo ?? "").trim(),
    trailerRtaNo: String(row.TrailerRtaNo ?? row.trailerRtaNo ?? "").trim(),
    driverCode: String(row.DriverCode ?? row.driverCode ?? "").trim(),
    department: String(row.Dept ?? row.department ?? "").trim(),
    dieselType: String(row.DieselType ?? row.dieselType ?? "").trim(),
    reeferDieselQty: Number(row.ReeferDieselQty ?? row.reeferDieselQty ?? 0),
    damageRemark: String(row.DamageRemark ?? row.damageRemark ?? "").trim(),
    loadStatus: String(row.LoadStatus ?? row.loadStatus ?? "").trim(),
    sealNo: String(row.SealNo ?? row.sealNo ?? "").trim(),
    photoLinks: String(row.PhotoLinks ?? row.photoLinks ?? "").trim(),
    officerId: String(row.OfficerID ?? row.officerId ?? "").trim(),
  };
}
