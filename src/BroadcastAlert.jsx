import { useState } from "react";
import { sendBroadcastAlert } from "./api/sheetsApi";

export default function BroadcastAlert({ user }) {
  const [title, setTitle] = useState("DWC Main Gate Alert");
  const [body, setBody] = useState("");
  const [sending, setSending] = useState(false);
  const [status, setStatus] = useState("");

  async function handleSend(e) {
    e.preventDefault();
    const cleanBody = body.trim();
    if (!cleanBody) {
      setStatus("Please enter a message.");
      return;
    }

    setSending(true);
    setStatus("");
    try {
      const res = await sendBroadcastAlert({
        userId: user?.id,
        password: user?.password,
        title: title.trim() || "DWC Main Gate Alert",
        body: cleanBody,
      });

      if (!res?.ok) {
        throw new Error(res?.error || "Failed to send notification");
      }

      setBody("");
      setStatus("✅ Notification sent to all users!");
    } catch (err) {
      setStatus(`❌ Error: ${err?.message || "Send failed"}`);
    } finally {
      setSending(false);
    }
  }

  return (
    <form
      onSubmit={handleSend}
      style={{
        padding: "16px",
        border: "1px solid #ddd",
        borderRadius: "8px",
        marginTop: "16px",
      }}
    >
      <h3>Broadcast Push Notification</h3>
      <input
        type="text"
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        placeholder="Title"
        style={{ width: "100%", marginBottom: "8px", padding: "8px" }}
      />
      <textarea
        value={body}
        onChange={(e) => setBody(e.target.value)}
        placeholder="Message for all gate phones..."
        rows={3}
        style={{ width: "100%", marginBottom: "8px", padding: "8px" }}
      />
      <button type="submit" disabled={sending}>
        {sending ? "Sending..." : "Send Notification to All Users"}
      </button>
      {status && <p style={{ marginTop: "8px" }}>{status}</p>}
    </form>
  );
}
