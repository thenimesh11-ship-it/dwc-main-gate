import { useState, useEffect, useRef, useCallback } from "react";
import { Capacitor } from "@capacitor/core";
import { Filesystem, Directory } from "@capacitor/filesystem";
import { Share } from "@capacitor/share";
import "./App.css";
import BroadcastAlert from "./BroadcastAlert";
import {
  postToGoogle,
  syncFromGoogle,
  isGoogleBackendConfigured,
  normalizeDate,
  normalizeTime,
} from "./api/sheetsApi";

// Fallback demo accounts when VITE_APPS_SCRIPT_URL is not configured
const DEMO_USERS = {
  SEC001: { pass: "1234", name: "Security Officer 01", role: "GATE" },
  CTRL01: { pass: "1234", name: "Control Room Op", role: "CONTROL_ROOM" },
};

const NAV_ITEMS = [
  { id: "dashboard", label: "Status", icon: "📊", group: "primary" },
  { id: "truck-entry", label: "Entry", icon: "🚚", group: "primary" },
  { id: "truck-exit", label: "Exit", icon: "↗️", group: "primary" },
  { id: "control-room", label: "Control", icon: "📡", group: "primary" },
  { id: "staff", label: "Staff Vehicles", icon: "🚗", group: "more" },
  { id: "visitors", label: "Visitors", icon: "👤", group: "more" },
  { id: "inspection", label: "Daily Inspection", icon: "📋", group: "more" },
  { id: "search", label: "Truck Search", icon: "🔍", group: "records" },
  { id: "reports", label: "Daily Reports", icon: "📄", group: "records" },
];

const ROLE_TABS = {
  GATE: ["dashboard", "control-room", "truck-entry", "truck-exit", "staff", "visitors", "inspection"],
  CONTROL_ROOM: NAV_ITEMS.map((item) => item.id),
};

const DEPARTMENTS = ["GCC", "DOMESTIC", "EKSC", "CAR"];

const REPORT_TYPES = [
  { id: "entry", label: "Entry" },
  { id: "exit", label: "Exit" },
  { id: "staff", label: "Staff" },
  { id: "visitor", label: "Visitor" },
  { id: "reefer-diesel", label: "Reefer (Gal)" },
  { id: "domestic-diesel", label: "Domestic" },
  { id: "inspection", label: "Inspection" },
];

const loadStorage = (key, fallback) => {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
};

const nowTime = () => new Date().toLocaleTimeString("en-GB", { hour12: false });
const nowTimeShort = () => nowTime().slice(0, 5);
const todayDate = () => new Date().toISOString().slice(0, 10);

const formatTimeForSave = (t) => {
  const clean = String(t || "").trim();
  if (!clean) return nowTime();
  return clean.length === 5 ? `${clean}:00` : clean;
};

const parsePhotoLinks = (links) =>
  String(links || "")
    .split(/\s*\|\s*|\s*,\s*|\n+/)
    .map((u) => u.trim())
    .filter(Boolean);

const getDriveThumbnailUrl = (url) => {
  const clean = String(url || "").trim();
  if (!clean) return "";
  if (clean.startsWith("data:image/")) return clean;
  const match =
    clean.match(/\/d\/([a-zA-Z0-9_-]+)/) ||
    clean.match(/[?&]id=([a-zA-Z0-9_-]+)/);
  return match ? `https://drive.google.com/thumbnail?id=${match[1]}&sz=w1000` : clean;
};

const getRecordPhotos = (record) => {
  if (Array.isArray(record?.photos) && record.photos.length > 0) {
    return record.photos.map((p, idx) => ({
      src: p.dataUrl,
      label: p.name || `Photo ${idx + 1}`,
      href: "",
    }));
  }
  return parsePhotoLinks(record?.photoLinks).map((url, idx) => ({
    src: getDriveThumbnailUrl(url),
    label: `Drive Photo ${idx + 1}`,
    href: url,
  }));
};

const textToBase64Utf8 = (text) => {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
};

const saveAndShareNativeFile = async ({ filename, mimeType, base64Data, title }) => {
  const safeName = filename.replace(/[^a-zA-Z0-9._-]/g, "_");
  const written = await Filesystem.writeFile({
    path: safeName,
    data: base64Data,
    directory: Directory.Cache,
  });

  await Share.share({
    title: title || safeName,
    text: title || safeName,
    url: written.uri,
    dialogTitle: "Save or Share Report",
  });
  return mimeType;
};

const downloadReportCsv = async (filename, headers, rows, onNotify) => {
  const escape = (val) => `"${String(val ?? "").replace(/"/g, '""')}"`;
  const csv = `\uFEFF${[headers.map(escape).join(","), ...rows.map((r) => r.map(escape).join(","))].join("\n")}`;
  const fullName = `${filename}.csv`;

  if (Capacitor.isNativePlatform()) {
    try {
      await saveAndShareNativeFile({
        filename: fullName,
        mimeType: "text/csv",
        base64Data: textToBase64Utf8(csv),
        title: fullName,
      });
      onNotify?.(`${fullName} ready to save/share`);
      return;
    } catch (err) {
      onNotify?.(`Native export failed: ${err?.message || "Check Filesystem/Share plugins"}`);
      return;
    }
  }

  const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fullName;
  a.click();
  URL.revokeObjectURL(url);
  onNotify?.(`${fullName} downloaded`);
};

const exportReportPdfOrPrint = async ({ filename, title, containerEl, onNotify }) => {
  if (!Capacitor.isNativePlatform()) {
    window.print();
    return;
  }

  try {
    const cloned = containerEl ? containerEl.cloneNode(true) : null;
    cloned?.querySelectorAll(".no-print").forEach((el) => el.remove());

    const html = `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>${title}</title>
  <style>
    body { font-family: Arial, sans-serif; color: #111827; padding: 16px; margin: 0; }
    h2, h3 { margin: 0 0 8px; }
    .report-doc-header { border-bottom: 2px solid #111827; padding-bottom: 8px; margin-bottom: 12px; }
    .report-doc-meta { display: flex; gap: 16px; flex-wrap: wrap; font-size: 13px; }
    .table-wrap { overflow-x: auto; margin-bottom: 16px; }
    table { width: 100%; border-collapse: collapse; font-size: 12px; }
    th, td { border: 1px solid #cbd5e1; padding: 6px 8px; text-align: left; }
    th { background: #f1f5f9; }
    .pdf-record-card { border: 1px solid #cbd5e1; border-radius: 8px; padding: 10px; margin-bottom: 12px; page-break-inside: avoid; }
    .pdf-record-meta { display: flex; justify-content: space-between; margin-bottom: 8px; font-size: 12px; }
    .pdf-photo-grid { display: grid; grid-template-columns: repeat(2, 1fr); gap: 8px; }
    .pdf-photo-img { width: 100%; height: 180px; object-fit: cover; border-radius: 4px; }
    .pdf-reason-footer { margin-top: 8px; font-size: 12px; }
  </style>
</head>
<body>
  ${cloned ? cloned.innerHTML : `<h3>${title}</h3>`}
</body>
</html>`;

    const fullName = `${filename}.html`;
    await saveAndShareNativeFile({
      filename: fullName,
      mimeType: "text/html",
      base64Data: textToBase64Utf8(html),
      title: `${title} (Open in browser/viewer to Save as PDF)`,
    });
    onNotify?.("Report prepared — choose Save to Drive/Files or Print to PDF");
  } catch (err) {
    onNotify?.(`PDF/Share failed: ${err?.message || "Check Capacitor plugins"}`);
  }
};

const playAlertBeep = () => {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    osc.type = "sine";
    osc.frequency.setValueAtTime(880, ctx.currentTime);
    osc.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.35);
  } catch {
    // Ignore autoplay restrictions
  }
};

const compressImageSource = (source, label = "photo.jpg", maxWidth = 900, quality = 0.72) =>
  new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const scale = img.width > maxWidth ? maxWidth / img.width : 1;
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(img.width * scale);
      canvas.height = Math.round(img.height * scale);
      const ctx = canvas.getContext("2d");
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      resolve({ name: label, dataUrl: canvas.toDataURL("image/jpeg", quality), capturedAt: nowTime() });
    };
    img.onerror = reject;
    img.src = source;
  });

const readFilesCompressed = (fileList, maxCount = 10) => {
  const files = Array.from(fileList || []).slice(0, maxCount);
  return Promise.all(
    files.map(
      (file) =>
        new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = async () => {
            try {
              resolve(await compressImageSource(reader.result, file.name));
            } catch (err) {
              reject(err);
            }
          };
          reader.onerror = reject;
          reader.readAsDataURL(file);
        })
    )
  );
};

function LiveCameraModal({ open, title, maxPhotos = 10, currentCount = 0, onCapture, onClose, onError }) {
  const videoRef = useRef(null);
  const streamRef = useRef(null);
  const [facingMode, setFacingMode] = useState("environment");
  const [cameraError, setCameraError] = useState("");
  const [busy, setBusy] = useState(false);

  const stopStream = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
  }, []);

  const startCamera = useCallback(
    async (mode) => {
      stopStream();
      setCameraError("");
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        const msg = "Live camera not supported in this browser/context.";
        setCameraError(msg);
        onError?.(msg);
        return;
      }
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: mode },
            width: { ideal: 1920 },
            height: { ideal: 1080 },
          },
          audio: false,
        });
        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play();
        }
      } catch {
        const msg = "Camera permission denied or unavailable.";
        setCameraError(msg);
        onError?.(msg);
      }
    },
    [onError, stopStream]
  );

  useEffect(() => {
    if (!open) {
      stopStream();
      return;
    }
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    startCamera(facingMode);
    return () => {
      document.body.style.overflow = prevOverflow;
      stopStream();
    };
  }, [open, facingMode, startCamera, stopStream]);

  if (!open) return null;
  const remaining = maxPhotos - currentCount;

  const handleSnap = async () => {
    if (remaining <= 0) {
      onError?.(`Maximum ${maxPhotos} photos reached`);
      return;
    }
    const video = videoRef.current;
    if (!video || !video.videoWidth) return;
    setBusy(true);
    try {
      const canvas = document.createElement("canvas");
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      canvas.getContext("2d").drawImage(video, 0, 0);
      const rawUrl = canvas.toDataURL("image/jpeg", 0.9);
      const photo = await compressImageSource(rawUrl, `dwc-live-${Date.now()}.jpg`);
      onCapture(photo);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="camera-backdrop camera-fullscreen" role="dialog" aria-modal="true">
      <div className="camera-modal camera-modal-fullscreen">
        <div className="camera-video-wrap camera-video-fullscreen">
          <video ref={videoRef} playsInline muted autoPlay />
        </div>

        <div className="camera-header camera-header-overlay">
          <div>
            <h3>{title || "Live Gate Camera"}</h3>
            <p className="muted-sm">Captured: {currentCount} / {maxPhotos}</p>
          </div>
          <button type="button" className="btn-danger-sm" onClick={onClose}>Close</button>
        </div>

        {cameraError && <p className="error-text camera-error-overlay">{cameraError}</p>}

        <div className="camera-actions camera-actions-overlay">
          <button
            type="button"
            className="btn-secondary camera-flip-btn"
            onClick={() => setFacingMode((m) => (m === "environment" ? "user" : "environment"))}
          >
            🔄 Flip
          </button>
          <button
            type="button"
            className="btn-primary camera-shutter-btn"
            disabled={busy || remaining <= 0 || Boolean(cameraError)}
            onClick={handleSnap}
          >
            {busy ? "Saving..." : `📸 Snap (${remaining} left)`}
          </button>
        </div>
      </div>
    </div>
  );
}

function PhotoField({ label, photos, maxPhotos, onAddPhotos, onRemovePhoto, onOpenCamera }) {
  return (
    <div className="form-group form-group-full">
      <label>{label} ({photos.length} / {maxPhotos})</label>
      <div className="photo-action-row">
        <button type="button" className="btn-secondary" disabled={photos.length >= maxPhotos} onClick={onOpenCamera}>
          📷 Camera
        </button>
        <label className={`btn-secondary file-btn ${photos.length >= maxPhotos ? "disabled" : ""}`}>
          🖼️ Gallery
          <input
            type="file"
            accept="image/*"
            capture="environment"
            multiple
            hidden
            disabled={photos.length >= maxPhotos}
            onChange={(e) => {
              onAddPhotos(e.target.files);
              e.target.value = "";
            }}
          />
        </label>
      </div>
      {photos.length > 0 && (
        <div className="photo-preview-grid">
          {photos.map((p, idx) => (
            <div className="photo-thumb" key={`${p.name}-${idx}`}>
              <img src={p.dataUrl} alt={p.name} />
              <button type="button" onClick={() => onRemovePhoto(idx)}>×</button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export default function App() {
  const [darkMode, setDarkMode] = useState(() => localStorage.getItem("dwc_theme") !== "light");
  const [user, setUser] = useState(null);
  const [sessionPassword, setSessionPassword] = useState("");
  const [userId, setUserId] = useState("");
  const [password, setPassword] = useState("");
  const [loginError, setLoginError] = useState("");
  const [authBusy, setAuthBusy] = useState(false);

  const [activeTab, setActiveTab] = useState("dashboard");
  const [moreSheetOpen, setMoreSheetOpen] = useState(false);
  const [clock, setClock] = useState(nowTime());
  const [toast, setToast] = useState("");
  const [cameraTarget, setCameraTarget] = useState(null);
  const [dashDate, setDashDate] = useState(todayDate());
  const [syncStatus, setSyncStatus] = useState(isGoogleBackendConfigured() ? "Connected" : "Local");

  const [searchQuery, setSearchQuery] = useState("");
  const [reportType, setReportType] = useState("entry");
  const [reportDate, setReportDate] = useState(todayDate());
  const [inspSearchTruck, setInspSearchTruck] = useState("");
  const [includePhotosInPdf, setIncludePhotosInPdf] = useState(true);

  const reportExportRef = useRef(null);

  const [controlQueue, setControlQueue] = useState(() => loadStorage("dwc_ctrl_queue", []));
  const [entries, setEntries] = useState(() => loadStorage("dwc_entries", []));
  const [exits, setExits] = useState(() => loadStorage("dwc_exits", []));
  const [staffLogs, setStaffLogs] = useState(() => loadStorage("dwc_staff", []));
  const [visitors, setVisitors] = useState(() => loadStorage("dwc_visitors", []));
  const [inspections, setInspections] = useState(() => loadStorage("dwc_inspections", []));

  const seenPendingIdsRef = useRef(new Set());
  const syncInFlightRef = useRef(false);

  const [ctrlForm, setCtrlForm] = useState({ truckNo: "", action: "Allow Entry", allowedBy: "" });
  const [entryForm, setEntryForm] = useState({
    inTime: nowTimeShort(),
    truckNo: "", trailerNo: "", trailerRtaNo: "", driverCode: "", department: "GCC",
    isReefer: false, reeferDieselQty: "", damageRemark: "", loadStatus: "Loaded", sealNo: "", photos: [],
  });
  const [exitForm, setExitForm] = useState({
    exitTime: nowTimeShort(),
    truckNo: "", trailerNo: "", trailerRtaNo: "", driverCode: "", department: "GCC",
    loadStatus: "Loaded", sealNo: "", damageRemark: "", photos: [],
  });
  const [staffForm, setStaffForm] = useState({ inTime: nowTimeShort(), vehicleNo: "", staffName: "", remark: "" });
  const [staffOutTimes, setStaffOutTimes] = useState({});
  const [visitorForm, setVisitorForm] = useState({ inTime: nowTimeShort(), vehicleNo: "", name: "", purpose: "", allowedBy: "" });
  const [visitorOutTimes, setVisitorOutTimes] = useState({});
  const [inspForm, setInspForm] = useState({
    time: nowTimeShort(), customer: "", truckNo: "", trailerNo: "", status: "Pass", rejectReason: "", photos: [],
  });

  const notify = useCallback((msg) => {
    setToast(msg);
    setTimeout(() => setToast(""), 3500);
  }, []);

  useEffect(() => { localStorage.setItem("dwc_theme", darkMode ? "dark" : "light"); }, [darkMode]);
  useEffect(() => {
    const timer = setInterval(() => setClock(nowTime()), 1000);
    return () => clearInterval(timer);
  }, []);

  const persistSafe = (key, value) => {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch { notify("Local cache full — synced to Sheets."); }
  };

  useEffect(() => persistSafe("dwc_ctrl_queue", controlQueue), [controlQueue]);
  useEffect(() => persistSafe("dwc_entries", entries), [entries]);
  useEffect(() => persistSafe("dwc_exits", exits), [exits]);
  useEffect(() => persistSafe("dwc_staff", staffLogs), [staffLogs]);
  useEffect(() => persistSafe("dwc_visitors", visitors), [visitors]);
  useEffect(() => persistSafe("dwc_inspections", inspections), [inspections]);

  const runSync = useCallback(async (role) => {
    if (!isGoogleBackendConfigured() || syncInFlightRef.current) return;
    syncInFlightRef.current = true;
    try {
      const res = await syncFromGoogle(role);
      if (!res || !res.ok) {
        setSyncStatus("Retry");
        return;
      }
      setSyncStatus("Synced");

      const remoteQueue = (res.controlQueue || []).map((q, idx) => ({
        id: q.id || `${q.truckNo || "Q"}-${idx}`,
        date: normalizeDate(q.date),
        time: normalizeTime(q.time),
        truckNo: String(q.truckNo || "").toUpperCase(),
        action: q.action,
        allowedBy: q.allowedBy,
        status: q.status || "Pending",
      }));
      setControlQueue(remoteQueue);

      const newPending = remoteQueue.filter(
        (q) => q.status === "Pending" && !seenPendingIdsRef.current.has(String(q.id))
      );
      if (newPending.length > 0 && seenPendingIdsRef.current.size > 0) {
        playAlertBeep();
        notify(`📡 Allowed: ${newPending[0].truckNo} (${newPending[0].action})`);
      }
      remoteQueue.forEach((q) => {
        if (q.status === "Pending") seenPendingIdsRef.current.add(String(q.id));
      });

      if (role === "CONTROL_ROOM") {
        if (Array.isArray(res.entries)) {
          setEntries(
            res.entries.map((r, idx) => ({
              id: r.id || `e-${idx}`,
              date: normalizeDate(r.date),
              inTime: normalizeTime(r.inTime),
              truckNo: r.truckNo,
              trailerNo: r.trailerNo || r.TrailerNo || "",
              trailerRtaNo: r.trailerRtaNo || r.TrailerRtaNo || "",
              driverCode: r.driverCode,
              department: r.department,
              dieselType: r.dieselType,
              isReefer: r.dieselType === "Reefer Trailer" || Number(r.reeferDieselQty || 0) > 0,
              reeferDieselQty: Number(r.reeferDieselQty || 0),
              damageRemark: r.damageRemark,
              loadStatus: r.loadStatus,
              sealNo: r.sealNo,
              photoLinks: r.photoLinks || r.PhotoLinks || "",
              photos: [],
              officer: r.officerId,
            }))
          );
        }
        if (Array.isArray(res.exits)) {
          setExits(
            res.exits.map((r, idx) => ({
              id: r.id || `x-${idx}`,
              date: normalizeDate(r.date),
              exitTime: normalizeTime(r.exitTime),
              truckNo: r.truckNo,
              trailerNo: r.trailerNo || r.TrailerNo || "",
              trailerRtaNo: r.trailerRtaNo || r.TrailerRtaNo || "",
              driverCode: r.driverCode,
              department: r.department,
              loadStatus: r.loadStatus,
              sealNo: r.sealNo,
              damageRemark: r.damageRemark,
              photoLinks: r.photoLinks || r.PhotoLinks || "",
              photos: [],
              officer: r.officerId,
            }))
          );
        }
        if (Array.isArray(res.staffLogs)) {
          setStaffLogs(
            res.staffLogs.map((s, idx) => ({
              id: s.id || `s-${idx}`,
              date: normalizeDate(s.date),
              vehicleNo: s.vehicleNo,
              staffName: s.staffName,
              inTime: normalizeTime(s.inTime),
              outTime: normalizeTime(s.outTime),
              remark: s.remark || "",
              officer: s.officerId,
            }))
          );
        }
        if (Array.isArray(res.visitors)) {
          setVisitors(
            res.visitors.map((v, idx) => ({
              id: v.id || `v-${idx}`,
              date: normalizeDate(v.date),
              vehicleNo: v.vehicleNo || "",
              name: v.name,
              purpose: v.purpose,
              allowedBy: v.allowedBy,
              inTime: normalizeTime(v.inTime),
              exitTime: normalizeTime(v.exitTime),
              officer: v.officerId,
            }))
          );
        }
        if (Array.isArray(res.inspections)) {
          setInspections(
            res.inspections.map((i, idx) => ({
              id: i.id || `i-${idx}`,
              date: normalizeDate(i.date),
              time: normalizeTime(i.time),
              customer: i.customer,
              truckNo: i.truckNo,
              trailerNo: i.trailerNo || i.TrailerNo || "",
              status: i.status,
              rejectReason: i.rejectReason || "",
              photoLinks: i.photoLinks || i.PhotoLinks || "",
              photos: [],
              officer: i.officerId,
            }))
          );
        }
      }
    } catch {
      setSyncStatus("Retry");
    } finally {
      syncInFlightRef.current = false;
    }
  }, [notify]);

  useEffect(() => {
    if (!user) return;
    runSync(user.role);
    const interval = setInterval(() => runSync(user.role), 20000);
    return () => clearInterval(interval);
  }, [user, runSync]);

  const pushRecord = async (action, data) => {
    if (!isGoogleBackendConfigured()) return null;
    try {
      const res = await postToGoogle({
        action,
        userId: user.id,
        password: sessionPassword,
        data,
      });
      if (!res?.ok) notify(`Sheet warning: ${res?.error || "Check Apps Script"}`);
      return res;
    } catch {
      notify("Saved locally; will retry sync.");
      return null;
    }
  };

  const handleLogin = async (e) => {
    e.preventDefault();
    const id = userId.trim().toUpperCase();
    const pass = password.trim();
    setAuthBusy(true);
    setLoginError("");
    try {
      if (isGoogleBackendConfigured()) {
        const res = await postToGoogle({ action: "login", userId: id, password: pass });
        if (res?.ok && res.user) {
          seenPendingIdsRef.current = new Set();
          setSessionPassword(pass);
          setUser(res.user);
          if (Notification?.permission === "default") Notification.requestPermission().catch(() => {});
          return;
        }
        setLoginError(res?.error || "Invalid credentials in Google Sheet.");
        return;
      }
      if (DEMO_USERS[id] && DEMO_USERS[id].pass === pass) {
        setSessionPassword(pass);
        setUser({ id, ...DEMO_USERS[id] });
      } else {
        setLoginError("Invalid User ID or Password.");
      }
    } catch {
      setLoginError("Could not reach backend. Check Web App URL.");
    } finally {
      setAuthBusy(false);
    }
  };

  const handleLogout = () => {
    setCameraTarget(null);
    setMoreSheetOpen(false);
    setUser(null);
    setSessionPassword("");
    setUserId("");
    setPassword("");
    setActiveTab("dashboard");
    seenPendingIdsRef.current = new Set();
  };

  const allowedTabs = ROLE_TABS[user?.role] || ["dashboard"];
  const visibleNav = NAV_ITEMS.filter((item) => allowedTabs.includes(item.id));
  const primaryTabs = visibleNav.filter((i) => i.group === "primary");
  const secondaryTabs = visibleNav.filter((i) => i.group !== "primary");
  const isSecondaryActive = secondaryTabs.some((t) => t.id === activeTab);

  const selectTab = (id) => {
    if (!allowedTabs.includes(id)) {
      notify("Access restricted to Control Room.");
      return;
    }
    setActiveTab(id);
    setMoreSheetOpen(false);
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  const appendPhotosToTarget = (target, incoming, maxPhotos) => {
    const setterMap = { entry: setEntryForm, exit: setExitForm, inspection: setInspForm };
    const setter = setterMap[target];
    if (!setter) return;
    setter((prev) => {
      const slots = Math.max(0, maxPhotos - prev.photos.length);
      if (slots === 0) {
        notify(`Max ${maxPhotos} photos allowed`);
        return prev;
      }
      return { ...prev, photos: [...prev.photos, ...incoming.slice(0, slots)] };
    });
  };

  const handleLiveCapture = (photo) => {
    const maxMap = { entry: 6, exit: 6, inspection: 10 };
    appendPhotosToTarget(cameraTarget, [photo], maxMap[cameraTarget] || 10);
    notify("Photo captured");
  };

  const addControlAuth = async (e) => {
    e.preventDefault();
    if (user?.role !== "CONTROL_ROOM") return;
    const item = {
      id: Date.now(),
      date: todayDate(),
      time: nowTime(),
      truckNo: ctrlForm.truckNo.trim().toUpperCase(),
      action: ctrlForm.action,
      allowedBy: ctrlForm.allowedBy.trim() || user.name,
      status: "Pending",
    };
    setControlQueue((prev) => [item, ...prev]);
    setCtrlForm({ truckNo: "", action: "Allow Entry", allowedBy: "" });

    const res = await pushRecord("controlAuth", item);
    if (res?.pushResult?.ok === false) {
      notify(`Saved queue for ${item.truckNo} (push warning: ${res.pushResult.error})`);
    } else {
      notify(`Authorized & notified: ${item.truckNo} (${item.action})`);
    }
  };

  const applyQueueToForm = (item) => {
    if (item.action === "Allow Entry") {
      setEntryForm((f) => ({ ...f, truckNo: item.truckNo, inTime: nowTimeShort() }));
      selectTab("truck-entry");
    } else {
      setExitForm((f) => ({ ...f, truckNo: item.truckNo, exitTime: nowTimeShort() }));
      selectTab("truck-exit");
    }
  };

  const markQueueDone = async (truckNo, action) => {
    setControlQueue((prev) =>
      prev.map((q) => (q.truckNo === truckNo && q.action === action && q.status === "Pending" ? { ...q, status: "Done" } : q))
    );
    await pushRecord("markQueueDone", { truckNo, action });
  };

  const submitEntry = async (e) => {
    e.preventDefault();
    const truckNo = entryForm.truckNo.trim().toUpperCase();
    const dieselQty = entryForm.isReefer ? Number(entryForm.reeferDieselQty || 0) : 0;
    const record = {
      id: Date.now(),
      date: todayDate(),
      inTime: formatTimeForSave(entryForm.inTime),
      truckNo,
      trailerNo: entryForm.trailerNo.trim().toUpperCase(),
      trailerRtaNo: entryForm.trailerRtaNo.trim().toUpperCase(),
      driverCode: entryForm.driverCode.trim().toUpperCase(),
      department: entryForm.department,
      isReefer: entryForm.isReefer,
      dieselType: entryForm.isReefer ? "Reefer Trailer" : entryForm.department === "DOMESTIC" ? "Domestic Truck" : "None",
      reeferDieselQty: dieselQty,
      damageRemark: entryForm.damageRemark.trim(),
      loadStatus: entryForm.loadStatus,
      sealNo: entryForm.sealNo.trim(),
      photos: entryForm.photos,
      photoLinks: "",
      officer: user.id,
    };
    setEntries((prev) => [record, ...prev]);
    await markQueueDone(truckNo, "Allow Entry");
    setEntryForm({
      inTime: nowTimeShort(),
      truckNo: "", trailerNo: "", trailerRtaNo: "", driverCode: "", department: "GCC",
      isReefer: false, reeferDieselQty: "", damageRemark: "", loadStatus: "Loaded", sealNo: "", photos: [],
    });
    notify(`Entry saved: ${truckNo}`);
    const res = await pushRecord("truckEntry", record);
    if (res?.photoLinks) {
      setEntries((prev) => prev.map((r) => (r.id === record.id ? { ...r, photoLinks: res.photoLinks } : r)));
    }
  };

  const submitExit = async (e) => {
    e.preventDefault();
    const truckNo = exitForm.truckNo.trim().toUpperCase();
    const record = {
      id: Date.now(),
      date: todayDate(),
      exitTime: formatTimeForSave(exitForm.exitTime),
      truckNo,
      trailerNo: exitForm.trailerNo.trim().toUpperCase(),
      trailerRtaNo: exitForm.trailerRtaNo.trim().toUpperCase(),
      driverCode: exitForm.driverCode.trim().toUpperCase(),
      department: exitForm.department,
      loadStatus: exitForm.loadStatus,
      sealNo: exitForm.sealNo.trim(),
      damageRemark: exitForm.damageRemark.trim(),
      photos: exitForm.photos,
      photoLinks: "",
      officer: user.id,
    };
    setExits((prev) => [record, ...prev]);
    await markQueueDone(truckNo, "Allow Exit");
    setExitForm({
      exitTime: nowTimeShort(),
      truckNo: "", trailerNo: "", trailerRtaNo: "", driverCode: "", department: "GCC",
      loadStatus: "Loaded", sealNo: "", damageRemark: "", photos: [],
    });
    notify(`Exit saved: ${truckNo}`);
    const res = await pushRecord("truckExit", record);
    if (res?.photoLinks) {
      setExits((prev) => prev.map((r) => (r.id === record.id ? { ...r, photoLinks: res.photoLinks } : r)));
    }
  };

  const submitStaffIn = async (e) => {
    e.preventDefault();
    const record = {
      id: Date.now(),
      date: todayDate(),
      vehicleNo: staffForm.vehicleNo.trim().toUpperCase(),
      staffName: staffForm.staffName.trim(),
      staffCode: "",
      inTime: formatTimeForSave(staffForm.inTime),
      outTime: "",
      remark: staffForm.remark.trim(),
      officer: user.id,
    };
    setStaffLogs((prev) => [record, ...prev]);
    setStaffForm({ inTime: nowTimeShort(), vehicleNo: "", staffName: "", remark: "" });
    notify(`Staff IN: ${record.vehicleNo}`);
    await pushRecord("staffIn", record);
  };

  const markStaffOut = async (id) => {
    const outTime = formatTimeForSave(staffOutTimes[id] || nowTimeShort());
    setStaffLogs((prev) => prev.map((s) => (s.id === id ? { ...s, outTime } : s)));
    setStaffOutTimes((prev) => {
      const next = { ...prev };
      delete next[id];
      return next;
    });
    notify("Staff OUT saved");
    await pushRecord("staffOut", { id, outTime });
  };

  const submitVisitorIn = async (e) => {
    e.preventDefault();
    const record = {
      id: Date.now(),
      date: todayDate(),
      vehicleNo: visitorForm.vehicleNo.trim().toUpperCase(),
      name: visitorForm.name.trim(),
      purpose: visitorForm.purpose.trim(),
      allowedBy: visitorForm.allowedBy.trim(),
      inTime: formatTimeForSave(visitorForm.inTime),
      exitTime: "",
      officer: user.id,
    };
    setVisitors((prev) => [record, ...prev]);
    setVisitorForm({ inTime: nowTimeShort(), vehicleNo: "", name: "", purpose: "", allowedBy: "" });
    notify(`Visitor IN: ${record.name}`);
    await pushRecord("visitorIn", record);
  };

  const markVisitorOut = async (id) => {
    const exitTime = formatTimeForSave(visitorOutTimes[id] || nowTimeShort());
    setVisitors((prev) => prev.map((v) => (v.id === id ? { ...v, exitTime } : v)));
    setVisitorOutTimes((prev) => {
      const next = { ...prev };
      delete next[id];
      return next;
    });
    notify("Visitor EXIT saved");
    await pushRecord("visitorOut", { id, exitTime });
  };

  const submitInspection = async (e) => {
    e.preventDefault();
    const record = {
      id: Date.now(),
      date: todayDate(),
      time: formatTimeForSave(inspForm.time),
      customer: inspForm.customer.trim(),
      truckNo: inspForm.truckNo.trim().toUpperCase(),
      trailerNo: inspForm.trailerNo.trim().toUpperCase(),
      status: inspForm.status,
      rejectReason: inspForm.status === "Reject" ? inspForm.rejectReason.trim() : "",
      photos: inspForm.photos,
      photoLinks: "",
      officer: user.id,
    };
    setInspections((prev) => [record, ...prev]);
    setInspForm({ time: nowTimeShort(), customer: "", truckNo: "", trailerNo: "", status: "Pass", rejectReason: "", photos: [] });
    notify(`Inspection saved (${record.status})`);
    const res = await pushRecord("inspection", record);
    if (res?.photoLinks) {
      setInspections((prev) => prev.map((i) => (i.id === record.id ? { ...i, photoLinks: res.photoLinks } : i)));
    }
  };

  const dayEntries = entries.filter((r) => normalizeDate(r.date) === dashDate);
  const dayExits = exits.filter((r) => normalizeDate(r.date) === dashDate);
  const dayStaff = staffLogs.filter((s) => normalizeDate(s.date) === dashDate);
  const dayVisitors = visitors.filter((v) => normalizeDate(v.date) === dashDate);
  const dayInsp = inspections.filter((i) => normalizeDate(i.date) === dashDate);
  const pendingQueue = controlQueue.filter((q) => q.status === "Pending");

  const dayReeferDiesel = dayEntries.reduce((sum, r) => sum + Number(r.reeferDieselQty || 0), 0);
  const dayPassCount = dayInsp.filter((i) => i.status === "Pass").length;
  const dayRejectCount = dayInsp.filter((i) => i.status === "Reject").length;

  const deptStats = DEPARTMENTS.map((dept) => ({
    dept,
    inCount: dayEntries.filter((r) => r.department === dept).length,
    outCount: dayExits.filter((r) => r.department === dept).length,
  }));

  const recentActivity = [
    ...dayEntries.map((r) => ({ id: `in-${r.id}`, time: r.inTime, type: "Entry", cls: "type-entry", ref: r.truckNo, detail: `${r.department} • ${r.loadStatus}${r.trailerNo ? ` • Tr ${r.trailerNo}` : ""}${r.trailerRtaNo ? ` • RTA ${r.trailerRtaNo}` : ""}${r.isReefer ? ` • ${r.reeferDieselQty} Gal` : ""}` })),
    ...dayExits.map((r) => ({ id: `out-${r.id}`, time: r.exitTime, type: "Exit", cls: "type-exit", ref: r.truckNo, detail: `${r.department} • ${r.loadStatus}${r.trailerNo ? ` • Tr ${r.trailerNo}` : ""}${r.trailerRtaNo ? ` • RTA ${r.trailerRtaNo}` : ""} • Seal ${r.sealNo || "-"}` })),
    ...dayStaff.map((s) => ({ id: `st-${s.id}`, time: s.inTime, type: "Staff", cls: "type-staff", ref: s.vehicleNo, detail: `${s.staffName} (${s.outTime ? `Out ${s.outTime}` : "Inside"})` })),
    ...dayVisitors.map((v) => ({ id: `vi-${v.id}`, time: v.inTime, type: "Visitor", cls: "type-visitor", ref: v.vehicleNo || v.name, detail: `${v.purpose} (${v.exitTime ? `Out ${v.exitTime}` : "Inside"})` })),
    ...dayInsp.map((i) => ({ id: `insp-${i.id}`, time: i.time, type: "Insp", cls: "type-insp", ref: i.truckNo, detail: `${i.customer} • ${i.status}` })),
  ].sort((a, b) => (b.time || "").localeCompare(a.time || "")).slice(0, 10);

  const normalizedQuery = searchQuery.trim().toUpperCase();
  const matchedEntries = normalizedQuery ? entries.filter((r) => String(r.truckNo || "").toUpperCase().includes(normalizedQuery)) : [];
  const matchedExits = normalizedQuery ? exits.filter((r) => String(r.truckNo || "").toUpperCase().includes(normalizedQuery)) : [];
  const matchedInspections = normalizedQuery ? inspections.filter((i) => String(i.truckNo || "").toUpperCase().includes(normalizedQuery)) : [];

  const cameraMeta = {
    entry: { title: "Entry Photo", max: 6, count: entryForm.photos.length },
    exit: { title: "Exit Photo", max: 6, count: exitForm.photos.length },
    inspection: { title: "Inspection Photo (Max 10)", max: 10, count: inspForm.photos.length },
  }[cameraTarget];

  return (
    <div className={`app-wrapper ${darkMode ? "dark" : ""}`}>
      {!user ? (
        <div className="login-page">
          <div className="login-card">
            <div className="brand-header">
              <div className="app-icon">🛡️</div>
              <h1>DWC Main Gate</h1>
              <p className="dept-label">Allied Transport Security Department</p>
              <p className="sub-label">{syncStatus} • Mobile Gate Control</p>
            </div>
            <form onSubmit={handleLogin}>
              <div className="form-group">
                <label>Officer / User ID</label>
                <input type="text" value={userId} onChange={(e) => setUserId(e.target.value)} required />
              </div>
              <div className="form-group">
                <label>Password</label>
                <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} required />
              </div>
              {loginError && <p className="error-text">{loginError}</p>}
              <button type="submit" className="btn-primary" disabled={authBusy}>{authBusy ? "Signing in..." : "Sign In"}</button>
            </form>
            <div className="login-footer">
              <span>{isGoogleBackendConfigured() ? "Google Sync Active" : "Local Mode"}</span>
              <button className="icon-btn" onClick={() => setDarkMode(!darkMode)}>{darkMode ? "☀️" : "🌙"}</button>
            </div>
          </div>
        </div>
      ) : (
        <div className="mobile-shell">
          <header className="app-bar no-print">
            <div className="app-bar-left">
              <div className="app-bar-logo">🛡️</div>
              <div className="app-bar-title">
                <h2>DWC Gate</h2>
                <span><i className={`dot ${syncStatus === "Synced" ? "dot-ok" : "dot-warn"}`} /> {syncStatus} • {clock.slice(0, 5)}</span>
              </div>
            </div>
            <div className="app-bar-right">
              <button className="icon-btn" onClick={() => runSync(user.role)} aria-label="Sync">🔄</button>
              <button className="icon-btn" onClick={() => setDarkMode(!darkMode)} aria-label="Theme">{darkMode ? "☀️" : "🌙"}</button>
            </div>
          </header>

          <main className="app-content">
            {activeTab === "dashboard" && (
              <>
                <div className="section-head">
                  <div>
                    <h2>Daily Status</h2>
                    <p className="muted-sm">{user.name} • {user.role}</p>
                  </div>
                  <input type="date" className="date-input-sm" value={dashDate} onChange={(e) => setDashDate(e.target.value)} />
                </div>

                {pendingQueue.length > 0 && (
                  <div className="alert-banner">
                    <div className="alert-banner-title">📡 Pending Control Approvals ({pendingQueue.length})</div>
                    <div className="chip-scroll">
                      {pendingQueue.map((q) => (
                        <button key={q.id} type="button" className="queue-chip" onClick={() => applyQueueToForm(q)}>
                          {q.truckNo} • {q.action} →
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                <div className="stats-grid">
                  <div className="stat-card"><span>Entries</span><h3>{dayEntries.length}</h3></div>
                  <div className="stat-card"><span>Exits</span><h3>{dayExits.length}</h3></div>
                  <div className="stat-card"><span>Pending</span><h3>{pendingQueue.length}</h3></div>
                  <div className="stat-card"><span>Reefer Diesel</span><h3>{dayReeferDiesel} <small>Gal</small></h3></div>
                  <div className="stat-card"><span>Staff Inside</span><h3>{staffLogs.filter((s) => !s.outTime).length}</h3></div>
                  <div className="stat-card"><span>Insp. P / R</span><h3><span className="txt-ok">{dayPassCount}</span> / <span className="txt-err">{dayRejectCount}</span></h3></div>
                </div>

                <div className="card-panel">
                  <h3>Department Movements</h3>
                  <div className="dept-grid">
                    {deptStats.map((d) => (
                      <div className="dept-card" key={d.dept}>
                        <div className="dept-name">{d.dept}</div>
                        <div className="dept-count">{d.inCount + d.outCount}</div>
                        <div className="dept-sub">IN {d.inCount} • OUT {d.outCount}</div>
                      </div>
                    ))}
                  </div>
                </div>

                <div className="card-panel">
                  <h3>Recent Activity</h3>
                  {recentActivity.length === 0 ? (
                    <p className="muted-sm">No records for {dashDate} yet.</p>
                  ) : (
                    <div className="activity-list">
                      {recentActivity.map((item) => (
                        <div className="activity-row" key={item.id}>
                          <div className="activity-left">
                            <span className={`type-pill ${item.cls}`}>{item.type}</span>
                            <div>
                              <strong>{item.ref}</strong>
                              <p className="muted-sm">{item.detail}</p>
                            </div>
                          </div>
                          <span className="mono-time">{String(item.time || "").slice(0, 5)}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </>
            )}

            {activeTab === "truck-entry" && (
              <div className="card-panel">
                <h2>Truck Entry</h2>
                {controlQueue.some((q) => q.status === "Pending" && q.action === "Allow Entry") && (
                  <div className="chip-scroll" style={{ marginBottom: "12px" }}>
                    {controlQueue.filter((q) => q.status === "Pending" && q.action === "Allow Entry").map((q) => (
                      <button key={q.id} type="button" className="queue-chip" onClick={() => applyQueueToForm(q)}>
                        📡 Fill: {q.truckNo}
                      </button>
                    ))}
                  </div>
                )}
                <form onSubmit={submitEntry} className="form-grid">
                  <div className="form-group">
                    <label>In Time (Manual / Editable)</label>
                    <input type="time" value={entryForm.inTime} onChange={(e) => setEntryForm({ ...entryForm, inTime: e.target.value })} required />
                  </div>
                  <div className="form-group"><label>Truck Number</label><input value={entryForm.truckNo} onChange={(e) => setEntryForm({ ...entryForm, truckNo: e.target.value })} placeholder="DXB-48291" required /></div>
                  <div className="form-group"><label>Trailer Number</label><input value={entryForm.trailerNo} onChange={(e) => setEntryForm({ ...entryForm, trailerNo: e.target.value })} /></div>
                  <div className="form-group"><label>Trailer RTA No</label><input value={entryForm.trailerRtaNo} onChange={(e) => setEntryForm({ ...entryForm, trailerRtaNo: e.target.value })} placeholder="RTA-TR-55412" /></div>
                  <div className="form-group"><label>Driver Code</label><input value={entryForm.driverCode} onChange={(e) => setEntryForm({ ...entryForm, driverCode: e.target.value })} required /></div>
                  <div className="form-group"><label>Department</label><select value={entryForm.department} onChange={(e) => setEntryForm({ ...entryForm, department: e.target.value })}>{DEPARTMENTS.map((d) => <option key={d} value={d}>{d}</option>)}</select></div>
                  <div className="form-group"><label>Load Status</label><select value={entryForm.loadStatus} onChange={(e) => setEntryForm({ ...entryForm, loadStatus: e.target.value })}><option value="Loaded">Loaded</option><option value="Empty">Empty</option></select></div>
                  <div className="form-group"><label>Seal Number</label><input value={entryForm.sealNo} onChange={(e) => setEntryForm({ ...entryForm, sealNo: e.target.value })} /></div>
                  <div className="form-group form-group-full">
                    <label className="switch-row">
                      <input type="checkbox" checked={entryForm.isReefer} onChange={(e) => setEntryForm({ ...entryForm, isReefer: e.target.checked })} />
                      <span>Trailer is Reefer (Gallons)</span>
                    </label>
                  </div>
                  {entryForm.isReefer && (
                    <div className="form-group form-group-full">
                      <label>Reefer Diesel Quantity (Gallons)</label>
                      <input type="number" min="0" step="0.1" value={entryForm.reeferDieselQty} onChange={(e) => setEntryForm({ ...entryForm, reeferDieselQty: e.target.value })} placeholder="e.g. 25" required />
                    </div>
                  )}
                  <div className="form-group form-group-full"><label>Damage / Remark</label><textarea rows="2" value={entryForm.damageRemark} onChange={(e) => setEntryForm({ ...entryForm, damageRemark: e.target.value })} /></div>
                  <PhotoField label="Photos" photos={entryForm.photos} maxPhotos={6} onOpenCamera={() => setCameraTarget("entry")} onAddPhotos={async (files) => appendPhotosToTarget("entry", await readFilesCompressed(files, 6 - entryForm.photos.length), 6)} onRemovePhoto={(idx) => setEntryForm((f) => ({ ...f, photos: f.photos.filter((_, i) => i !== idx) }))} />
                  <div className="form-group form-group-full"><button type="submit" className="btn-primary">Save Truck Entry</button></div>
                </form>
              </div>
            )}

            {activeTab === "truck-exit" && (
              <div className="card-panel">
                <h2>Truck Exit</h2>
                <form onSubmit={submitExit} className="form-grid">
                  <div className="form-group">
                    <label>Exit Time (Manual / Editable)</label>
                    <input type="time" value={exitForm.exitTime} onChange={(e) => setExitForm({ ...exitForm, exitTime: e.target.value })} required />
                  </div>
                  <div className="form-group"><label>Truck Number</label><input value={exitForm.truckNo} onChange={(e) => setExitForm({ ...exitForm, truckNo: e.target.value })} placeholder="DXB-48291" required /></div>
                  <div className="form-group"><label>Trailer Number</label><input value={exitForm.trailerNo} onChange={(e) => setExitForm({ ...exitForm, trailerNo: e.target.value })} /></div>
                  <div className="form-group"><label>Trailer RTA No</label><input value={exitForm.trailerRtaNo} onChange={(e) => setExitForm({ ...exitForm, trailerRtaNo: e.target.value })} placeholder="RTA-TR-55412" /></div>
                  <div className="form-group"><label>Driver Code</label><input value={exitForm.driverCode} onChange={(e) => setExitForm({ ...exitForm, driverCode: e.target.value })} required /></div>
                  <div className="form-group"><label>Department</label><select value={exitForm.department} onChange={(e) => setExitForm({ ...exitForm, department: e.target.value })}>{DEPARTMENTS.map((d) => <option key={d} value={d}>{d}</option>)}</select></div>
                  <div className="form-group"><label>Load Status</label><select value={exitForm.loadStatus} onChange={(e) => setExitForm({ ...exitForm, loadStatus: e.target.value })}><option value="Loaded">Loaded</option><option value="Empty">Empty</option></select></div>
                  <div className="form-group"><label>Seal Number</label><input value={exitForm.sealNo} onChange={(e) => setExitForm({ ...exitForm, sealNo: e.target.value })} /></div>
                  <div className="form-group form-group-full"><label>Damage / Remark</label><textarea rows="2" value={exitForm.damageRemark} onChange={(e) => setExitForm({ ...exitForm, damageRemark: e.target.value })} /></div>
                  <PhotoField label="Seal & Temp Photos" photos={exitForm.photos} maxPhotos={6} onOpenCamera={() => setCameraTarget("exit")} onAddPhotos={async (files) => appendPhotosToTarget("exit", await readFilesCompressed(files, 6 - exitForm.photos.length), 6)} onRemovePhoto={(idx) => setExitForm((f) => ({ ...f, photos: f.photos.filter((_, i) => i !== idx) }))} />
                  <div className="form-group form-group-full"><button type="submit" className="btn-primary">Save Truck Exit</button></div>
                </form>
              </div>
            )}

            {activeTab === "control-room" && (
              <div className="card-panel">
                <h2>Control Room Auth</h2>
                {user.role === "CONTROL_ROOM" ? (
                  <form onSubmit={addControlAuth} className="form-grid" style={{ marginBottom: "16px" }}>
                    <div className="form-group"><label>Truck No</label><input value={ctrlForm.truckNo} onChange={(e) => setCtrlForm({ ...ctrlForm, truckNo: e.target.value })} placeholder="DXB-48291" required /></div>
                    <div className="form-group"><label>Permission</label><select value={ctrlForm.action} onChange={(e) => setCtrlForm({ ...ctrlForm, action: e.target.value })}><option value="Allow Entry">Allow Entry</option><option value="Allow Exit">Allow Exit</option></select></div>
                    <div className="form-group form-group-full"><label>Authorized By</label><input value={ctrlForm.allowedBy} onChange={(e) => setCtrlForm({ ...ctrlForm, allowedBy: e.target.value })} placeholder="Operator Name" /></div>
                    <div className="form-group form-group-full"><button type="submit" className="btn-primary">Send Approval to Gate</button></div>
                  </form>
                ) : (
                  <p className="muted-sm" style={{ marginBottom: "12px" }}>Tap a pending truck to auto-fill Entry or Exit.</p>
                )}

                <div className="record-card-list">
                  {controlQueue.map((q) => (
                    <div className="record-card" key={q.id}>
                      <div className="record-card-top">
                        <strong>{q.truckNo}</strong>
                        <span className={`badge ${q.status === "Done" ? "badge-done" : "badge-pending"}`}>{q.status}</span>
                      </div>
                      <p className="muted-sm">{q.action} • {q.time} • By {q.allowedBy}</p>
                      {q.status === "Pending" && (
                        <button className="btn-success btn-block" onClick={() => applyQueueToForm(q)}>Use in Form</button>
                      )}
                    </div>
                  ))}
                </div>

                {user.role === "CONTROL_ROOM" && (
                  <BroadcastAlert user={{ id: user.id, password: sessionPassword }} />
                )}
              </div>
            )}

            {activeTab === "staff" && (
              <div className="card-panel">
                <h2>Staff Vehicles</h2>
                <form onSubmit={submitStaffIn} className="form-grid" style={{ marginBottom: "16px" }}>
                  <div className="form-group">
                    <label>In Time (Manual)</label>
                    <input type="time" value={staffForm.inTime} onChange={(e) => setStaffForm({ ...staffForm, inTime: e.target.value })} required />
                  </div>
                  <div className="form-group"><label>Vehicle Number</label><input value={staffForm.vehicleNo} onChange={(e) => setStaffForm({ ...staffForm, vehicleNo: e.target.value })} required /></div>
                  <div className="form-group form-group-full"><label>Staff Name</label><input value={staffForm.staffName} onChange={(e) => setStaffForm({ ...staffForm, staffName: e.target.value })} required /></div>
                  <div className="form-group form-group-full"><label>Remark</label><input value={staffForm.remark} onChange={(e) => setStaffForm({ ...staffForm, remark: e.target.value })} /></div>
                  <div className="form-group form-group-full"><button type="submit" className="btn-primary">Log Staff IN</button></div>
                </form>

                <div className="record-card-list">
                  {staffLogs.map((s) => (
                    <div className="record-card" key={s.id}>
                      <div className="record-card-top">
                        <strong>{s.vehicleNo}</strong>
                        <span className={`badge ${s.outTime ? "badge-done" : "badge-pending"}`}>{s.outTime ? `OUT ${s.outTime}` : "INSIDE"}</span>
                      </div>
                      <p className="muted-sm">{s.staffName} • IN {s.inTime}{s.remark ? ` • ${s.remark}` : ""}</p>
                      {!s.outTime && (
                        <div className="inline-out-row">
                          <input
                            type="time"
                            value={staffOutTimes[s.id] ?? nowTimeShort()}
                            onChange={(e) => setStaffOutTimes((p) => ({ ...p, [s.id]: e.target.value }))}
                          />
                          <button className="btn-success" onClick={() => markStaffOut(s.id)}>Mark OUT</button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {activeTab === "visitors" && (
              <div className="card-panel">
                <h2>Visitors Log</h2>
                <form onSubmit={submitVisitorIn} className="form-grid" style={{ marginBottom: "16px" }}>
                  <div className="form-group">
                    <label>In Time (Manual)</label>
                    <input type="time" value={visitorForm.inTime} onChange={(e) => setVisitorForm({ ...visitorForm, inTime: e.target.value })} required />
                  </div>
                  <div className="form-group"><label>Vehicle No</label><input value={visitorForm.vehicleNo} onChange={(e) => setVisitorForm({ ...visitorForm, vehicleNo: e.target.value })} /></div>
                  <div className="form-group form-group-full"><label>Visitor Name</label><input value={visitorForm.name} onChange={(e) => setVisitorForm({ ...visitorForm, name: e.target.value })} required /></div>
                  <div className="form-group"><label>Purpose</label><input value={visitorForm.purpose} onChange={(e) => setVisitorForm({ ...visitorForm, purpose: e.target.value })} required /></div>
                  <div className="form-group"><label>Allowed By</label><input value={visitorForm.allowedBy} onChange={(e) => setVisitorForm({ ...visitorForm, allowedBy: e.target.value })} required /></div>
                  <div className="form-group form-group-full"><button type="submit" className="btn-primary">Log Visitor IN</button></div>
                </form>

                <div className="record-card-list">
                  {visitors.map((v) => (
                    <div className="record-card" key={v.id}>
                      <div className="record-card-top">
                        <strong>{v.name}</strong>
                        <span className={`badge ${v.exitTime ? "badge-done" : "badge-pending"}`}>{v.exitTime ? `OUT ${v.exitTime}` : "INSIDE"}</span>
                      </div>
                      <p className="muted-sm">{v.vehicleNo || "Walk-in"} • {v.purpose} • IN {v.inTime} • By {v.allowedBy}</p>
                      {!v.exitTime && (
                        <div className="inline-out-row">
                          <input
                            type="time"
                            value={visitorOutTimes[v.id] ?? nowTimeShort()}
                            onChange={(e) => setVisitorOutTimes((p) => ({ ...p, [v.id]: e.target.value }))}
                          />
                          <button className="btn-success" onClick={() => markVisitorOut(v.id)}>Mark EXIT</button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {activeTab === "inspection" && (
              <div className="card-panel">
                <h2>Daily Inspection</h2>
                <form onSubmit={submitInspection} className="form-grid">
                  <div className="form-group">
                    <label>Time (Manual)</label>
                    <input type="time" value={inspForm.time} onChange={(e) => setInspForm({ ...inspForm, time: e.target.value })} required />
                  </div>
                  <div className="form-group"><label>Customer</label><input value={inspForm.customer} onChange={(e) => setInspForm({ ...inspForm, customer: e.target.value })} required /></div>
                  <div className="form-group"><label>Truck No</label><input value={inspForm.truckNo} onChange={(e) => setInspForm({ ...inspForm, truckNo: e.target.value })} required /></div>
                  <div className="form-group"><label>Trailer No</label><input value={inspForm.trailerNo} onChange={(e) => setInspForm({ ...inspForm, trailerNo: e.target.value })} /></div>
                  <div className="form-group form-group-full"><label>Status</label><select value={inspForm.status} onChange={(e) => setInspForm({ ...inspForm, status: e.target.value })}><option value="Pass">Pass</option><option value="Reject">Rejected</option></select></div>
                  {inspForm.status === "Reject" && (
                    <div className="form-group form-group-full"><label>Reject Reason</label><input value={inspForm.rejectReason} onChange={(e) => setInspForm({ ...inspForm, rejectReason: e.target.value })} required /></div>
                  )}
                  <PhotoField label="Inspection Photos" photos={inspForm.photos} maxPhotos={10} onOpenCamera={() => setCameraTarget("inspection")} onAddPhotos={async (files) => appendPhotosToTarget("inspection", await readFilesCompressed(files, 10 - inspForm.photos.length), 10)} onRemovePhoto={(idx) => setInspForm((f) => ({ ...f, photos: f.photos.filter((_, i) => i !== idx) }))} />
                  <div className="form-group form-group-full"><button type="submit" className="btn-primary">Save Inspection</button></div>
                </form>
              </div>
            )}

            {user.role === "CONTROL_ROOM" && activeTab === "search" && (
              <div className="card-panel">
                <h2>Truck Search</h2>
                <div className="search-bar">
                  <input value={searchQuery} onChange={(e) => setSearchQuery(e.target.value)} placeholder="Truck No (e.g. DXB-48291)" />
                  {searchQuery && <button type="button" className="btn-secondary" onClick={() => setSearchQuery("")}>Clear</button>}
                </div>
                {!normalizedQuery ? (
                  <p className="muted-sm">Enter a truck number to view history.</p>
                ) : (
                  <div className="record-card-list">
                    <h4>Entries ({matchedEntries.length})</h4>
                    {matchedEntries.map((r) => (
                      <div className="record-card" key={r.id}>
                        <strong>{r.date} @ {r.inTime}</strong>
                        <p className="muted-sm">{r.department} • {r.loadStatus}{r.trailerNo ? ` • Trailer ${r.trailerNo}` : ""}{r.trailerRtaNo ? ` • RTA ${r.trailerRtaNo}` : ""} • Driver {r.driverCode} • {r.reeferDieselQty} Gal</p>
                      </div>
                    ))}
                    <h4>Exits ({matchedExits.length})</h4>
                    {matchedExits.map((r) => (
                      <div className="record-card" key={r.id}>
                        <strong>{r.date} @ {r.exitTime}</strong>
                        <p className="muted-sm">{r.department} • {r.loadStatus}{r.trailerNo ? ` • Trailer ${r.trailerNo}` : ""}{r.trailerRtaNo ? ` • RTA ${r.trailerRtaNo}` : ""} • Seal {r.sealNo || "-"}</p>
                      </div>
                    ))}
                    <h4>Inspections ({matchedInspections.length})</h4>
                    {matchedInspections.map((i) => (
                      <div className="record-card" key={i.id}>
                        <div className="record-card-top">
                          <strong>{i.date} @ {i.time}</strong>
                          <span className={`badge ${i.status === "Pass" ? "badge-pass" : "badge-reject"}`}>
                            {i.status === "Reject" ? "Rejected" : i.status}
                          </span>
                        </div>
                        <p className="muted-sm">{i.customer}{i.trailerNo ? ` • Trailer ${i.trailerNo}` : ""}{i.rejectReason ? ` • Reason: ${i.rejectReason}` : ""}</p>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {user.role === "CONTROL_ROOM" && activeTab === "reports" && (() => {
              const REPORT_META = {
                entry: { title: "Truck Entry Report", short: "Truck_Entry_Report" },
                exit: { title: "Truck Exit Report", short: "Truck_Exit_Report" },
                staff: { title: "Staff Vehicle Report", short: "Staff_Vehicle_Report" },
                visitor: { title: "Visitor Log Report", short: "Visitor_Log_Report" },
                "reefer-diesel": { title: "Reefer Diesel Report", short: "Reefer_Diesel_Report" },
                "domestic-diesel": { title: "Domestic Diesel Report", short: "Domestic_Diesel_Report" },
                inspection: { title: "Daily Inspection Report", short: "Daily_Inspection_Report" },
              };
              const meta = REPORT_META[reportType] || { title: "Daily Gate Report", short: "Gate_Report" };
              const deptName = "Allied Transport Security Department";

              const dayEntriesR = entries.filter((r) => normalizeDate(r.date) === reportDate);
              const dayExitsR = exits.filter((r) => normalizeDate(r.date) === reportDate);
              const dayStaffR = staffLogs.filter((s) => normalizeDate(s.date) === reportDate);
              const dayVisitorsR = visitors.filter((v) => normalizeDate(v.date) === reportDate);
              const dayReeferR = dayEntriesR.filter(
                (r) => r.isReefer || r.dieselType === "Reefer Trailer" || Number(r.reeferDieselQty) > 0
              );
              const dayDomesticR = dayEntriesR.filter((r) => r.department === "DOMESTIC");
              const inspQuery = inspSearchTruck.trim().toUpperCase();
              const dayInspR = inspections.filter((i) =>
                inspQuery ? String(i.truckNo || "").toUpperCase().includes(inspQuery) : normalizeDate(i.date) === reportDate
              );
              const totalReeferGal = dayReeferR.reduce((sum, r) => sum + Number(r.reeferDieselQty || 0), 0);

              const activeCount = {
                entry: dayEntriesR.length,
                exit: dayExitsR.length,
                staff: dayStaffR.length,
                visitor: dayVisitorsR.length,
                "reefer-diesel": dayReeferR.length,
                "domestic-diesel": dayDomesticR.length,
                inspection: dayInspR.length,
              }[reportType] ?? 0;

              const filterTag = inspQuery && reportType === "inspection" ? inspQuery : reportDate;
              const tag = `${meta.short}_${filterTag}`;

              const handleDownloadCsv = () => {
                let headers = [];
                let rows = [];

                if (reportType === "entry") {
                  headers = ["Date", "InTime", "TruckNo", "TrailerNo", "TrailerRtaNo", "DriverCode", "Dept", "LoadStatus", "SealNo", "ReeferDieselGal", "DamageRemark", "Officer"];
                  rows = dayEntriesR.map((r) => [r.date, r.inTime, r.truckNo, r.trailerNo || "-", r.trailerRtaNo || "-", r.driverCode, r.department, r.loadStatus, r.sealNo, r.reeferDieselQty, r.damageRemark, r.officer]);
                } else if (reportType === "exit") {
                  headers = ["Date", "ExitTime", "TruckNo", "TrailerNo", "TrailerRtaNo", "DriverCode", "Dept", "LoadStatus", "SealNo", "DamageRemark", "Officer"];
                  rows = dayExitsR.map((r) => [r.date, r.exitTime, r.truckNo, r.trailerNo || "-", r.trailerRtaNo || "-", r.driverCode, r.department, r.loadStatus, r.sealNo, r.damageRemark, r.officer]);
                } else if (reportType === "staff") {
                  headers = ["Date", "VehicleNo", "StaffName", "InTime", "OutTime", "Remark"];
                  rows = dayStaffR.map((s) => [s.date, s.vehicleNo, s.staffName, s.inTime, s.outTime || "Inside", s.remark]);
                } else if (reportType === "visitor") {
                  headers = ["Date", "VehicleNo", "Name", "Purpose", "AllowedBy", "InTime", "ExitTime"];
                  rows = dayVisitorsR.map((v) => [v.date, v.vehicleNo, v.name, v.purpose, v.allowedBy, v.inTime, v.exitTime || "Inside"]);
                } else if (reportType === "reefer-diesel") {
                  headers = ["Date", "InTime", "TruckNo", "TrailerNo", "TrailerRtaNo", "Dept", "DieselQtyGal"];
                  rows = dayReeferR.map((r) => [r.date, r.inTime, r.truckNo, r.trailerNo || "-", r.trailerRtaNo || "-", r.department, r.reeferDieselQty]);
                } else if (reportType === "domestic-diesel") {
                  headers = ["Date", "InTime", "TruckNo", "DriverCode", "LoadStatus", "DieselType"];
                  rows = dayDomesticR.map((r) => [r.date, r.inTime, r.truckNo, r.driverCode, r.loadStatus, r.dieselType || "Domestic Truck"]);
                } else if (reportType === "inspection") {
                  headers = ["Date", "Time", "Customer", "TruckNo", "TrailerNo", "Status", "Reason", "PhotoLinks"];
                  rows = dayInspR.map((i) => [i.date, i.time, i.customer, i.truckNo, i.trailerNo || "-", i.status === "Reject" ? "Rejected" : i.status, i.rejectReason || "-", i.photoLinks]);
                }

                downloadReportCsv(
                  tag,
                  ["Report"],
                  [
                    [deptName],
                    [meta.title],
                    ["Report Date", reportDate, "Generated At", `${todayDate()} ${nowTimeShort()}`, "Records", activeCount],
                    [],
                    headers,
                    ...rows,
                  ],
                  notify
                );
              };

              return (
                <div className="card-panel" ref={reportExportRef}>
                  <div className="section-head no-print">
                    <h2>Daily Reports</h2>
                    <input type="date" className="date-input-sm" value={reportDate} onChange={(e) => setReportDate(e.target.value)} />
                  </div>
                  <div className="chip-scroll no-print" style={{ marginBottom: "12px" }}>
                    {REPORT_TYPES.map((rt) => (
                      <button key={rt.id} type="button" className={`report-tab-btn ${reportType === rt.id ? "active" : ""}`} onClick={() => setReportType(rt.id)}>
                        {rt.label}
                      </button>
                    ))}
                  </div>
                  {reportType === "inspection" && (
                    <input type="text" className="no-print" style={{ marginBottom: "10px" }} placeholder="Search Truck No" value={inspSearchTruck} onChange={(e) => setInspSearchTruck(e.target.value)} />
                  )}
                  <div className="report-actions no-print">
                    <button type="button" className="btn-secondary" onClick={handleDownloadCsv}>📥 CSV</button>
                    <button
                      type="button"
                      className="btn-primary"
                      onClick={() =>
                        exportReportPdfOrPrint({
                          filename: tag,
                          title: meta.title,
                          containerEl: reportExportRef.current,
                          onNotify: notify,
                        })
                      }
                    >
                      🖨️ PDF
                    </button>
                  </div>
                  <label className="switch-row no-print" style={{ margin: "8px 0 12px" }}>
                    <input type="checkbox" checked={includePhotosInPdf} onChange={(e) => setIncludePhotosInPdf(e.target.checked)} />
                    <span>Include photos in PDF</span>
                  </label>

                  <div className="report-doc-header">
                    <div className="report-dept-kicker">{deptName}</div>
                    <h3 className="report-doc-title">{meta.title}</h3>
                    <div className="report-doc-meta">
                      <span>Date: <b>{reportDate}</b></span>
                      <span>Records: <b>{activeCount}</b></span>
                      {reportType === "reefer-diesel" && <span>Total: <b>{totalReeferGal} Gal</b></span>}
                    </div>
                  </div>

                  <div className="table-wrap">
                    {reportType === "entry" && (
                      <table className="data-table">
                        <thead><tr><th>Time</th><th>Truck</th><th>Trailer</th><th>RTA No</th><th>Driver</th><th>Dept</th><th>Load</th><th>Gal</th></tr></thead>
                        <tbody>
                          {dayEntriesR.map((r) => (
                            <tr key={r.id}>
                              <td>{r.inTime}</td>
                              <td><b>{r.truckNo}</b></td>
                              <td>{r.trailerNo || "-"}</td>
                              <td>{r.trailerRtaNo || "-"}</td>
                              <td>{r.driverCode}</td>
                              <td>{r.department}</td>
                              <td>{r.loadStatus}</td>
                              <td>{r.reeferDieselQty}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    )}
                    {reportType === "exit" && (
                      <table className="data-table">
                        <thead><tr><th>Time</th><th>Truck</th><th>Trailer</th><th>RTA No</th><th>Driver</th><th>Dept</th><th>Seal</th></tr></thead>
                        <tbody>
                          {dayExitsR.map((r) => (
                            <tr key={r.id}>
                              <td>{r.exitTime}</td>
                              <td><b>{r.truckNo}</b></td>
                              <td>{r.trailerNo || "-"}</td>
                              <td>{r.trailerRtaNo || "-"}</td>
                              <td>{r.driverCode}</td>
                              <td>{r.department}</td>
                              <td>{r.sealNo || "-"}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    )}
                    {reportType === "staff" && (
                      <table className="data-table">
                        <thead><tr><th>Vehicle</th><th>Name</th><th>In</th><th>Out</th></tr></thead>
                        <tbody>
                          {dayStaffR.map((s) => (
                            <tr key={s.id}><td><b>{s.vehicleNo}</b></td><td>{s.staffName}</td><td>{s.inTime}</td><td>{s.outTime || "Inside"}</td></tr>
                          ))}
                        </tbody>
                      </table>
                    )}
                    {reportType === "visitor" && (
                      <table className="data-table">
                        <thead><tr><th>Name</th><th>Purpose</th><th>In</th><th>Out</th></tr></thead>
                        <tbody>
                          {dayVisitorsR.map((v) => (
                            <tr key={v.id}><td><b>{v.name}</b></td><td>{v.purpose}</td><td>{v.inTime}</td><td>{v.exitTime || "Inside"}</td></tr>
                          ))}
                        </tbody>
                      </table>
                    )}
                    {reportType === "reefer-diesel" && (
                      <table className="data-table">
                        <thead><tr><th>Time</th><th>Truck</th><th>Trailer</th><th>RTA No</th><th>Dept</th><th>Diesel (Gal)</th></tr></thead>
                        <tbody>
                          {dayReeferR.map((r) => (
                            <tr key={r.id}>
                              <td>{r.inTime}</td>
                              <td><b>{r.truckNo}</b></td>
                              <td>{r.trailerNo || "-"}</td>
                              <td>{r.trailerRtaNo || "-"}</td>
                              <td>{r.department}</td>
                              <td><b>{r.reeferDieselQty} Gal</b></td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    )}
                    {reportType === "domestic-diesel" && (
                      <table className="data-table">
                        <thead><tr><th>Time</th><th>Truck</th><th>Driver</th><th>Load</th></tr></thead>
                        <tbody>
                          {dayDomesticR.map((r) => (
                            <tr key={r.id}><td>{r.inTime}</td><td><b>{r.truckNo}</b></td><td>{r.driverCode}</td><td>{r.loadStatus}</td></tr>
                          ))}
                        </tbody>
                      </table>
                    )}
                    {reportType === "inspection" && (
                      <table className="data-table">
                        <thead><tr><th>Date</th><th>Truck</th><th>Trailer</th><th>Customer</th><th>Status</th><th>Reason</th></tr></thead>
                        <tbody>
                          {dayInspR.map((i) => (
                            <tr key={i.id}>
                              <td>{i.date}</td>
                              <td><b>{i.truckNo}</b></td>
                              <td>{i.trailerNo || "-"}</td>
                              <td>{i.customer}</td>
                              <td>{i.status === "Reject" ? "Rejected" : i.status}</td>
                              <td>{i.rejectReason || "-"}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    )}
                  </div>

                  {includePhotosInPdf && ["entry", "exit", "inspection"].includes(reportType) && (
                    <div className="pdf-photo-section">
                      {(reportType === "entry" ? dayEntriesR : reportType === "exit" ? dayExitsR : dayInspR).map((rec) => {
                        const media = getRecordPhotos(rec);
                        const isInsp = reportType === "inspection";
                        const statusLabel = rec.status === "Reject" ? "Rejected" : rec.status || "Pass";
                        const reasonText = rec.rejectReason?.trim() || (rec.status === "Pass" ? "No rejection reason" : "-");

                        if (!isInsp && media.length === 0) return null;

                        return (
                          <div className="pdf-record-card" key={`pdf-${rec.id}`}>
                            <div className="pdf-record-meta">
                              <div>
                                <strong>{rec.truckNo}</strong> • {rec.date}
                                {rec.trailerNo && <span> • Trailer: <b>{rec.trailerNo}</b></span>}
                                {!isInsp && rec.trailerRtaNo && <span> • RTA: <b>{rec.trailerRtaNo}</b></span>}
                                {isInsp && <span> • Customer: <b>{rec.customer || "-"}</b></span>}
                              </div>
                              {isInsp && (
                                <span className={`badge ${rec.status === "Reject" ? "badge-reject" : "badge-pass"}`}>
                                  {statusLabel}
                                </span>
                              )}
                            </div>

                            {media.length > 0 && (
                              <div className={`pdf-photo-grid ${isInsp ? "collage-grid" : ""}`}>
                                {media.map((m, idx) => (
                                  <div key={`${rec.id}-p-${idx}`} className="pdf-photo-item">
                                    <img
                                      src={m.src}
                                      alt={m.label}
                                      className="pdf-photo-img"
                                      loading="lazy"
                                      onError={(e) => {
                                        e.currentTarget.style.display = "none";
                                      }}
                                    />
                                  </div>
                                ))}
                              </div>
                            )}

                            {isInsp && (
                              <div className="pdf-reason-footer">
                                <strong>Reason:</strong> {reasonText}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })()}
          </main>

          {moreSheetOpen && (
            <div className="sheet-backdrop no-print" onClick={() => setMoreSheetOpen(false)}>
              <div className="bottom-sheet" onClick={(e) => e.stopPropagation()}>
                <div className="sheet-handle" />
                <div className="sheet-user-row">
                  <div>
                    <strong>{user.name}</strong>
                    <p className="muted-sm">{user.id} • {user.role}</p>
                  </div>
                  <button className="btn-danger-sm" onClick={handleLogout}>Logout</button>
                </div>
                <div className="sheet-grid">
                  {secondaryTabs.map((item) => (
                    <button key={item.id} className={`sheet-tile ${activeTab === item.id ? "active" : ""}`} onClick={() => selectTab(item.id)}>
                      <span className="sheet-icon">{item.icon}</span>
                      <span>{item.label}</span>
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}

          <nav className="bottom-nav no-print">
            {primaryTabs.map((item) => (
              <button
                key={item.id}
                className={`bottom-nav-item ${activeTab === item.id ? "active" : ""}`}
                onClick={() => selectTab(item.id)}
              >
                <span className="nav-icon">{item.icon}</span>
                <span className="nav-text">{item.label}</span>
              </button>
            ))}
            <button
              className={`bottom-nav-item ${moreSheetOpen || isSecondaryActive ? "active" : ""}`}
              onClick={() => setMoreSheetOpen((o) => !o)}
            >
              <span className="nav-icon">☰</span>
              <span className="nav-text">More</span>
            </button>
          </nav>
        </div>
      )}

      <LiveCameraModal
        open={Boolean(cameraTarget && cameraMeta)}
        title={cameraMeta?.title}
        maxPhotos={cameraMeta?.max || 10}
        currentCount={cameraMeta?.count || 0}
        onCapture={handleLiveCapture}
        onClose={() => setCameraTarget(null)}
        onError={notify}
      />
      {toast && <div className="toast-msg">{toast}</div>}
    </div>
  );
}
