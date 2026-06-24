import React, { useEffect, useState } from 'react';
import { getExpansionCampaigns, expansionBreakdown, expansionProbe } from '../api.js';

// AI Expansion — Phase 1 foundation (mat/tale, test). Lists the buyer's own campaigns (running >= 2 days,
// overall ROI >= 20%) with images + core metrics, and lets you fire a country breakdown / probe whose full
// API responses are logged in Render ([expansion] …). Expansion actions themselves arrive in Phase 2.
const pct = (r) => `${(Number(r) * 100).toFixed(0)}%`;
const money = (n) => `$${(Number(n) || 0).toFixed(2)}`;
const firstImg = (images) => Array.isArray(images) ? images[0] : (typeof images === 'string' ? images.split(',')[0] : null);

export default function ExpansionView() {
  const [rows, setRows] = useState(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState('');
  const [lightbox, setLightbox] = useState(null);
  const [breakdown, setBreakdown] = useState({});   // fbId -> countries[]
  const [copied, setCopied] = useState('');

  function copyName(c) {
    try { navigator.clipboard.writeText(c.name || ''); setCopied(c.fbId); setTimeout(() => setCopied(''), 1200); } catch { /* */ }
  }

  async function load() {
    setErr(''); setBusy('load');
    try { setRows((await getExpansionCampaigns()).campaigns || []); }
    catch (e) { setErr(e.message); }
    finally { setBusy(''); }
  }
  useEffect(() => { load(); }, []);

  async function doBreakdown(c) {
    setBusy('bd:' + c.fbId);
    // Window = campaign start (today − daysRunning) → today, so per-country ROI reflects its whole run.
    const days = Math.max(1, Number(c.daysRunning) || 14);
    const startDate = new Date(Date.now() - days * 86400000).toISOString().slice(0, 10);
    try { const r = await expansionBreakdown({ fbId: c.fbId, startDate }); setBreakdown((m) => ({ ...m, [c.fbId]: r.countries || [] })); }
    catch (e) { setErr(e.message); }
    finally { setBusy(''); }
  }
  async function doProbe(c) {
    setBusy('pr:' + c.fbId);
    try { await expansionProbe({ fbId: c.fbId, uuid: c.uuid, name: c.name }); }
    catch (e) { setErr(e.message); }
    finally { setBusy(''); }
  }

  const th = { textAlign: 'left', fontSize: 11, color: 'var(--text-muted)', fontWeight: 600, padding: '6px 10px', borderBottom: '1px solid var(--border)', whiteSpace: 'nowrap' };
  const td = { fontSize: 12.5, padding: '8px 10px', borderBottom: '1px solid var(--border)', verticalAlign: 'middle' };

  return (
    <div className="main">
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 12 }}>
        <h1>AI Expansion</h1>
        <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>test — mat/tale only · running ≥ 2 days · overall ROI ≥ 20%</span>
        <button className="btn" style={{ marginLeft: 'auto' }} onClick={load} disabled={!!busy}>{busy === 'load' ? 'Loading…' : 'Refresh'}</button>
      </div>
      <p style={{ color: 'var(--text-muted)', fontSize: 13, marginTop: 4 }}>
        Phase 1 foundation. Open this page (or click Probe / Breakdown) and the full API responses are written to Render logs as <code>[expansion] …</code> — send those over and I'll wire the expansion actions next.
      </p>

      {err && <div style={{ color: 'var(--danger)', fontSize: 13, margin: '10px 0' }}>{err}</div>}

      <div className="stat" style={{ padding: 0, overflow: 'auto', marginTop: 12 }}>
        <table style={{ width: '100%', borderCollapse: 'collapse' }}>
          <thead>
            <tr>
              <th style={th}>Creative</th><th style={th}>Campaign</th><th style={th}>Feed</th>
              <th style={th}>Cost</th><th style={th}>Rev</th><th style={th}>Profit</th>
              <th style={th}>ROI</th><th style={th}>TS RPC</th><th style={th}>CTR</th><th style={th}>Days</th><th style={th}></th>
            </tr>
          </thead>
          <tbody>
            {rows == null && <tr><td style={td} colSpan={11}>Loading…</td></tr>}
            {rows && rows.length === 0 && <tr><td style={td} colSpan={11}>No campaigns match (running ≥ 2 days & ROI ≥ 20%).</td></tr>}
            {rows && rows.map((c) => {
              const img = firstImg(c.images);
              const bd = breakdown[c.fbId];
              return (
                <React.Fragment key={c.fbId || c.name}>
                  <tr>
                    <td style={td}>{img ? <img src={img} alt="" onClick={() => setLightbox(img)} style={{ width: 40, height: 40, objectFit: 'cover', borderRadius: 6, cursor: 'pointer', border: '1px solid var(--border)' }} /> : <span style={{ color: 'var(--text-muted)' }}>—</span>}</td>
                    <td style={{ ...td, maxWidth: 340 }}>
                      <div onClick={() => copyName(c)} title="Click to copy name" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', cursor: 'pointer' }}>
                        {c.name || '(unnamed)'}{copied === c.fbId && <span style={{ marginLeft: 6, color: 'var(--success, #16a34a)', fontSize: 11 }}>Copied!</span>}
                      </div>
                    </td>
                    <td style={td}>{c.feed || '—'}</td>
                    <td style={td}>{money(c.cost)}</td>
                    <td style={td}>{money(c.revenue)}</td>
                    <td style={{ ...td, color: c.profit >= 0 ? 'var(--success, #16a34a)' : 'var(--danger)' }}>{money(c.profit)}</td>
                    <td style={{ ...td, fontWeight: 700, color: c.roi >= 0 ? 'var(--success, #16a34a)' : 'var(--danger)' }}>{pct(c.roi)}</td>
                    <td style={td}>{(Number(c.tsRpc) || 0).toFixed(2)}</td>
                    <td style={td}>{pct(c.ctr)}</td>
                    <td style={td}>{c.daysRunning}d</td>
                    <td style={{ ...td, whiteSpace: 'nowrap' }}>
                      <button className="btn" style={{ padding: '3px 9px', fontSize: 11.5 }} onClick={() => doBreakdown(c)} disabled={!!busy}>{busy === 'bd:' + c.fbId ? '…' : 'Breakdown'}</button>{' '}
                      <button className="btn" style={{ padding: '3px 9px', fontSize: 11.5 }} onClick={() => doProbe(c)} disabled={!!busy}>{busy === 'pr:' + c.fbId ? '…' : 'Probe'}</button>
                    </td>
                  </tr>
                  {bd && (
                    <tr><td style={{ ...td, background: 'var(--surface-2)' }} colSpan={11}>
                      {bd.length === 0 ? <span style={{ color: 'var(--text-muted)' }}>No countries with ROI ≥ 1%.</span>
                        : <table style={{ borderCollapse: 'collapse', fontSize: 12 }}>
                          <thead><tr>{['Country', 'Cost', 'Rev', 'Profit', 'ROI'].map((h) => <th key={h} style={{ textAlign: 'left', padding: '2px 18px 4px 0', color: 'var(--text-muted)', fontWeight: 600 }}>{h}</th>)}</tr></thead>
                          <tbody>{bd.map((x) => (
                            <tr key={x.country}>
                              <td style={{ padding: '2px 18px 2px 0', fontWeight: 600 }}>{x.country}</td>
                              <td style={{ padding: '2px 18px 2px 0' }}>{money(x.cost)}</td>
                              <td style={{ padding: '2px 18px 2px 0' }}>{money(x.revenue)}</td>
                              <td style={{ padding: '2px 18px 2px 0', color: x.profit >= 0 ? 'var(--success, #16a34a)' : 'var(--danger)' }}>{money(x.profit)}</td>
                              <td style={{ padding: '2px 18px 2px 0', fontWeight: 700, color: x.roi >= 0 ? 'var(--success, #16a34a)' : 'var(--danger)' }}>{pct(x.roi)}</td>
                            </tr>))}</tbody>
                        </table>}
                    </td></tr>
                  )}
                </React.Fragment>
              );
            })}
          </tbody>
        </table>
      </div>

      {lightbox && (
        <div onClick={() => setLightbox(null)} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.7)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 80, padding: 30 }}>
          <img src={lightbox} alt="" style={{ maxWidth: '90%', maxHeight: '90%', borderRadius: 8 }} />
        </div>
      )}
    </div>
  );
}
