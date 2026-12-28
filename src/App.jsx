import { useState, useEffect, useRef, useCallback } from "react";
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
  { id: "dashboard", label: "Daily Status", icon: "📊", group: "main" },
  { id: "control-room", label: "Control Room Auth", icon: "📡", group: "main" },
  { id: "truck-entry", label: "Truck Entry", icon: "🚚", group: "ops" },
  { id: "truck-exit", label: "Truck Exit", icon: "↗️", group: "ops" },
  { id: "staff", label: "Staff Vehicles", icon: "🚗", group: "ops" },
  { id: "visitors", label: "Visitors", icon: "👤", group: "ops" },
  { id: "inspection", label: "Daily Inspection", icon: "📋", group: "ops" },
  { id: "search", label: "Truck Search", icon: "🔍", group: "records" },
  { id: "reports", label: "Daily Reports", icon: "📄", group: "records" },
];

// GATE = gate operations only; CONTROL_ROOM = full access
const ROLE_TABS = {
  GATE: ["dashboard", "control-room", "truck-entry", "truck-exit", "staff", "visitors", "inspection"],
  CONTROL_ROOM: NAV_ITEMS.map((item) => item.id),
};

const DEPARTMENTS = ["GCC", "DOMESTIC", "EKSC", "CAR"];

const REPORT_TYPES = [
  { id: "entry", label: "Entry Report" },
  { id: "exit", label: "Exit Report" },
  { id: "staff", label: "Staff Vehicles Report" },
  { id: "visitor", label: "Visitor Report" },
  { id: "reefer-diesel", label: "Reefer Diesel Report" },
  { id: "domestic-diesel", label: "Domestic Truck Diesel Report" },
  { id: "inspection", label: "Daily Inspection Report" },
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
const todayDate = () => new Date().toISOString().slice(0, 10);

const parsePhotoLinks = (links) =>
  String(links || "")
    .split("|")
    .map((u) => u.trim())
    .filter(Boolean);

const getDriveThumbnailUrl = (url) => {
  const match =
    String(url || "").match(/\/d\/([a-zA-Z0-9_-]+)/) ||
    String(url || "").match(/[?&]id=([a-zA-Z0-9_-]+)/);
  return match ? `https://drive.google.com/thumbnail?id=${match[1]}&sz=w600` : url;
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

const downloadReportCsv = (filename, headers, rows) => {
  const escape = (val) => `"${String(val ?? "").replace(/"/g, '""')}"`;
  const csv = [headers.map(escape).join(","), ...rows.map((r) => r.map(escape).join(","))].join("\n");
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${filename}.csv`;
  a.click();
  URL.revokeObjectURL(url);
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
          video: { facingMode: { ideal: mode }, width: { ideal: 1280 }, height: { ideal: 720 } },
          audio: false,
        });
        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play();
        }
      } catch {
        const msg = "Camera permission denied or unavailable. Check HTTPS/permissions.";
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
    startCamera(facingMode);
    return () => stopStream();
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
    <div className="camera-backdrop" role="dialog" aria-modal="true">
      <div className="camera-modal">
        <div className="camera-header">
          <div>
            <h3>{title || "Live Gate Camera"}</h3>
            <p style={{ fontSize: "12px", color: "var(--text-secondary)" }}>Captured: {currentCount} / {maxPhotos}</p>
          </div>
          <button type="button" className="btn-danger-sm" onClick={onClose}>Close</button>
        </div>
        <div className="camera-video-wrap"><video ref={videoRef} playsInline muted autoPlay /></div>
        {cameraError && <p className="error-text" style={{ marginTop: "10px" }}>{cameraError}</p>}
        <div className="camera-actions">
          <button type="button" className="btn-primary" disabled={busy || remaining <= 0 || Boolean(cameraError)} onClick={handleSnap}>
            {busy ? "Saving..." : `📸 Capture Photo (${remaining} left)`}
          </button>
          <button type="button" className="btn-secondary" onClick={() => setFacingMode((m) => (m === "environment" ? "user" : "environment"))}>
            🔄 {facingMode === "environment" ? "Front Cam" : "Back Cam"}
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
      <div style={{ display: "flex", flexWrap: "wrap", gap: "10px", alignItems: "center" }}>
        <button type="button" className="btn-secondary" disabled={photos.length >= maxPhotos} onClick={onOpenCamera}>📷 Take Live Photo</button>
        <input
          type="file"
          accept="image/*"
          capture="environment"
          multiple
          disabled={photos.length >= maxPhotos}
          onChange={(e) => {
            onAddPhotos(e.target.files);
            e.target.value = "";
          }}
        />
      </div>
      <div className="photo-preview-grid">
        {photos.map((p, idx) => (
          <div className="photo-thumb" key={`${p.name}-${idx}`}>
            <img src={p.dataUrl} alt={p.name} />
            <button type="button" onClick={() => onRemovePhoto(idx)}>×</button>
          </div>
        ))}
      </div>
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
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [clock, setClock] = useState(nowTime());
  const [toast, setToast] = useState("");
  const [cameraTarget, setCameraTarget] = useState(null);
  const [dashDate, setDashDate] = useState(todayDate());
  const [syncStatus, setSyncStatus] = useState(isGoogleBackendConfigured() ? "Google Connected" : "Local Mode");

  const [searchQuery, setSearchQuery] = useState("");
  const [reportType, setReportType] = useState("entry");
  const [reportDate, setReportDate] = useState(todayDate());
  const [inspSearchTruck, setInspSearchTruck] = useState("");
  const [includePhotosInPdf, setIncludePhotosInPdf] = useState(true);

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
    truckNo: "", trailerNo: "", trailerRtaNo: "", driverCode: "", department: "GCC",
    isReefer: false, reeferDieselQty: "", damageRemark: "", loadStatus: "Loaded", sealNo: "", photos: [],
  });
  const [exitForm, setExitForm] = useState({
    truckNo: "", trailerNo: "", trailerRtaNo: "", driverCode: "", department: "GCC",
    loadStatus: "Loaded", sealNo: "", damageRemark: "", photos: [],
  });
  const [staffForm, setStaffForm] = useState({ vehicleNo: "", staffName: "", staffCode: "", remark: "" });
  const [visitorForm, setVisitorForm] = useState({ vehicleNo: "", name: "", purpose: "", allowedBy: "" });
  const [inspForm, setInspForm] = useState({
    customer: "", truckNo: "", trailerNo: "", status: "Pass", rejectReason: "", photos: [],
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
    try { localStorage.setItem(key, JSON.stringify(value)); } catch { notify("Local cache full — Google Sheets still keeps records."); }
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
        setSyncStatus("Sync Retry");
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
        notify(`📡 Control Room Allowed: ${newPending[0].truckNo} (${newPending[0].action})`);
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
              trailerNo: r.trailerNo,
              trailerRtaNo: r.trailerRtaNo || "",
              driverCode: r.driverCode,
              department: r.department,
              dieselType: r.dieselType,
              isReefer: r.dieselType === "Reefer Trailer" || Number(r.reeferDieselQty || 0) > 0,
              reeferDieselQty: Number(r.reeferDieselQty || 0),
              damageRemark: r.damageRemark,
              loadStatus: r.loadStatus,
              sealNo: r.sealNo,
              photoLinks: r.photoLinks || "",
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
              trailerNo: r.trailerNo,
              trailerRtaNo: r.trailerRtaNo || "",
              driverCode: r.driverCode,
              department: r.department,
              loadStatus: r.loadStatus,
              sealNo: r.sealNo,
              damageRemark: r.damageRemark,
              photoLinks: r.photoLinks || "",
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
              staffCode: s.staffCode,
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
              trailerNo: i.trailerNo,
              status: i.status,
              rejectReason: i.rejectReason || "",
              photoLinks: i.photoLinks || "",
              photos: [],
              officer: i.officerId,
            }))
          );
        }
      }
    } catch {
      setSyncStatus("Sync Retry");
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
      notify("Saved locally; Google sync will retry.");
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
        setLoginError("Invalid User ID or Password. Try SEC001 or CTRL01 (1234)");
      }
    } catch {
      setLoginError("Could not reach Google backend. Check Web App URL.");
    } finally {
      setAuthBusy(false);
    }
  };

  const handleLogout = () => {
    setCameraTarget(null);
    setUser(null);
    setSessionPassword("");
    setUserId("");
    setPassword("");
    setActiveTab("dashboard");
    seenPendingIdsRef.current = new Set();
  };

  const allowedTabs = ROLE_TABS[user?.role] || ["dashboard"];
  const visibleNav = NAV_ITEMS.filter((item) => allowedTabs.includes(item.id));

  const selectTab = (id) => {
    if (!allowedTabs.includes(id)) { notify("Access restricted to Control Room."); return; }
    setActiveTab(id);
    setSidebarOpen(false);
  };

  const appendPhotosToTarget = (target, incoming, maxPhotos) => {
    const setterMap = { entry: setEntryForm, exit: setExitForm, inspection: setInspForm };
    const setter = setterMap[target];
    if (!setter) return;
    setter((prev) => {
      const slots = Math.max(0, maxPhotos - prev.photos.length);
      if (slots === 0) { notify(`Maximum ${maxPhotos} photos allowed`); return prev; }
      return { ...prev, photos: [...prev.photos, ...incoming.slice(0, slots)] };
    });
  };

  const handleLiveCapture = (photo) => {
    const maxMap = { entry: 6, exit: 6, inspection: 10 };
    appendPhotosToTarget(cameraTarget, [photo], maxMap[cameraTarget] || 10);
    notify("Live photo captured");
  };

  const addControlAuth = async (e) => {
    e.preventDefault();
    if (user?.role !== "CONTROL_ROOM") return;
    const item = {
      id: Date.now(), date: todayDate(), time: nowTime(),
      truckNo: ctrlForm.truckNo.trim().toUpperCase(), action: ctrlForm.action,
      allowedBy: ctrlForm.allowedBy.trim() || user.name, status: "Pending",
    };
    setControlQueue((prev) => [item, ...prev]);
    setCtrlForm({ truckNo: "", action: "Allow Entry", allowedBy: "" });
    notify(`Control Room authorized ${item.truckNo} (${item.action})`);
    await pushRecord("controlAuth", item);
  };

  const applyQueueToForm = (item) => {
    if (item.action === "Allow Entry") {
      setEntryForm((f) => ({ ...f, truckNo: item.truckNo }));
      selectTab("truck-entry");
    } else {
      setExitForm((f) => ({ ...f, truckNo: item.truckNo }));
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
      id: Date.now(), date: todayDate(), inTime: nowTime(), truckNo,
      trailerNo: entryForm.trailerNo.trim().toUpperCase(),
      trailerRtaNo: entryForm.trailerRtaNo.trim().toUpperCase(),
      driverCode: entryForm.driverCode.trim().toUpperCase(),
      department: entryForm.department, isReefer: entryForm.isReefer,
      dieselType: entryForm.isReefer ? "Reefer Trailer" : entryForm.department === "DOMESTIC" ? "Domestic Truck" : "None",
      reeferDieselQty: dieselQty, damageRemark: entryForm.damageRemark.trim(),
      loadStatus: entryForm.loadStatus, sealNo: entryForm.sealNo.trim(),
      photos: entryForm.photos, photoLinks: "", officer: user.id,
    };
    setEntries((prev) => [record, ...prev]);
    await markQueueDone(truckNo, "Allow Entry");
    setEntryForm({
      truckNo: "", trailerNo: "", trailerRtaNo: "", driverCode: "", department: "GCC",
      isReefer: false, reeferDieselQty: "", damageRemark: "", loadStatus: "Loaded", sealNo: "", photos: [],
    });
    notify(`Entry saved for ${truckNo}`);
    const res = await pushRecord("truckEntry", record);
    if (res?.photoLinks) {
      setEntries((prev) => prev.map((r) => (r.id === record.id ? { ...r, photoLinks: res.photoLinks } : r)));
    }
  };

  const submitExit = async (e) => {
    e.preventDefault();
    const truckNo = exitForm.truckNo.trim().toUpperCase();
    const record = {
      id: Date.now(), date: todayDate(), exitTime: nowTime(), truckNo,
      trailerNo: exitForm.trailerNo.trim().toUpperCase(),
      trailerRtaNo: exitForm.trailerRtaNo.trim().toUpperCase(),
      driverCode: exitForm.driverCode.trim().toUpperCase(),
      department: exitForm.department, loadStatus: exitForm.loadStatus, sealNo: exitForm.sealNo.trim(),
      damageRemark: exitForm.damageRemark.trim(), photos: exitForm.photos, photoLinks: "", officer: user.id,
    };
    setExits((prev) => [record, ...prev]);
    await markQueueDone(truckNo, "Allow Exit");
    setExitForm({
      truckNo: "", trailerNo: "", trailerRtaNo: "", driverCode: "", department: "GCC",
      loadStatus: "Loaded", sealNo: "", damageRemark: "", photos: [],
    });
    notify(`Exit saved for ${truckNo}`);
    const res = await pushRecord("truckExit", record);
    if (res?.photoLinks) {
      setExits((prev) => prev.map((r) => (r.id === record.id ? { ...r, photoLinks: res.photoLinks } : r)));
    }
  };

  const submitStaffIn = async (e) => {
    e.preventDefault();
    const record = { id: Date.now(), date: todayDate(), vehicleNo: staffForm.vehicleNo.trim().toUpperCase(), staffName: staffForm.staffName.trim(), staffCode: staffForm.staffCode.trim().toUpperCase(), inTime: nowTime(), outTime: "", remark: staffForm.remark.trim(), officer: user.id };
    setStaffLogs((prev) => [record, ...prev]);
    setStaffForm({ vehicleNo: "", staffName: "", staffCode: "", remark: "" });
    notify(`Staff IN logged: ${record.vehicleNo}`);
    await pushRecord("staffIn", record);
  };

  const markStaffOut = async (id) => {
    const outTime = nowTime();
    setStaffLogs((prev) => prev.map((s) => (s.id === id ? { ...s, outTime } : s)));
    notify("Staff OUT time recorded");
    await pushRecord("staffOut", { id, outTime });
  };

  const submitVisitorIn = async (e) => {
    e.preventDefault();
    const record = { id: Date.now(), date: todayDate(), vehicleNo: visitorForm.vehicleNo.trim().toUpperCase(), name: visitorForm.name.trim(), purpose: visitorForm.purpose.trim(), allowedBy: visitorForm.allowedBy.trim(), inTime: nowTime(), exitTime: "", officer: user.id };
    setVisitors((prev) => [record, ...prev]);
    setVisitorForm({ vehicleNo: "", name: "", purpose: "", allowedBy: "" });
    notify(`Visitor IN logged: ${record.name}`);
    await pushRecord("visitorIn", record);
  };

  const markVisitorOut = async (id) => {
    const exitTime = nowTime();
    setVisitors((prev) => prev.map((v) => (v.id === id ? { ...v, exitTime } : v)));
    notify("Visitor EXIT time recorded");
    await pushRecord("visitorOut", { id, exitTime });
  };

  const submitInspection = async (e) => {
    e.preventDefault();
    const record = {
      id: Date.now(), date: todayDate(), time: nowTime(), customer: inspForm.customer.trim(),
      truckNo: inspForm.truckNo.trim().toUpperCase(), trailerNo: inspForm.trailerNo.trim().toUpperCase(),
      status: inspForm.status, rejectReason: inspForm.status === "Reject" ? inspForm.rejectReason.trim() : "",
      photos: inspForm.photos, photoLinks: "", officer: user.id,
    };
    setInspections((prev) => [record, ...prev]);
    setInspForm({ customer: "", truckNo: "", trailerNo: "", status: "Pass", rejectReason: "", photos: [] });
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
  const dayDomesticCount = dayEntries.filter((r) => r.department === "DOMESTIC").length;
  const dayPassCount = dayInsp.filter((i) => i.status === "Pass").length;
  const dayRejectCount = dayInsp.filter((i) => i.status === "Reject").length;

  const deptStats = DEPARTMENTS.map((dept) => ({
    dept,
    inCount: dayEntries.filter((r) => r.department === dept).length,
    outCount: dayExits.filter((r) => r.department === dept).length,
  }));

  const recentActivity = [
    ...dayEntries.map((r) => ({ id: `in-${r.id}`, time: r.inTime, type: "Entry", cls: "type-entry", ref: r.truckNo, detail: `${r.department} • ${r.loadStatus}${r.trailerRtaNo ? ` • RTA: ${r.trailerRtaNo}` : ""}${r.isReefer ? ` • Reefer ${r.reeferDieselQty}L` : ""}`, officer: r.officer })),
    ...dayExits.map((r) => ({ id: `out-${r.id}`, time: r.exitTime, type: "Exit", cls: "type-exit", ref: r.truckNo, detail: `${r.department} • ${r.loadStatus}${r.trailerRtaNo ? ` • RTA: ${r.trailerRtaNo}` : ""} • Seal: ${r.sealNo || "-"}`, officer: r.officer })),
    ...dayStaff.map((s) => ({ id: `st-${s.id}`, time: s.inTime, type: "Staff", cls: "type-staff", ref: s.vehicleNo, detail: `${s.staffName} (${s.outTime ? `Out ${s.outTime}` : "Inside"})`, officer: s.officer })),
    ...dayVisitors.map((v) => ({ id: `vi-${v.id}`, time: v.inTime, type: "Visitor", cls: "type-visitor", ref: v.vehicleNo || v.name, detail: `${v.purpose} (${v.exitTime ? `Out ${v.exitTime}` : "Inside"})`, officer: v.officer })),
    ...dayInsp.map((i) => ({ id: `insp-${i.id}`, time: i.time, type: "Inspection", cls: "type-insp", ref: i.truckNo, detail: `${i.customer} • ${i.status} • ${i.photos?.length || parsePhotoLinks(i.photoLinks).length || 0} photos`, officer: i.officer })),
  ].sort((a, b) => (b.time || "").localeCompare(a.time || "")).slice(0, 10);

  const normalizedQuery = searchQuery.trim().toUpperCase();
  const matchedEntries = normalizedQuery ? entries.filter((r) => String(r.truckNo || "").toUpperCase().includes(normalizedQuery)) : [];
  const matchedExits = normalizedQuery ? exits.filter((r) => String(r.truckNo || "").toUpperCase().includes(normalizedQuery)) : [];
  const matchedInspections = normalizedQuery ? inspections.filter((i) => String(i.truckNo || "").toUpperCase().includes(normalizedQuery)) : [];

  const cameraMeta = {
    entry: { title: "Truck Entry — Damage / Temperature Photo", max: 6, count: entryForm.photos.length },
    exit: { title: "Truck Exit — Seal & Temperature Photo", max: 6, count: exitForm.photos.length },
    inspection: { title: "Daily Inspection — Live Photo (Max 10)", max: 10, count: inspForm.photos.length },
  }[cameraTarget];

  return (
    <div className={`app-wrapper ${darkMode ? "dark" : ""}`}>
      {!user ? (
        <div className="login-page">
          <div className="login-card">
            <div className="brand-header">
              <div className="app-icon">🛡️</div>
              <h1>DWC Main Gate</h1>
              <p className="dept-label">Allied Security Department</p>
              <p className="sub-label">{syncStatus} • Logistics & Fleet Gate Control</p>
            </div>
            <form onSubmit={handleLogin}>
              <div className="form-group">
                <label>Officer / User ID</label>
                <input type="text" placeholder="SEC001 (Gate) or CTRL01 (Control Room)" value={userId} onChange={(e) => setUserId(e.target.value)} required />
              </div>
              <div className="form-group">
                <label>Password</label>
                <input type="password" placeholder="••••••••" value={password} onChange={(e) => setPassword(e.target.value)} required />
              </div>
              {loginError && <p className="error-text">{loginError}</p>}
              <button type="submit" className="btn-primary" disabled={authBusy}>{authBusy ? "Signing in..." : "Sign In"}</button>
            </form>
            <div className="login-footer">
              <span>{isGoogleBackendConfigured() ? "Google Users Tab Active" : "Demo: SEC001 / CTRL01 (1234)"}</span>
              <button className="icon-btn" onClick={() => setDarkMode(!darkMode)}>{darkMode ? "☀️ Light" : "🌙 Dark"}</button>
            </div>
          </div>
        </div>
      ) : (
        <>
          <header className="topbar">
            <div className="topbar-left">
              <button className="menu-toggle" onClick={() => setSidebarOpen(!sidebarOpen)}>☰</button>
              <div className="topbar-logo">🛡️</div>
              <div className="topbar-title">
                <h2>DWC Main Gate</h2>
                <span>Allied Security Department • {syncStatus}</span>
              </div>
            </div>
            <div className="topbar-right">
              <div className="clock-badge">🕒 {clock}</div>
              <button className="icon-btn" onClick={() => runSync(user.role)} title="Sync Now">🔄</button>
              <button className="icon-btn" onClick={() => setDarkMode(!darkMode)}>{darkMode ? "☀️" : "🌙"}</button>
              <div style={{ textAlign: "right", fontSize: "12px" }}>
                <strong>{user.name}</strong>
                <div style={{ color: "var(--text-secondary)", fontSize: "10px" }}>{user.role}</div>
              </div>
              <button className="btn-logout" onClick={handleLogout}>Logout</button>
            </div>
          </header>

          <div className="main-layout">
            <aside className={`sidebar ${sidebarOpen ? "open" : ""}`}>
              {visibleNav.filter((i) => i.group === "main").map((item) => (
                <button key={item.id} className={`nav-item ${activeTab === item.id ? "active" : ""}`} onClick={() => selectTab(item.id)}><span>{item.icon}</span> {item.label}</button>
              ))}
              <div className="nav-label">Gate Operations</div>
              {visibleNav.filter((i) => i.group === "ops").map((item) => (
                <button key={item.id} className={`nav-item ${activeTab === item.id ? "active" : ""}`} onClick={() => selectTab(item.id)}><span>{item.icon}</span> {item.label}</button>
              ))}
              {visibleNav.some((i) => i.group === "records") && (
                <>
                  <div className="nav-label">Control Room Records</div>
                  {visibleNav.filter((i) => i.group === "records").map((item) => (
                    <button key={item.id} className={`nav-item ${activeTab === item.id ? "active" : ""}`} onClick={() => selectTab(item.id)}><span>{item.icon}</span> {item.label}</button>
                  ))}
                </>
              )}
            </aside>

            <main className="content-area">
              {activeTab === "dashboard" && (
                <>
                  <div className="page-header">
                    <div>
                      <h2>Daily Gate Status</h2>
                      <p style={{ fontSize: "12px", color: "var(--text-secondary)" }}>Allied Security Department — Live Overview ({user.role})</p>
                    </div>
                    <div className="filter-row">
                      <input type="date" className="date-input" value={dashDate} onChange={(e) => setDashDate(e.target.value)} />
                      <span className="status-pill">● Gate Active</span>
                    </div>
                  </div>
                  {pendingQueue.length > 0 && (
                    <div className="alert-banner">
                      <div className="alert-banner-title">📡 Control Room Pending Approvals ({pendingQueue.length})</div>
                      <div className="queue-banner" style={{ marginBottom: 0 }}>
                        {pendingQueue.map((q) => (
                          <button key={q.id} type="button" className="queue-chip" onClick={() => applyQueueToForm(q)}>
                            {q.truckNo} — {q.action} (by {q.allowedBy}) →
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                  <div className="stats-grid">
                    <div className="stat-card"><span>Truck Entries</span><h3>{dayEntries.length}</h3></div>
                    <div className="stat-card"><span>Truck Exits</span><h3>{dayExits.length}</h3></div>
                    <div className="stat-card"><span>Pending Approvals</span><h3>{pendingQueue.length}</h3></div>
                    <div className="stat-card"><span>Reefer Diesel (L)</span><h3>{dayReeferDiesel}</h3></div>
                    <div className="stat-card"><span>Domestic Trucks</span><h3>{dayDomesticCount}</h3></div>
                    <div className="stat-card"><span>Staff / Visitors Inside</span><h3>{staffLogs.filter((s) => !s.outTime).length} / {visitors.filter((v) => !v.exitTime).length}</h3></div>
                    <div className="stat-card"><span>Inspections (Pass / Reject)</span><h3><span style={{ color: "var(--success)" }}>{dayPassCount}</span> / <span style={{ color: "var(--danger)" }}>{dayRejectCount}</span></h3></div>
                  </div>
                  <div className="dash-section-grid">
                    <div className="card-panel">
                      <h3>Department Movements ({dashDate})</h3>
                      <div className="dept-grid">
                        {deptStats.map((d) => (
                          <div className="dept-card" key={d.dept}>
                            <div className="dept-name">{d.dept}</div>
                            <div className="dept-count">{d.inCount + d.outCount}</div>
                            <div className="dept-sub">IN: <b>{d.inCount}</b> | OUT: <b>{d.outCount}</b></div>
                          </div>
                        ))}
                      </div>
                    </div>
                    <div className="card-panel">
                      <h3>Quick Actions</h3>
                      <div className="quick-grid">
                        <button className="quick-btn" onClick={() => selectTab("truck-entry")}>🚚 Truck Entry</button>
                        <button className="quick-btn" onClick={() => selectTab("truck-exit")}>↗️ Truck Exit</button>
                        <button className="quick-btn" onClick={() => selectTab("staff")}>🚗 Staff Log</button>
                        <button className="quick-btn" onClick={() => selectTab("inspection")}>📋 Inspection</button>
                        {user.role === "CONTROL_ROOM" && (
                          <>
                            <button className="quick-btn" onClick={() => selectTab("search")}>🔍 Truck Search</button>
                            <button className="quick-btn" onClick={() => selectTab("reports")}>📄 Daily Reports</button>
                          </>
                        )}
                      </div>
                    </div>
                  </div>
                  <div className="card-panel" style={{ marginTop: "20px" }}>
                    <h3>Recent Gate Activity (Latest 10)</h3>
                    {recentActivity.length === 0 ? (
                      <p style={{ fontSize: "13px", color: "var(--text-secondary)", marginTop: "10px" }}>No records logged for {dashDate} yet.</p>
                    ) : (
                      <div className="table-wrap">
                        <table className="data-table">
                          <thead><tr><th>Time</th><th>Type</th><th>Truck / Vehicle</th><th>Details</th><th>Officer</th></tr></thead>
                          <tbody>
                            {recentActivity.map((item) => (
                              <tr key={item.id}>
                                <td style={{ fontFamily: "monospace" }}>{item.time}</td>
                                <td><span className={`type-pill ${item.cls}`}>{item.type}</span></td>
                                <td><strong>{item.ref}</strong></td>
                                <td>{item.detail}</td>
                                <td>{item.officer}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                </>
              )}

              {activeTab === "control-room" && (
                <div className="card-panel">
                  <h2 style={{ marginBottom: "10px" }}>Control Room Authorization</h2>
                  {user.role === "CONTROL_ROOM" ? (
                    <form onSubmit={addControlAuth} className="form-grid">
                      <div className="form-group"><label>Truck Number</label><input value={ctrlForm.truckNo} onChange={(e) => setCtrlForm({ ...ctrlForm, truckNo: e.target.value })} placeholder="e.g. DXB-48291" required /></div>
                      <div className="form-group"><label>Permission</label><select value={ctrlForm.action} onChange={(e) => setCtrlForm({ ...ctrlForm, action: e.target.value })}><option value="Allow Entry">Allow to Enter</option><option value="Allow Exit">Allow to Exit</option></select></div>
                      <div className="form-group"><label>Authorized By (Control Room)</label><input value={ctrlForm.allowedBy} onChange={(e) => setCtrlForm({ ...ctrlForm, allowedBy: e.target.value })} placeholder="Operator Name" /></div>
                      <div className="form-group" style={{ alignSelf: "end" }}><button type="submit" className="btn-primary">Send to Main Gate</button></div>
                    </form>
                  ) : (
                    <p style={{ fontSize: "12px", color: "var(--text-secondary)", marginBottom: "12px" }}>View-only queue for Gate Officers. Click a pending truck to fill the Gate form.</p>
                  )}
                  <div className="table-wrap">
                    <table className="data-table">
                      <thead><tr><th>Time</th><th>Truck No</th><th>Action</th><th>Allowed By</th><th>Status</th><th>Gate Action</th></tr></thead>
                      <tbody>
                        {controlQueue.map((q) => (
                          <tr key={q.id}>
                            <td>{q.time}</td><td><strong>{q.truckNo}</strong></td><td>{q.action}</td><td>{q.allowedBy}</td>
                            <td><span className={`badge ${q.status === "Done" ? "badge-done" : "badge-pending"}`}>{q.status}</span></td>
                            <td>{q.status === "Pending" && <button className="btn-success" onClick={() => applyQueueToForm(q)}>Use in Gate Form</button>}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  {user.role === "CONTROL_ROOM" && (
                    <BroadcastAlert user={{ id: user.id, password: sessionPassword }} />
                  )}
                </div>
              )}

              {activeTab === "truck-entry" && (
                <div className="card-panel">
                  <h2 style={{ marginBottom: "10px" }}>Truck Entry Process</h2>
                  {controlQueue.some((q) => q.status === "Pending" && q.action === "Allow Entry") && (
                    <div className="queue-banner">
                      {controlQueue.filter((q) => q.status === "Pending" && q.action === "Allow Entry").map((q) => (
                        <button key={q.id} type="button" className="queue-chip" onClick={() => applyQueueToForm(q)}>📡 Control Room Approved: {q.truckNo} (Click to fill)</button>
                      ))}
                    </div>
                  )}
                  <form onSubmit={submitEntry} className="form-grid">
                    <div className="form-group"><label>In Time (Auto)</label><div className="auto-time-box">{clock}</div></div>
                    <div className="form-group"><label>Truck Number</label><input value={entryForm.truckNo} onChange={(e) => setEntryForm({ ...entryForm, truckNo: e.target.value })} required /></div>
                    <div className="form-group"><label>Trailer Number</label><input value={entryForm.trailerNo} onChange={(e) => setEntryForm({ ...entryForm, trailerNo: e.target.value })} /></div>
                    <div className="form-group"><label>Trailer RTA Number</label><input value={entryForm.trailerRtaNo} onChange={(e) => setEntryForm({ ...entryForm, trailerRtaNo: e.target.value })} placeholder="e.g. RTA-TR-55412" /></div>
                    <div className="form-group"><label>Driver Code Number</label><input value={entryForm.driverCode} onChange={(e) => setEntryForm({ ...entryForm, driverCode: e.target.value })} required /></div>
                    <div className="form-group"><label>Department</label><select value={entryForm.department} onChange={(e) => setEntryForm({ ...entryForm, department: e.target.value })}>{DEPARTMENTS.map((d) => <option key={d} value={d}>{d}</option>)}</select></div>
                    <div className="form-group"><label>Loaded / Empty</label><select value={entryForm.loadStatus} onChange={(e) => setEntryForm({ ...entryForm, loadStatus: e.target.value })}><option value="Loaded">Loaded</option><option value="Empty">Empty</option></select></div>
                    <div className="form-group"><label>Seal Number</label><input value={entryForm.sealNo} onChange={(e) => setEntryForm({ ...entryForm, sealNo: e.target.value })} /></div>
                    <div className="form-group form-group-full">
                      <label style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                        <input type="checkbox" style={{ width: "auto" }} checked={entryForm.isReefer} onChange={(e) => setEntryForm({ ...entryForm, isReefer: e.target.checked })} />
                        Trailer is Reefer (Add to Reefer Diesel Report)
                      </label>
                    </div>
                    {entryForm.isReefer && (
                      <div className="form-group"><label>Trailer Diesel Quantity (Liters)</label><input type="number" min="0" value={entryForm.reeferDieselQty} onChange={(e) => setEntryForm({ ...entryForm, reeferDieselQty: e.target.value })} required /></div>
                    )}
                    <div className="form-group form-group-full"><label>Damage or Remark</label><textarea rows="2" value={entryForm.damageRemark} onChange={(e) => setEntryForm({ ...entryForm, damageRemark: e.target.value })} /></div>
                    <PhotoField label="Damage / Temperature Photos" photos={entryForm.photos} maxPhotos={6} onOpenCamera={() => setCameraTarget("entry")} onAddPhotos={async (files) => appendPhotosToTarget("entry", await readFilesCompressed(files, 6 - entryForm.photos.length), 6)} onRemovePhoto={(idx) => setEntryForm((f) => ({ ...f, photos: f.photos.filter((_, i) => i !== idx) }))} />
                    <div className="form-group form-group-full"><button type="submit" className="btn-primary">Save Truck Entry</button></div>
                  </form>
                </div>
              )}

              {activeTab === "truck-exit" && (
                <div className="card-panel">
                  <h2 style={{ marginBottom: "10px" }}>Truck Exit Process</h2>
                  <form onSubmit={submitExit} className="form-grid">
                    <div className="form-group"><label>Exit Time (Auto)</label><div className="auto-time-box">{clock}</div></div>
                    <div className="form-group"><label>Truck Number</label><input value={exitForm.truckNo} onChange={(e) => setExitForm({ ...exitForm, truckNo: e.target.value })} required /></div>
                    <div className="form-group"><label>Trailer Number</label><input value={exitForm.trailerNo} onChange={(e) => setExitForm({ ...exitForm, trailerNo: e.target.value })} /></div>
                    <div className="form-group"><label>Trailer RTA Number</label><input value={exitForm.trailerRtaNo} onChange={(e) => setExitForm({ ...exitForm, trailerRtaNo: e.target.value })} placeholder="e.g. RTA-TR-55412" /></div>
                    <div className="form-group"><label>Driver Code Number</label><input value={exitForm.driverCode} onChange={(e) => setExitForm({ ...exitForm, driverCode: e.target.value })} required /></div>
                    <div className="form-group"><label>Department</label><select value={exitForm.department} onChange={(e) => setExitForm({ ...exitForm, department: e.target.value })}>{DEPARTMENTS.map((d) => <option key={d} value={d}>{d}</option>)}</select></div>
                    <div className="form-group"><label>Loaded / Empty</label><select value={exitForm.loadStatus} onChange={(e) => setExitForm({ ...exitForm, loadStatus: e.target.value })}><option value="Loaded">Loaded</option><option value="Empty">Empty</option></select></div>
                    <div className="form-group"><label>Seal Number</label><input value={exitForm.sealNo} onChange={(e) => setExitForm({ ...exitForm, sealNo: e.target.value })} /></div>
                    <div className="form-group form-group-full"><label>Damage or Remark</label><textarea rows="2" value={exitForm.damageRemark} onChange={(e) => setExitForm({ ...exitForm, damageRemark: e.target.value })} /></div>
                    <PhotoField label="Seal & Temperature Photos" photos={exitForm.photos} maxPhotos={6} onOpenCamera={() => setCameraTarget("exit")} onAddPhotos={async (files) => appendPhotosToTarget("exit", await readFilesCompressed(files, 6 - exitForm.photos.length), 6)} onRemovePhoto={(idx) => setExitForm((f) => ({ ...f, photos: f.photos.filter((_, i) => i !== idx) }))} />
                    <div className="form-group form-group-full"><button type="submit" className="btn-primary">Save Truck Exit</button></div>
                  </form>
                </div>
              )}

              {activeTab === "staff" && (
                <div className="card-panel">
                  <h2 style={{ marginBottom: "10px" }}>Staff Vehicle Entry & Exit</h2>
                  <form onSubmit={submitStaffIn} className="form-grid">
                    <div className="form-group"><label>Vehicle Number</label><input value={staffForm.vehicleNo} onChange={(e) => setStaffForm({ ...staffForm, vehicleNo: e.target.value })} required /></div>
                    <div className="form-group"><label>Staff Name</label><input value={staffForm.staffName} onChange={(e) => setStaffForm({ ...staffForm, staffName: e.target.value })} required /></div>
                    <div className="form-group"><label>Staff Code</label><input value={staffForm.staffCode} onChange={(e) => setStaffForm({ ...staffForm, staffCode: e.target.value })} required /></div>
                    <div className="form-group"><label>Remark</label><input value={staffForm.remark} onChange={(e) => setStaffForm({ ...staffForm, remark: e.target.value })} /></div>
                    <div className="form-group form-group-full"><button type="submit" className="btn-primary">Log Staff IN ({clock})</button></div>
                  </form>
                  <div className="table-wrap">
                    <table className="data-table">
                      <thead><tr><th>Vehicle</th><th>Staff</th><th>Code</th><th>In Time</th><th>Out Time</th><th>Remark</th><th>Action</th></tr></thead>
                      <tbody>
                        {staffLogs.map((s) => (
                          <tr key={s.id}>
                            <td><strong>{s.vehicleNo}</strong></td><td>{s.staffName}</td><td>{s.staffCode}</td><td>{s.inTime}</td><td>{s.outTime || "Inside"}</td><td>{s.remark}</td>
                            <td>{!s.outTime && <button className="btn-success" onClick={() => markStaffOut(s.id)}>Mark OUT</button>}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {activeTab === "visitors" && (
                <div className="card-panel">
                  <h2 style={{ marginBottom: "10px" }}>Visitors Log</h2>
                  <form onSubmit={submitVisitorIn} className="form-grid">
                    <div className="form-group"><label>Vehicle Number</label><input value={visitorForm.vehicleNo} onChange={(e) => setVisitorForm({ ...visitorForm, vehicleNo: e.target.value })} /></div>
                    <div className="form-group"><label>Visitor Name</label><input value={visitorForm.name} onChange={(e) => setVisitorForm({ ...visitorForm, name: e.target.value })} required /></div>
                    <div className="form-group"><label>Visitor Purpose</label><input value={visitorForm.purpose} onChange={(e) => setVisitorForm({ ...visitorForm, purpose: e.target.value })} required /></div>
                    <div className="form-group"><label>Allowed By</label><input value={visitorForm.allowedBy} onChange={(e) => setVisitorForm({ ...visitorForm, allowedBy: e.target.value })} required /></div>
                    <div className="form-group form-group-full"><button type="submit" className="btn-primary">Log Visitor IN ({clock})</button></div>
                  </form>
                  <div className="table-wrap">
                    <table className="data-table">
                      <thead><tr><th>Vehicle</th><th>Name</th><th>Purpose</th><th>Allowed By</th><th>In Time</th><th>Exit Time</th><th>Action</th></tr></thead>
                      <tbody>
                        {visitors.map((v) => (
                          <tr key={v.id}>
                            <td>{v.vehicleNo || "-"}</td><td><strong>{v.name}</strong></td><td>{v.purpose}</td><td>{v.allowedBy}</td><td>{v.inTime}</td><td>{v.exitTime || "Inside"}</td>
                            <td>{!v.exitTime && <button className="btn-success" onClick={() => markVisitorOut(v.id)}>Mark EXIT</button>}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {activeTab === "inspection" && (
                <div className="card-panel">
                  <h2 style={{ marginBottom: "10px" }}>Daily Inspection (Max 10 Photos)</h2>
                  <form onSubmit={submitInspection} className="form-grid">
                    <div className="form-group"><label>Customer</label><input value={inspForm.customer} onChange={(e) => setInspForm({ ...inspForm, customer: e.target.value })} required /></div>
                    <div className="form-group"><label>Truck Number</label><input value={inspForm.truckNo} onChange={(e) => setInspForm({ ...inspForm, truckNo: e.target.value })} required /></div>
                    <div className="form-group"><label>Trailer Number</label><input value={inspForm.trailerNo} onChange={(e) => setInspForm({ ...inspForm, trailerNo: e.target.value })} /></div>
                    <div className="form-group"><label>Status</label><select value={inspForm.status} onChange={(e) => setInspForm({ ...inspForm, status: e.target.value })}><option value="Pass">Pass</option><option value="Reject">Rejected</option></select></div>
                    {inspForm.status === "Reject" && (
                      <div className="form-group form-group-full"><label>Reason for Rejection</label><input value={inspForm.rejectReason} onChange={(e) => setInspForm({ ...inspForm, rejectReason: e.target.value })} required /></div>
                    )}
                    <PhotoField label="Inspection Photos" photos={inspForm.photos} maxPhotos={10} onOpenCamera={() => setCameraTarget("inspection")} onAddPhotos={async (files) => appendPhotosToTarget("inspection", await readFilesCompressed(files, 10 - inspForm.photos.length), 10)} onRemovePhoto={(idx) => setInspForm((f) => ({ ...f, photos: f.photos.filter((_, i) => i !== idx) }))} />
                    <div className="form-group form-group-full"><button type="submit" className="btn-primary">Save Inspection</button></div>
                  </form>
                </div>
              )}

              {user.role === "CONTROL_ROOM" && activeTab === "search" && (
                <div className="card-panel">
                  <h2>Truck Search (Entry / Exit / Inspection)</h2>
                  <p style={{ fontSize: "12px", color: "var(--text-secondary)", marginBottom: "12px" }}>Enter a truck number to view all gate records.</p>
                  <div className="search-bar">
                    <input value={searchQuery} onChange={(e) => setSearchQuery(e.target.value)} placeholder="e.g. DXB-48291" />
                    {searchQuery && <button type="button" className="btn-secondary" onClick={() => setSearchQuery("")}>Clear</button>}
                  </div>
                  {!normalizedQuery ? (
                    <p style={{ fontSize: "13px", color: "var(--text-secondary)" }}>Type a truck number above to search.</p>
                  ) : (
                    <div className="history-grid">
                      <div className="history-card">
                        <h4>Entries ({matchedEntries.length})</h4>
                        {matchedEntries.length === 0 ? <p>No entry records.</p> : matchedEntries.map((r) => {
                          const links = parsePhotoLinks(r.photoLinks);
                          return (
                            <div key={r.id} style={{ padding: "8px 0", borderBottom: "1px solid var(--border-color)" }}>
                              <div><b>{r.date}</b> @ {r.inTime} — {r.department} ({r.loadStatus})</div>
                              <div>Trailer: {r.trailerNo || "-"} | RTA: {r.trailerRtaNo || "-"} | Driver: {r.driverCode} | Seal: {r.sealNo || "-"}</div>
                              <div>Reefer Diesel: {r.reeferDieselQty}L</div>
                              {links.length > 0 && (
                                <div style={{ display: "flex", flexWrap: "wrap", gap: "8px", marginTop: "6px" }}>
                                  {links.map((url, idx) => <a key={url} href={url} target="_blank" rel="noreferrer">Photo {idx + 1}</a>)}
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                      <div className="history-card">
                        <h4>Exits ({matchedExits.length})</h4>
                        {matchedExits.length === 0 ? <p>No exit records.</p> : matchedExits.map((r) => {
                          const links = parsePhotoLinks(r.photoLinks);
                          return (
                            <div key={r.id} style={{ padding: "8px 0", borderBottom: "1px solid var(--border-color)" }}>
                              <div><b>{r.date}</b> @ {r.exitTime} — {r.department} ({r.loadStatus})</div>
                              <div>Trailer: {r.trailerNo || "-"} | RTA: {r.trailerRtaNo || "-"} | Driver: {r.driverCode} | Seal: {r.sealNo || "-"}</div>
                              {r.damageRemark && <div>Remark: {r.damageRemark}</div>}
                              {links.length > 0 && (
                                <div style={{ display: "flex", flexWrap: "wrap", gap: "8px", marginTop: "6px" }}>
                                  {links.map((url, idx) => <a key={url} href={url} target="_blank" rel="noreferrer">Photo {idx + 1}</a>)}
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                      <div className="history-card">
                        <h4>Inspections ({matchedInspections.length})</h4>
                        {matchedInspections.length === 0 ? <p>No inspection records.</p> : matchedInspections.map((i) => {
                          const links = parsePhotoLinks(i.photoLinks);
                          return (
                            <div key={i.id} style={{ padding: "8px 0", borderBottom: "1px solid var(--border-color)" }}>
                              <div><b>{i.date}</b> @ {i.time} — <span className={`badge ${i.status === "Pass" ? "badge-pass" : "badge-reject"}`}>{i.status}</span></div>
                              <div>Customer: {i.customer} | Trailer: {i.trailerNo || "-"}</div>
                              {i.rejectReason && <div>Reason: {i.rejectReason}</div>}
                              {links.length > 0 && (
                                <div style={{ display: "flex", flexWrap: "wrap", gap: "8px", marginTop: "6px" }}>
                                  {links.map((url, idx) => <a key={url} href={url} target="_blank" rel="noreferrer">Photo {idx + 1}</a>)}
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {user.role === "CONTROL_ROOM" && activeTab === "reports" && (() => {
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

                const reportTitle = REPORT_TYPES.find((rt) => rt.id === reportType)?.label || "Daily Report";
                const totalReeferL = dayReeferR.reduce((sum, r) => sum + Number(r.reeferDieselQty || 0), 0);

                const handleDownloadCsv = () => {
                  const tag = `${reportType}_${inspQuery && reportType === "inspection" ? inspQuery : reportDate}`;
                  if (reportType === "entry") {
                    downloadReportCsv(
                      tag,
                      ["Date", "InTime", "TruckNo", "TrailerNo", "TrailerRtaNo", "DriverCode", "Dept", "LoadStatus", "SealNo", "ReeferDieselL", "DamageRemark", "Officer"],
                      dayEntriesR.map((r) => [r.date, r.inTime, r.truckNo, r.trailerNo, r.trailerRtaNo, r.driverCode, r.department, r.loadStatus, r.sealNo, r.reeferDieselQty, r.damageRemark, r.officer])
                    );
                  } else if (reportType === "exit") {
                    downloadReportCsv(
                      tag,
                      ["Date", "ExitTime", "TruckNo", "TrailerNo", "TrailerRtaNo", "DriverCode", "Dept", "LoadStatus", "SealNo", "DamageRemark", "Officer"],
                      dayExitsR.map((r) => [r.date, r.exitTime, r.truckNo, r.trailerNo, r.trailerRtaNo, r.driverCode, r.department, r.loadStatus, r.sealNo, r.damageRemark, r.officer])
                    );
                  } else if (reportType === "staff") {
                    downloadReportCsv(
                      tag,
                      ["Date", "VehicleNo", "StaffName", "StaffCode", "InTime", "OutTime", "Remark"],
                      dayStaffR.map((s) => [s.date, s.vehicleNo, s.staffName, s.staffCode, s.inTime, s.outTime || "Inside", s.remark])
                    );
                  } else if (reportType === "visitor") {
                    downloadReportCsv(
                      tag,
                      ["Date", "VehicleNo", "Name", "Purpose", "AllowedBy", "InTime", "ExitTime"],
                      dayVisitorsR.map((v) => [v.date, v.vehicleNo, v.name, v.purpose, v.allowedBy, v.inTime, v.exitTime || "Inside"])
                    );
                  } else if (reportType === "reefer-diesel") {
                    downloadReportCsv(
                      tag,
                      ["Date", "InTime", "TruckNo", "TrailerNo", "TrailerRtaNo", "Dept", "DieselQtyL"],
                      dayReeferR.map((r) => [r.date, r.inTime, r.truckNo, r.trailerNo, r.trailerRtaNo, r.department, r.reeferDieselQty])
                    );
                  } else if (reportType === "domestic-diesel") {
                    downloadReportCsv(
                      tag,
                      ["Date", "InTime", "TruckNo", "DriverCode", "LoadStatus", "DieselType"],
                      dayDomesticR.map((r) => [r.date, r.inTime, r.truckNo, r.driverCode, r.loadStatus, r.dieselType || "Domestic Truck"])
                    );
                  } else if (reportType === "inspection") {
                    downloadReportCsv(
                      tag,
                      ["Date", "Time", "Customer", "TruckNo", "TrailerNo", "Status", "RejectReason", "PhotoLinks"],
                      dayInspR.map((i) => [i.date, i.time, i.customer, i.truckNo, i.trailerNo, i.status, i.rejectReason, i.photoLinks])
                    );
                  }
                  notify("CSV Report downloaded");
                };

                return (
                  <div className="card-panel">
                    <div className="page-header no-print">
                      <div>
                        <h2>Daily Professional Reports</h2>
                        <p style={{ fontSize: "12px", color: "var(--text-secondary)" }}>
                          Complete daily report per date • Truck number search for Inspection
                        </p>
                      </div>
                      <div className="filter-row">
                        <input
                          type="date"
                          className="date-input"
                          value={reportDate}
                          onChange={(e) => setReportDate(e.target.value)}
                          title="Select complete report date"
                        />
                        {reportType === "inspection" && (
                          <input
                            type="text"
                            className="date-input"
                            placeholder="Search Truck No (e.g. DXB-48291)"
                            value={inspSearchTruck}
                            onChange={(e) => setInspSearchTruck(e.target.value)}
                            style={{ minWidth: "200px" }}
                          />
                        )}
                        <label style={{ display: "flex", alignItems: "center", gap: "6px", fontSize: "12px", fontWeight: 600 }}>
                          <input
                            type="checkbox"
                            checked={includePhotosInPdf}
                            onChange={(e) => setIncludePhotosInPdf(e.target.checked)}
                          />
                          Photos in PDF
                        </label>
                        <button type="button" className="btn-secondary" onClick={handleDownloadCsv}>
                          📥 Download CSV
                        </button>
                        <button type="button" className="btn-primary" style={{ width: "auto" }} onClick={() => window.print()}>
                          🖨️ Download PDF
                        </button>
                      </div>
                    </div>

                    <div className="report-tabs no-print">
                      {REPORT_TYPES.map((rt) => (
                        <button
                          key={rt.id}
                          type="button"
                          className={`report-tab-btn ${reportType === rt.id ? "active" : ""}`}
                          onClick={() => setReportType(rt.id)}
                        >
                          {rt.label}
                        </button>
                      ))}
                    </div>

                    <div className="report-header-banner">
                      <div>
                        <h3>Allied Security Department</h3>
                        <p>DWC Main Gate — <b>{reportTitle}</b></p>
                      </div>
                      <div style={{ textAlign: "right", fontSize: "12px" }}>
                        <div>Report Date: <b>{reportType === "inspection" && inspQuery ? `All Dates (Truck: ${inspQuery})` : reportDate}</b></div>
                        <div>Generated: <b>{todayDate()} {clock}</b> • By: <b>{user.name}</b></div>
                      </div>
                    </div>

                    <div className="report-kpi-bar">
                      {reportType === "entry" && (
                        <>
                          <span>Total Entries: <b>{dayEntriesR.length}</b></span>
                          <span>Loaded: <b>{dayEntriesR.filter((r) => r.loadStatus === "Loaded").length}</b></span>
                          <span>Empty: <b>{dayEntriesR.filter((r) => r.loadStatus === "Empty").length}</b></span>
                          <span>Reefer Diesel: <b>{totalReeferL} L</b></span>
                        </>
                      )}
                      {reportType === "exit" && (
                        <>
                          <span>Total Exits: <b>{dayExitsR.length}</b></span>
                          <span>Loaded: <b>{dayExitsR.filter((r) => r.loadStatus === "Loaded").length}</b></span>
                          <span>Empty: <b>{dayExitsR.filter((r) => r.loadStatus === "Empty").length}</b></span>
                        </>
                      )}
                      {reportType === "staff" && (
                        <>
                          <span>Total Staff Vehicles: <b>{dayStaffR.length}</b></span>
                          <span>Still Inside: <b>{dayStaffR.filter((s) => !s.outTime).length}</b></span>
                        </>
                      )}
                      {reportType === "visitor" && (
                        <>
                          <span>Total Visitors: <b>{dayVisitorsR.length}</b></span>
                          <span>Still Inside: <b>{dayVisitorsR.filter((v) => !v.exitTime).length}</b></span>
                        </>
                      )}
                      {reportType === "reefer-diesel" && (
                        <>
                          <span>Reefer Trucks: <b>{dayReeferR.length}</b></span>
                          <span>Total Diesel Qty: <b>{totalReeferL} L</b></span>
                        </>
                      )}
                      {reportType === "domestic-diesel" && (
                        <span>Total Domestic Trucks: <b>{dayDomesticR.length}</b></span>
                      )}
                      {reportType === "inspection" && (
                        <>
                          <span>Total Inspections: <b>{dayInspR.length}</b></span>
                          <span>Pass: <b style={{ color: "var(--success)" }}>{dayInspR.filter((i) => i.status === "Pass").length}</b></span>
                          <span>Reject: <b style={{ color: "var(--danger)" }}>{dayInspR.filter((i) => i.status === "Reject").length}</b></span>
                        </>
                      )}
                    </div>

                    {reportType === "entry" && (
                      <div className="table-wrap">
                        <table className="data-table">
                          <thead><tr><th>In Time</th><th>Truck</th><th>Trailer</th><th>Trailer RTA</th><th>Driver</th><th>Dept</th><th>Load</th><th>Seal</th><th>Diesel (L)</th><th>Remark</th></tr></thead>
                          <tbody>
                            {dayEntriesR.length === 0 ? <tr><td colSpan="10">No entry records for {reportDate}.</td></tr> : dayEntriesR.map((r) => (
                              <tr key={r.id}><td>{r.inTime}</td><td><strong>{r.truckNo}</strong></td><td>{r.trailerNo || "-"}</td><td>{r.trailerRtaNo || "-"}</td><td>{r.driverCode}</td><td>{r.department}</td><td>{r.loadStatus}</td><td>{r.sealNo || "-"}</td><td>{r.reeferDieselQty}</td><td>{r.damageRemark || "-"}</td></tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}

                    {reportType === "exit" && (
                      <div className="table-wrap">
                        <table className="data-table">
                          <thead><tr><th>Exit Time</th><th>Truck</th><th>Trailer</th><th>Trailer RTA</th><th>Driver</th><th>Dept</th><th>Load</th><th>Seal</th><th>Remark</th></tr></thead>
                          <tbody>
                            {dayExitsR.length === 0 ? <tr><td colSpan="9">No exit records for {reportDate}.</td></tr> : dayExitsR.map((r) => (
                              <tr key={r.id}><td>{r.exitTime}</td><td><strong>{r.truckNo}</strong></td><td>{r.trailerNo || "-"}</td><td>{r.trailerRtaNo || "-"}</td><td>{r.driverCode}</td><td>{r.department}</td><td>{r.loadStatus}</td><td>{r.sealNo || "-"}</td><td>{r.damageRemark || "-"}</td></tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}

                    {reportType === "staff" && (
                      <div className="table-wrap">
                        <table className="data-table">
                          <thead><tr><th>Vehicle</th><th>Staff Name</th><th>Code</th><th>In Time</th><th>Out Time</th><th>Remark</th></tr></thead>
                          <tbody>
                            {dayStaffR.length === 0 ? <tr><td colSpan="6">No staff vehicle records for {reportDate}.</td></tr> : dayStaffR.map((s) => (
                              <tr key={s.id}><td><strong>{s.vehicleNo}</strong></td><td>{s.staffName}</td><td>{s.staffCode}</td><td>{s.inTime}</td><td>{s.outTime || "Inside"}</td><td>{s.remark || "-"}</td></tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}

                    {reportType === "visitor" && (
                      <div className="table-wrap">
                        <table className="data-table">
                          <thead><tr><th>Vehicle</th><th>Name</th><th>Purpose</th><th>Allowed By</th><th>In Time</th><th>Exit Time</th></tr></thead>
                          <tbody>
                            {dayVisitorsR.length === 0 ? <tr><td colSpan="6">No visitor records for {reportDate}.</td></tr> : dayVisitorsR.map((v) => (
                              <tr key={v.id}><td>{v.vehicleNo || "-"}</td><td><strong>{v.name}</strong></td><td>{v.purpose}</td><td>{v.allowedBy}</td><td>{v.inTime}</td><td>{v.exitTime || "Inside"}</td></tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}

                    {reportType === "reefer-diesel" && (
                      <div className="table-wrap">
                        <table className="data-table">
                          <thead><tr><th>In Time</th><th>Truck</th><th>Trailer</th><th>Trailer RTA</th><th>Dept</th><th>Diesel Qty (L)</th></tr></thead>
                          <tbody>
                            {dayReeferR.length === 0 ? <tr><td colSpan="6">No reefer diesel records for {reportDate}.</td></tr> : dayReeferR.map((r) => (
                              <tr key={r.id}><td>{r.inTime}</td><td><strong>{r.truckNo}</strong></td><td>{r.trailerNo || "-"}</td><td>{r.trailerRtaNo || "-"}</td><td>{r.department}</td><td><b>{r.reeferDieselQty} L</b></td></tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}

                    {reportType === "domestic-diesel" && (
                      <div className="table-wrap">
                        <table className="data-table">
                          <thead><tr><th>In Time</th><th>Truck</th><th>Driver</th><th>Load</th><th>Diesel Type</th></tr></thead>
                          <tbody>
                            {dayDomesticR.length === 0 ? <tr><td colSpan="5">No domestic truck records for {reportDate}.</td></tr> : dayDomesticR.map((r) => (
                              <tr key={r.id}><td>{r.inTime}</td><td><strong>{r.truckNo}</strong></td><td>{r.driverCode}</td><td>{r.loadStatus}</td><td>{r.dieselType || "Domestic Truck"}</td></tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}

                    {reportType === "inspection" && (
                      <div className="table-wrap">
                        <table className="data-table">
                          <thead><tr><th>Date</th><th>Time</th><th>Customer</th><th>Truck</th><th>Trailer</th><th>Status</th><th>Reject Reason</th><th>Photos</th></tr></thead>
                          <tbody>
                            {dayInspR.length === 0 ? <tr><td colSpan="8">No inspection records found.</td></tr> : dayInspR.map((i) => {
                              const links = parsePhotoLinks(i.photoLinks);
                              return (
                                <tr key={i.id}>
                                  <td>{i.date}</td><td>{i.time}</td><td>{i.customer}</td><td><strong>{i.truckNo}</strong></td><td>{i.trailerNo || "-"}</td>
                                  <td><span className={`badge ${i.status === "Pass" ? "badge-pass" : "badge-reject"}`}>{i.status}</span></td>
                                  <td>{i.rejectReason || "-"}</td>
                                  <td>
                                    {links.length > 0
                                      ? links.map((url, idx) => <a key={url} href={url} target="_blank" rel="noreferrer" style={{ marginRight: "8px" }}>#{idx + 1}</a>)
                                      : i.photos?.length || 0}
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    )}

                    {includePhotosInPdf && ["entry", "exit", "inspection"].includes(reportType) && (
                      <div className="pdf-photo-section" style={{ marginTop: "20px" }}>
                        <h4 style={{ marginBottom: "10px" }}>Attached Gate / Inspection Photos</h4>
                        <div className="pdf-photo-cards">
                          {(reportType === "entry" ? dayEntriesR : reportType === "exit" ? dayExitsR : dayInspR).map((rec) => {
                            const media = getRecordPhotos(rec);
                            if (media.length === 0) return null;
                            return (
                              <div className="pdf-record-card" key={`pdf-${rec.id}`}>
                                <div className="pdf-record-meta">
                                  <strong>{rec.truckNo}</strong> • {rec.date} {rec.inTime || rec.exitTime || rec.time || ""}
                                  {rec.trailerRtaNo ? ` • RTA: ${rec.trailerRtaNo}` : ""}
                                  {rec.customer ? ` • ${rec.customer}` : ""}
                                  {rec.status ? ` • ${rec.status}` : ""}
                                  {rec.rejectReason ? ` (${rec.rejectReason})` : ""}
                                </div>
                                <div className="pdf-photo-grid">
                                  {media.map((m, idx) => (
                                    <div className="pdf-photo-item" key={`${rec.id}-p-${idx}`}>
                                      <img src={m.src} alt={`${rec.truckNo} ${m.label}`} onError={(e) => { e.currentTarget.style.display = "none"; }} />
                                      {m.href ? <a href={m.href} target="_blank" rel="noreferrer">{m.label}</a> : <span>{m.label}</span>}
                                    </div>
                                  ))}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    )}

                    <div className="report-signature-footer">
                      <div>Prepared By: _______________________</div>
                      <div>Control Room: _______________________</div>
                      <div>Security Supervisor: _______________________</div>
                    </div>
                  </div>
                );
              })()}
            </main>
          </div>
        </>
      )}

      <LiveCameraModal
        open={Boolean(cameraTarget && cameraMeta)} title={cameraMeta?.title} maxPhotos={cameraMeta?.max || 10}
        currentCount={cameraMeta?.count || 0} onCapture={handleLiveCapture} onClose={() => setCameraTarget(null)} onError={notify}
      />
      {toast && <div className="toast-msg">{toast}</div>}
    </div>
  );
}
