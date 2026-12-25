const APPS_SCRIPT_URL = import.meta.env.VITE_APPS_SCRIPT_URL || "";

export const isGoogleBackendConfigured = () =>
  Boolean(APPS_SCRIPT_URL && APPS_SCRIPT_URL.includes("/exec"));

export async function postToGoogle(payload) {
  if (!isGoogleBackendConfigured()) {
    return { ok: false, error: "VITE_APPS_SCRIPT_URL missing" };
  }
  const res = await fetch(APPS_SCRIPT_URL, {
    method: "POST",
    mode: "cors",
    redirect: "follow",
    headers: { "Content-Type": "text/plain;charset=utf-8" },
    body: JSON.stringify(payload),
  });
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    return { ok: false, error: `Non-JSON response: ${text.slice(0, 120)}` };
  }
}

export async function syncFromGoogle(role = "GATE") {
  if (!isGoogleBackendConfigured()) {
    return { ok: false, error: "VITE_APPS_SCRIPT_URL missing" };
  }
  const url = `${APPS_SCRIPT_URL}?mode=sync&role=${encodeURIComponent(role)}&_t=${Date.now()}`;
  const res = await fetch(url, { method: "GET", redirect: "follow" });
  return res.json();
}
