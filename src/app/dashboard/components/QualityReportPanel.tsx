"use client";
import { useRef, useState } from "react";
import { summarizeQualityEvents, type QualityCount } from "@/lib/assistant/qualityReport";
import { createSkarDiagnostics } from "@/lib/voice/diagnostics";

type ReportStatus = { submittedAt: string; expiresAt: string };
export default function QualityReportPanel({ userId, localEnabled }: { userId: string; localEnabled: boolean }) {
  const [preview, setPreview] = useState<QualityCount[]>([]);
  const [consent, setConsent] = useState(false);
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<ReportStatus | null>(null);
  const [canView, setCanView] = useState(false);
  const [aggregate, setAggregate] = useState<{ reporters: number; counts: QualityCount[] } | null>(null);
  const running = useRef(false);
  async function request(method: string, body?: object, admin = false) {
    if (running.current) return;
    running.current = true; setBusy(true); setNotice("");
    try {
      const response = await fetch(`/api/assistant/quality${admin ? "?aggregate=1" : ""}`, { method, cache: "no-store", headers: { "X-Karma-Account": userId, "Content-Type": "application/json" }, ...(body && { body: JSON.stringify(body) }) });
      if (!response.ok) throw new Error("Request failed");
      const data = await response.json();
      if (admin) setAggregate(data);
      else if (method === "DELETE") { setStatus(null); setPreview([]); setConsent(false); setAggregate(null); setNotice("Shared report deleted."); }
      else { setStatus(data.report); if (method === "GET") setCanView(data.canViewAggregate === true); else { setConsent(false); setPreview([]); setNotice("Counts-only report submitted."); } }
    } catch { setNotice("Quality report request failed. Check your connection and account."); if (admin) setAggregate(null); }
    finally { running.current = false; setBusy(false); }
  }
  function prepare() {
    setConsent(false); setNotice("");
    try {
      const diagnostics = createSkarDiagnostics(window.localStorage, userId);
      const rows = diagnostics.enabled() ? summarizeQualityEvents(diagnostics.read()) : [];
      setPreview(rows); if (!rows.length) setNotice("No local diagnostic events to share.");
    } catch { setPreview([]); setNotice("Local diagnostics unavailable."); }
  }
  function submit() {
    if (!localEnabled || !consent || !preview.length) return;
    try { if (!createSkarDiagnostics(window.localStorage, userId).enabled()) { setConsent(false); setPreview([]); return; } }
    catch { return; }
    void request("POST", { consent: true, counts: preview });
  }
  const rows = (counts: QualityCount[]) => <ul className="max-h-40 overflow-auto border border-line rounded p-2">{counts.map(row => <li key={`${row.kind}:${row.outcome}:${row.code}`}>{row.kind} · {row.outcome} · {row.code}: {row.count}</li>)}</ul>;
  return <details className="my-2 border-t border-line pt-2">
    <summary>Share quality diagnostics with Karma developers</summary>
    <p className="my-2 text-ink3">Optional. Only counts of diagnostic outcomes are shared. No chats, audio, task names, correlation IDs or event timestamps. Your account is linked on the server so you can delete your report. Developers see grouped counts, not individual reports. The latest snapshot replaces the previous one and expires after seven days. Turning local diagnostics off does not delete a submitted report.</p>
    <div className="flex flex-wrap gap-2">
      <button type="button" className="chip r-md min-h-9 px-2" disabled={busy || !localEnabled} onClick={prepare}>Review counts</button>
      <button type="button" className="chip r-md min-h-9 px-2" disabled={busy} onClick={() => void request("GET")}>Check shared report</button>
      <button type="button" className="chip r-md min-h-9 px-2" disabled={busy} onClick={() => { if (window.confirm("Delete your shared quality report?")) void request("DELETE"); }}>Delete shared report</button>
    </div>
    {status && <p className="my-2">Last submitted {new Date(status.submittedAt).toLocaleString()}; expires {new Date(status.expiresAt).toLocaleString()}.</p>}
    {localEnabled && preview.length > 0 && <div className="my-2 space-y-2">{rows(preview)}
      <label className="flex items-center gap-2"><input type="checkbox" disabled={busy} checked={consent} onChange={e => setConsent(e.target.checked)} /> I agree to share these counts with Karma developers.</label>
      <button type="button" className="chip r-md min-h-9 px-2" disabled={busy || !consent} onClick={submit}>Submit reviewed report</button>
    </div>}
    {canView && <div className="my-2 space-y-2"><button type="button" disabled={busy} className="chip r-md min-h-9 px-2" onClick={() => void request("GET", undefined, true)}>Developer aggregate</button>
      {aggregate && <><p>{aggregate.reporters} participating accounts. Only buckets shared by at least three accounts are shown.</p>{aggregate.counts.length ? rows(aggregate.counts) : <p>Insufficient reports for grouped counts.</p>}</>}
    </div>}
    {notice && <p role="status" className="my-2">{notice}</p>}
  </details>;
}
