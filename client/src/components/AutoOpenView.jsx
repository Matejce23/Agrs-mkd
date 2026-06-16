import React, { useEffect, useRef, useState } from 'react';
import { autoOpenRun, autoOpenStatus } from '../api.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const INPUT = { padding: '9px 11px', border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)', background: 'var(--bg)', color: 'var(--text)', fontSize: 14 };
function localToday() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// Auto Open Articles — warm the RSOC ad widget by opening each campaign's landing page in a real
// browser tab (the page JS fires Google's ad request), N at a time, auto-closing after a dwell.
export default function AutoOpenView() {
  const today = localToday();
  const [from, setFrom] = useState(today);
  const [to, setTo] = useState(today);
  const [tabs, setTabs] = useState(5);
  const [dwell, setDwell] = useState(8);
  const [foreground, setForeground] = useState(false);   // watch tabs (front) vs background

  const [phase, setPhase] = useState('idle');   // idle | gathering | opening | done | error
  const [counts, setCounts] = useState(null);
  const [urls, setUrls] = useState([]);
  const [opened, setOpened] = useState(0);
  const [blocked, setBlocked] = useState(0);
  const [error, setError] = useState('');
  const cancelRef = useRef(false);

  useEffect(() => () => { cancelRef.current = true; }, []);

  async function warmTabs(list, n, dwellSec) {
    setPhase('opening'); setOpened(0); setBlocked(0);
    const N = Math.max(1, Math.min(Number(n) || 5, 40));
    const dwellMs = Math.max(1, Number(dwellSec) || 8) * 1000;
    let blk = 0;
    for (let i = 0; i < list.length && !cancelRef.current; i += N) {
      const batch = list.slice(i, i + N);
      // NOTE: no 'noopener' — we need the handle to close the tab after it loads.
      const wins = batch.map((u) => { try { return window.open(u, '_blank'); } catch { return null; } });
      const justBlocked = wins.filter((w) => !w).length;
      blk += justBlocked; setBlocked(blk);
      // Don't sit on each new tab: blur it so Chrome doesn't keep you focused on the article page.
      wins.forEach((w) => { try { w && w.blur(); } catch { /* */ } });
      // "Watch tabs" = you're watching from the dashboard: snap focus back to the dashboard so the
      // tabs appear in the tab strip (visible, clickable) but Chrome never jumps you INTO each one.
      // Unchecked = you're in another window (YouTube etc.): leave focus alone entirely.
      if (foreground) { try { window.focus(); } catch { /* */ } }
      setOpened((x) => x + batch.length);
      await sleep(dwellMs);
      wins.forEach((w) => { try { w && w.close(); } catch { /* */ } });
    }
    setPhase('done');
  }

  async function run() {
    setError(''); setCounts(null); setUrls([]); setOpened(0); setBlocked(0);
    cancelRef.current = false;
    setPhase('gathering');
    try {
      await autoOpenRun({ from, to });
      // poll until the background gather finishes
      for (;;) {
        if (cancelRef.current) return;
        await sleep(1500);
        const { job } = await autoOpenStatus();
        if (!job) { setError('Gather job expired — try again.'); setPhase('error'); return; }
        if (job.status === 'error') { setError(job.error || 'Failed to gather URLs.'); setPhase('error'); return; }
        if (job.status === 'done') {
          setCounts(job.counts || null); setUrls(job.urls || []);
          if (!job.urls || !job.urls.length) { setPhase('done'); return; }
          await warmTabs(job.urls, tabs, dwell);
          return;
        }
      }
    } catch (e) { setError(e.message); setPhase('error'); }
  }

  function stop() { cancelRef.current = true; setPhase('done'); }

  const busy = phase === 'gathering' || phase === 'opening';
  const pct = urls.length ? Math.round((opened / urls.length) * 100) : 0;

  return (
    <div className="main">
      <div className="page-head">
        <div>
          <h1>Auto Open Articles</h1>
          <p>Open each completed campaign's article page to warm Google's ad widget before traffic hits a cold page. Opens real tabs, {`${tabs}`} at a time, each closing after {`${dwell}`}s.</p>
        </div>
      </div>

      <div className="stat" style={{ maxWidth: 760 }}>
        <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', alignItems: 'flex-end' }}>
          <Field label="From">
            <input type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} disabled={busy} style={INPUT} />
          </Field>
          <Field label="To">
            <input type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} disabled={busy} style={INPUT} />
          </Field>
          <Field label="Tabs at once">
            <input type="number" min={1} max={40} value={tabs} onChange={(e) => setTabs(e.target.value)} disabled={busy} style={{ ...INPUT, width: 90 }} />
          </Field>
          <Field label="Seconds per tab">
            <input type="number" min={1} max={60} value={dwell} onChange={(e) => setDwell(e.target.value)} disabled={busy} style={{ ...INPUT, width: 110 }} />
          </Field>
          <label style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 13, cursor: busy ? 'default' : 'pointer', paddingBottom: 8 }}>
            <input type="checkbox" checked={foreground} onChange={(e) => setForeground(e.target.checked)} disabled={busy} />
            Watch from dashboard (don't switch into each tab)
          </label>
          {!busy
            ? <button className="btn primary" onClick={run}>Run</button>
            : <button className="btn" onClick={stop}>Stop</button>}
        </div>

        <div style={{ marginTop: 14, fontSize: 12.5, color: 'var(--text-muted)', lineHeight: 1.5 }}>
          ⚠️ Your browser must <b>allow pop-ups for this site</b> (one-time): when prompted, choose “Always allow”. Otherwise only the first tab opens. Tabs are normal (not incognito) and close themselves automatically.
        </div>
      </div>

      {(phase !== 'idle') && (
        <div className="stat" style={{ marginTop: 14, maxWidth: 760 }}>
          {phase === 'gathering' && <div style={{ fontSize: 14 }}>⏳ Gathering article URLs (reading campaign logs + resolving landing pages)…</div>}

          {phase === 'error' && <div style={{ fontSize: 14, color: 'var(--danger)' }}>❌ {error}</div>}

          {counts && (
            <div style={{ display: 'flex', gap: 18, flexWrap: 'wrap', fontSize: 13, marginBottom: phase === 'opening' || phase === 'done' ? 12 : 0 }}>
              <Stat label="Completed campaigns" value={counts.completed} />
              <Stat label="Manual (stored)" value={counts.manual} />
              <Stat label="AI (resolved)" value={counts.ai} />
              <Stat label="Unresolved" value={counts.unresolved} />
              <Stat label="URLs to warm" value={counts.total} />
            </div>
          )}

          {(phase === 'opening' || phase === 'done') && urls.length > 0 && (
            <div>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, marginBottom: 6 }}>
                <span>{phase === 'opening' ? 'Warming…' : '✅ Done'} {opened}/{urls.length}{blocked ? ` · ${blocked} blocked (allow pop-ups)` : ''}</span>
                <span>{pct}%</span>
              </div>
              <div style={{ height: 8, background: 'var(--surface-2)', borderRadius: 6, overflow: 'hidden' }}>
                <div style={{ width: `${pct}%`, height: '100%', background: 'var(--accent)', transition: 'width .3s' }} />
              </div>
            </div>
          )}

          {phase === 'done' && urls.length === 0 && counts && (
            <div style={{ fontSize: 14 }}>No article URLs found for {from === to ? from : `${from} → ${to}`}. Nothing to warm.</div>
          )}
        </div>
      )}
    </div>
  );
}

function Field({ label, children }) {
  return (
    <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12, color: 'var(--text-muted)' }}>
      <span>{label}</span>
      {children}
    </label>
  );
}
function Stat({ label, value }) {
  return (
    <span style={{ display: 'flex', flexDirection: 'column' }}>
      <b style={{ fontSize: 18, color: 'var(--text)' }}>{value ?? 0}</b>
      <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>{label}</span>
    </span>
  );
}
