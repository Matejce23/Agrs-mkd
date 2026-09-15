import React, { useEffect, useMemo, useState } from 'react';
import { getRelaunchCampaigns, runRelaunch, getRelaunchStatus, getRelaunchHistory } from '../api.js';

const money = (n) => `$${(Number(n) || 0).toFixed(2)}`;
const roiPct = (n) => `${Math.round(Number(n) || 0)}%`;   // roi already a percentage from the API
const ctrPct = (n) => `${(Number(n) || 0).toFixed(2)}%`;
const profitColor = (n) => (Number(n) > 0 ? '#16a34a' : Number(n) < 0 ? '#dc2626' : 'var(--text)');

// Default relaunch name: strip Skalio's auto-generated tail (last two "-" segments, e.g.
// "-ec9a0f-1106") and replace it with "-ai-rel". The keyword's own dashes are mid-name, so
// dropping exactly the last 2 segments leaves them intact. Re-relaunching an "-ai-rel" name
// strips "-ai-rel" and re-adds it (idempotent).
const relaunchName = (name) => {
  const parts = String(name || '').split('-');
  const base = parts.length > 2 ? parts.slice(0, -2).join('-') : String(name || '');
  return base ? `${base}-ai-rel` : `${name}-ai-rel`;
};

// Feed is encoded in the campaign name (no extra API call needed):
// tarzo -> "-tz-rsoc", mine -> "-mm-rsoc", predicto -> "-prd-rsoc".
const feedOf = (name) => {
  const n = String(name || '');
  if (/-tz-rsoc/i.test(n)) return 'tarzo';
  if (/-mm-rsoc/i.test(n)) return 'mine';
  if (/-prd-rsoc/i.test(n)) return 'predicto';
  if (/-vsm-rsoc/i.test(n)) return 'visymo';
  return 'other';
};
const FEEDS = [['all', 'All'], ['mine', 'Mine'], ['tarzo', 'Tarzo'], ['predicto', 'Predicto'], ['visymo', 'Visymo']];
const RFILTERS = [['all', 'All'], ['no', 'Not Relaunched'], ['yes', 'Relaunched']];
// The list is already filtered to Target-ROAS, but show the actual bid strategy so it's explicit.
const bidLabel = (b) => (/min_roas/i.test(String(b || '')) ? 'TARGET ROAS' : 'LOWEST COST');

const COLS = [
  ['budget', 'Budget', money], ['cost', 'Cost', money], ['revenue', 'Revenue', money],
  ['profit', 'Profit', money], ['roi', 'ROI', roiPct], ['ctr', 'CTR', ctrPct], ['tsRpc', 'ts RPC', money],
];

export default function RelaunchView({ tab = 'list' }) {
  return tab === 'history' ? <HistoryTab /> : <ListTab />;
}

function ListTab() {
  const [campaigns, setCampaigns] = useState(null);   // null = loading
  const [actions, setActions] = useState({});          // campaignId -> 'relaunch' | 'disable_relaunch'
  const [open, setOpen] = useState({});                // campaignId -> expanded
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(false);   // fetching the campaign list (separate from relaunch busy)
  const [result, setResult] = useState(null);
  const [progress, setProgress] = useState(null);   // { done, total } while a relaunch job runs
  const [sort, setSort] = useState({ field: 'roi', dir: 'desc' });
  const [lastDays, setLastDays] = useState(30);     // lookback window for the list (wide, to catch off winners)
  const [statusFilter, setStatusFilter] = useState('all');
  const [feedFilter, setFeedFilter] = useState('all');
  const [relaunchFilter, setRelaunchFilter] = useState('all');
  const [relaunchedIds, setRelaunchedIds] = useState(() => new Set());  // original IDs already relaunched (from history)
  const [notes, setNotes] = useState({});           // campaignId -> editable note (prefilled w/ name)
  const [copied, setCopied] = useState('');         // campaignId whose name was just copied
  const [schedule, setSchedule] = useState('now');  // 'now' | 'tomorrow'
  const [schedH, setSchedH] = useState('10');       // hour (UTC, 0-23) when scheduled for tomorrow
  const [schedM, setSchedM] = useState('00');       // minute (0-59)

  // When scheduling for tomorrow, build the ISO instant the API wants, e.g.
  // "2026-06-15T10:00:00.000Z" — tomorrow's UTC date + the chosen hour:minute. 'now' => undefined.
  function computeStartTime() {
    if (schedule !== 'tomorrow') return undefined;
    const d = new Date(); d.setUTCDate(d.getUTCDate() + 1);
    const yyyy = d.getUTCFullYear(), mm = String(d.getUTCMonth() + 1).padStart(2, '0'), dd = String(d.getUTCDate()).padStart(2, '0');
    const hh = String(Math.max(0, Math.min(23, Number(schedH) || 0))).padStart(2, '0');
    const mi = String(Math.max(0, Math.min(59, Number(schedM) || 0))).padStart(2, '0');
    return `${yyyy}-${mm}-${dd}T${hh}:${mi}:00.000Z`;
  }

  function copyName(e, c) {
    e.stopPropagation();
    try { navigator.clipboard?.writeText(c.name); } catch { /* */ }
    setCopied(c.campaignId);
    setTimeout(() => setCopied((v) => (v === c.campaignId ? '' : v)), 1200);
  }

  async function load(days) {
    const d = days ?? lastDays;
    setCampaigns(null); setErr(''); setLoading(true);
    try {
      const r = await getRelaunchCampaigns(d);
      const cs = r.campaigns || [];
      setCampaigns(cs);
      setNotes((prev) => { const n = { ...prev }; for (const c of cs) if (n[c.campaignId] === undefined) n[c.campaignId] = relaunchName(c.name); return n; });
    } catch (e) { setErr(e.message); setCampaigns([]); } finally { setLoading(false); }
  }
  // Which campaigns have already been relaunched (matched by original campaignId from history).
  async function loadRelaunched() {
    try {
      const h = (await getRelaunchHistory()).history || [];
      setRelaunchedIds(new Set(h.filter((x) => x.ok && x.campaignId).map((x) => x.campaignId)));
    } catch { /* */ }
  }
  // Poll the background relaunch job. Recursive via setTimeout so it also RESUMES after a page
  // refresh (the job lives on the server) — the button keeps saying "Relaunching…".
  async function pollJob() {
    let job;
    try { job = (await getRelaunchStatus()).job; } catch { setTimeout(pollJob, 4000); return; }
    if (!job) { setBusy(false); setProgress(null); return; }
    setProgress({ done: job.done, total: job.total });
    if (job.status === 'running') { setBusy(true); setTimeout(pollJob, 3000); }
    // Keep the already-fetched list in place (no re-fetch) — just refresh the "relaunched" badges.
    else { setBusy(false); setProgress(null); setResult(job.results || []); setActions({}); loadRelaunched(); }
  }
  async function init() {
    // Do NOT auto-fetch campaigns — the list loads only when the user clicks "Fetch campaigns".
    loadRelaunched();
    try { const { job } = await getRelaunchStatus(); if (job) { if (job.status === 'running') setBusy(true); pollJob(); } } catch { /* */ }
  }
  useEffect(() => { init(); }, []);

  const setAction = (id, mode) => setActions((a) => ({ ...a, [id]: a[id] === mode ? undefined : mode }));
  // Set/unset a mode for every currently-shown (filtered) campaign. Toggles: if all shown already
  // have this mode, it clears them; otherwise it selects them all.
  function selectAllShown(mode) {
    setActions((a) => {
      const all = shown.length > 0 && shown.every((c) => a[c.campaignId] === mode);
      const next = { ...a };
      for (const c of shown) next[c.campaignId] = all ? undefined : mode;
      return next;
    });
  }
  const allShownAre = (mode) => shown.length > 0 && shown.every((c) => actions[c.campaignId] === mode);
  const selected = useMemo(() => (campaigns || []).filter((c) => actions[c.campaignId]), [campaigns, actions]);
  const sorted = useMemo(() => {
    const arr = (campaigns || []).slice();
    const s = sort.dir === 'asc' ? 1 : -1;
    arr.sort((a, b) => ((Number(a[sort.field]) || 0) - (Number(b[sort.field]) || 0)) * s);
    return arr;
  }, [campaigns, sort]);
  const toggleSort = (field) => setSort((p) => (p.field === field ? { field, dir: p.dir === 'desc' ? 'asc' : 'desc' } : { field, dir: 'desc' }));
  const sortArrow = (field) => (sort.field === field ? (sort.dir === 'desc' ? ' ↓' : ' ↑') : '');
  const statusCounts = useMemo(() => { const m = { all: (campaigns || []).length }; for (const c of (campaigns || [])) m[c.status] = (m[c.status] || 0) + 1; return m; }, [campaigns]);
  const byStatus = useMemo(() => sorted.filter((c) => statusFilter === 'all' || c.status === statusFilter), [sorted, statusFilter]);
  const feedCounts = useMemo(() => { const m = { all: byStatus.length }; for (const c of byStatus) { const f = feedOf(c.name); m[f] = (m[f] || 0) + 1; } return m; }, [byStatus]);
  const byFeed = useMemo(() => byStatus.filter((c) => feedFilter === 'all' || feedOf(c.name) === feedFilter), [byStatus, feedFilter]);
  const relaunchCounts = useMemo(() => { const yes = byFeed.filter((c) => relaunchedIds.has(c.campaignId)).length; return { all: byFeed.length, yes, no: byFeed.length - yes }; }, [byFeed, relaunchedIds]);
  const shown = useMemo(() => byFeed.filter((c) => relaunchFilter === 'all' || (relaunchFilter === 'yes' ? relaunchedIds.has(c.campaignId) : !relaunchedIds.has(c.campaignId))), [byFeed, relaunchFilter, relaunchedIds]);

  async function launch() {
    if (!selected.length) return;
    const startTime = computeStartTime();
    const when = startTime ? `scheduled for tomorrow ${schedH.padStart(2, '0')}:${schedM.padStart(2, '0')} UTC` : 'they go live immediately';
    if (!window.confirm(`Relaunch ${selected.length} campaign(s) as $1 lowest-cost + value-optimization duplicates (${when})?`)) return;
    setBusy(true); setErr(''); setResult(null); setProgress({ done: 0, total: selected.length });
    const payload = selected.map((c) => ({ campaignId: c.campaignId, name: (notes[c.campaignId] ?? relaunchName(c.name)), mode: actions[c.campaignId] }));
    try {
      await runRelaunch(payload, startTime);   // returns instantly; work runs in the background
      setTimeout(pollJob, 1500);
    } catch (e) { setErr(e.message); setBusy(false); setProgress(null); }
  }

  return (
    <div className="main">
      <div className="page-head">
        <div><h1>AI Relaunch</h1><p>Any campaign with ROI ≥ 2% (any bid strategy, any status — including permanently off). Relaunch a winner as a $1 lowest-cost + value-optimization duplicate so it actually spends.</p></div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          {campaigns && campaigns.length > 0 && <>
            <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>Schedule:</span>
            <Pill active={schedule === 'now'} onClick={() => setSchedule('now')}>Now</Pill>
            <Pill active={schedule === 'tomorrow'} onClick={() => setSchedule('tomorrow')}>Tomorrow</Pill>
            {schedule === 'tomorrow' && (
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }} title="Time of day tomorrow, in UTC (24h)">
                <input type="number" min="0" max="23" value={schedH}
                  onChange={(e) => setSchedH(String(Math.max(0, Math.min(23, Number(e.target.value) || 0))))}
                  style={{ width: 46, padding: '4px 6px', borderRadius: 6, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text)', font: 'inherit', fontSize: 13, textAlign: 'center' }} />
                <span style={{ fontWeight: 700 }}>:</span>
                <input type="number" min="0" max="59" value={schedM}
                  onChange={(e) => setSchedM(String(Math.max(0, Math.min(59, Number(e.target.value) || 0))).padStart(2, '0'))}
                  style={{ width: 46, padding: '4px 6px', borderRadius: 6, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text)', font: 'inherit', fontSize: 13, textAlign: 'center' }} />
                <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>UTC</span>
              </span>
            )}
            <span style={{ fontSize: 13, color: 'var(--text-muted)', marginLeft: 4 }}>{selected.length} selected</span>
          </>}
          {campaigns && campaigns.length > 0 && (
            <button className="btn primary" onClick={launch} disabled={busy || selected.length === 0}>
              {busy ? (progress ? `Relaunching ${progress.done}/${progress.total}…` : 'Relaunching…') : `Launch (${selected.length})`}
            </button>
          )}
          <button className="btn" onClick={() => load(lastDays)} disabled={busy || loading}>↻ Refresh</button>
        </div>
      </div>

      {err && <div style={{ color: 'var(--danger)', fontSize: 13, marginBottom: 12 }}>{err}</div>}

      {result && (
        <div className="stat" style={{ marginBottom: 16 }}>
          <div style={{ fontWeight: 600, marginBottom: 6 }}>Relaunch results</div>
          {result.map((r, i) => (
            <div key={i} style={{ fontSize: 13, color: 'var(--text-muted)' }}>
              {r.ok ? '✓' : '✗'} {r.name} — {r.mode === 'disable_relaunch' ? 'disabled + relaunched' : 'relaunched'}{r.ok ? ` → ${r.newCampaignName || r.newCampaignId}` : ` (${r.error})`}
            </div>
          ))}
        </div>
      )}

      {campaigns === null && <div style={{ color: 'var(--text-muted)', fontSize: 13 }}>Set the lookback window and click <b>Fetch campaigns</b> to load winners (ROI ≥ 2%).</div>}
      {campaigns && campaigns.length === 0 && <div style={{ color: 'var(--text-muted)', fontSize: 13 }}>No campaigns with ROI ≥ 2% in the last {lastDays} days.</div>}

      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, marginBottom: 12 }}>
        <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>Last</span>
        <input type="number" min="1" max="365" value={lastDays}
          onChange={(e) => setLastDays(Math.max(1, Math.min(365, Number(e.target.value) || 1)))}
          onKeyDown={(e) => { if (e.key === 'Enter') load(lastDays); }}
          style={{ width: 60, padding: '5px 8px', borderRadius: 8, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text)', font: 'inherit', fontSize: 13 }} />
        <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>days</span>
        <button className="btn primary" onClick={() => load(lastDays)} disabled={loading} style={{ padding: '5px 11px' }}>{loading ? 'Fetching…' : (campaigns === null ? 'Fetch campaigns' : '↻ Fetch')}</button>

        {campaigns && campaigns.length > 0 && <>
          <span style={{ fontSize: 12, color: 'var(--text-muted)', marginLeft: 10 }}>Sort:</span>
          {[['roi', 'ROI'], ['cost', 'Cost']].map(([field, label]) => (
            <Pill key={field} active={sort.field === field} onClick={() => toggleSort(field)}>{label}{sortArrow(field)}</Pill>
          ))}
          <span style={{ fontSize: 12, color: 'var(--text-muted)', marginLeft: 10 }}>Status:</span>
          {[['all', 'All'], ['ACTIVE', 'Active'], ['PAUSED', 'Paused'], ['Permanently Off', 'Permanently Off']].map(([val, label]) => (
            <Pill key={val} active={statusFilter === val} onClick={() => setStatusFilter(val)}>{label} ({statusCounts[val] || 0})</Pill>
          ))}
          <span style={{ fontSize: 12, color: 'var(--text-muted)', marginLeft: 10 }}>Feed:</span>
          {FEEDS.map(([val, label]) => (
            <Pill key={val} active={feedFilter === val} onClick={() => setFeedFilter(val)}>{label} ({feedCounts[val] || 0})</Pill>
          ))}
          <span style={{ fontSize: 12, color: 'var(--text-muted)', marginLeft: 10 }}>Relaunched:</span>
          {RFILTERS.map(([val, label]) => (
            <Pill key={val} active={relaunchFilter === val} onClick={() => setRelaunchFilter(val)}>{label} ({relaunchCounts[val] || 0})</Pill>
          ))}
          <span style={{ fontSize: 12, color: 'var(--text-muted)', marginLeft: 10 }}>Select all ({shown.length}):</span>
          <Pill active={allShownAre('disable_relaunch')} onClick={() => selectAllShown('disable_relaunch')}>Disable &amp; relaunch</Pill>
          <Pill active={allShownAre('relaunch')} onClick={() => selectAllShown('relaunch')}>Relaunch</Pill>
        </>}
      </div>

      {campaigns && campaigns.length > 0 && shown.length === 0 && <div style={{ color: 'var(--text-muted)', fontSize: 13, marginBottom: 8 }}>No campaigns with this status. Try another status filter or a longer window.</div>}

      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        {shown.map((c) => {
          const act = actions[c.campaignId];
          const expanded = !!open[c.campaignId];
          return (
            <div key={c.campaignId} style={{ background: 'var(--surface)', border: '1px solid ' + (act ? 'var(--accent)' : 'var(--border)'), borderRadius: 'var(--radius)', overflow: 'hidden' }}>
              <div onClick={() => setOpen((o) => ({ ...o, [c.campaignId]: !o[c.campaignId] }))}
                title="Click to show/hide the per-day breakdown"
                style={{ padding: '12px 14px', display: 'flex', flexDirection: 'column', gap: 8, cursor: 'pointer' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <span style={{ color: 'var(--text-muted)', fontSize: 13, width: 14 }}>{expanded ? '▾' : '▸'}</span>
                  <span onClick={(e) => copyName(e, c)} title="Click to copy the campaign name"
                    style={{ fontWeight: 600, fontSize: 13.5, flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', cursor: 'copy' }}>{c.name}</span>
                  {copied === c.campaignId && <span style={{ fontSize: 11, fontWeight: 700, color: '#16a34a', whiteSpace: 'nowrap' }}>Copied ✓</span>}
                  {relaunchedIds.has(c.campaignId) && <span title="You've already relaunched this campaign" style={{ fontSize: 10, fontWeight: 700, letterSpacing: '.3px', padding: '1px 7px', borderRadius: 999, background: 'rgba(22,163,74,.15)', color: '#16a34a', whiteSpace: 'nowrap' }}>RELAUNCHED</span>}
                  <span style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>{c.daysRunning}d running</span>
                  <label onClick={(e) => e.stopPropagation()} style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 12, cursor: 'pointer', whiteSpace: 'nowrap' }}>
                    <input type="checkbox" checked={act === 'disable_relaunch'} onChange={() => setAction(c.campaignId, 'disable_relaunch')} /> Disable &amp; relaunch
                  </label>
                  <label onClick={(e) => e.stopPropagation()} style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 12, cursor: 'pointer', whiteSpace: 'nowrap' }}>
                    <input type="checkbox" checked={act === 'relaunch'} onChange={() => setAction(c.campaignId, 'relaunch')} /> Relaunch
                  </label>
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 14, paddingLeft: 24 }}>
                  {COLS.map(([k, label, fmt]) => (
                    <span key={k} style={{ fontSize: 12 }}>
                      <span style={{ color: 'var(--text-muted)' }}>{label} </span>
                      <b style={{ color: k === 'profit' ? profitColor(c.profit) : k === 'roi' ? profitColor(c.roi) : k === 'cost' ? '#3b82f6' : 'var(--text)' }}>{fmt(c[k])}</b>
                    </span>
                  ))}
                  {(() => { const troas = /min_roas/i.test(String(c.bidStrategy || '')); return (
                    <span style={{ fontSize: 10.5, fontWeight: 700, letterSpacing: '.3px', padding: '1px 7px', borderRadius: 999, background: troas ? 'rgba(37,99,235,.15)' : 'rgba(234,179,8,.18)', color: troas ? '#2563eb' : '#a16207' }}>{bidLabel(c.bidStrategy)}</span>
                  ); })()}
                </div>
                <div onClick={(e) => e.stopPropagation()} style={{ display: 'flex', alignItems: 'center', gap: 8, paddingLeft: 24 }}>
                  <span style={{ fontSize: 11.5, color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>Note:</span>
                  <input value={notes[c.campaignId] ?? relaunchName(c.name)} onChange={(e) => setNotes((n) => ({ ...n, [c.campaignId]: e.target.value }))}
                    title="The new campaign's name. Add e.g. ' - relaunch' so you can tell it apart."
                    style={{ flex: 1, minWidth: 0, padding: '5px 8px', borderRadius: 6, border: '1px solid var(--border)', background: 'var(--surface-2)', color: 'var(--text)', font: 'inherit', fontSize: 12 }} />
                </div>
              </div>

              {expanded && (
                <div style={{ borderTop: '1px solid var(--border)', padding: '10px 14px', overflowX: 'auto' }}>
                  <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
                    <thead>
                      <tr style={{ color: 'var(--text-muted)', textAlign: 'right' }}>
                        <th style={{ textAlign: 'left', padding: '4px 8px' }}>Date</th>
                        {COLS.map(([k, label]) => <th key={k} style={{ padding: '4px 8px' }}>{label}</th>)}
                      </tr>
                    </thead>
                    <tbody>
                      {(c.days || []).map((d, i) => (
                        <tr key={i} style={{ textAlign: 'right', borderTop: '1px solid var(--border)' }}>
                          <td style={{ textAlign: 'left', padding: '4px 8px', color: 'var(--text-muted)' }}>{d.date}</td>
                          {COLS.map(([k, , fmt]) => <td key={k} style={{ padding: '4px 8px', color: k === 'profit' ? profitColor(d.profit) : k === 'roi' ? profitColor(d.roi) : k === 'cost' ? '#3b82f6' : 'var(--text)' }}>{fmt(d[k])}</td>)}
                        </tr>
                      ))}
                      {(!c.days || c.days.length === 0) && <tr><td colSpan={COLS.length + 1} style={{ padding: '6px 8px', color: 'var(--text-muted)' }}>No per-day data.</td></tr>}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          );
        })}
      </div>

      {busy && <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 12 }}>Relaunch is running in the background — safe to leave or refresh this page.</div>}
    </div>
  );
}

function HistoryTab() {
  const [history, setHistory] = useState(null);
  const [err, setErr] = useState('');
  useEffect(() => { (async () => { try { setHistory((await getRelaunchHistory()).history || []); } catch (e) { setErr(e.message); setHistory([]); } })(); }, []);

  return (
    <div className="main">
      <div className="page-head"><div><h1>Relaunch History</h1><p>Every relaunch you ran, and which option you chose.</p></div></div>
      {err && <div style={{ color: 'var(--danger)', fontSize: 13, marginBottom: 12 }}>{err}</div>}
      {history === null && <div style={{ color: 'var(--text-muted)', fontSize: 13 }}>Loading…</div>}
      {history && history.length === 0 && <div style={{ color: 'var(--text-muted)', fontSize: 13 }}>No relaunches yet.</div>}
      {history && history.length > 0 && (
        <div className="stat">
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
            <thead>
              <tr style={{ color: 'var(--text-muted)', textAlign: 'left' }}>
                <th style={{ padding: '6px 8px' }}>When</th>
                <th style={{ padding: '6px 8px' }}>Campaign</th>
                <th style={{ padding: '6px 8px' }}>Option</th>
                <th style={{ padding: '6px 8px' }}>Result</th>
              </tr>
            </thead>
            <tbody>
              {history.map((h, i) => (
                <tr key={i} style={{ borderTop: '1px solid var(--border)' }}>
                  <td style={{ padding: '6px 8px', color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>{new Date(h.at).toLocaleString()}</td>
                  <td style={{ padding: '6px 8px' }}>{h.name}</td>
                  <td style={{ padding: '6px 8px' }}>{h.mode === 'disable_relaunch' ? 'Disable & relaunch' : 'Relaunch'}</td>
                  <td style={{ padding: '6px 8px', color: h.ok ? '#16a34a' : 'var(--danger)' }}>{h.ok ? `✓ ${h.newCampaignName || h.newCampaignId || 'done'}` : `✗ ${h.error || 'failed'}`}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function Pill({ active, onClick, children }) {
  return (
    <button onClick={onClick} style={{
      fontSize: 12.5, padding: '5px 11px', borderRadius: 999, cursor: 'pointer',
      border: '1px solid ' + (active ? 'var(--accent)' : 'var(--border)'),
      background: active ? 'var(--accent)' : 'transparent', color: active ? '#fff' : 'var(--text)',
    }}>{children}</button>
  );
}
