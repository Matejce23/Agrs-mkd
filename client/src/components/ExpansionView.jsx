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
  const [breakdown, setBreakdown] = useState({});   // campaignId -> countries[]

  async function load() {
    setErr(''); setBusy('load');
    try { setRows((await getExpansionCampaigns()).campaigns || []); }
    catch (e) { setErr(e.message); }
    finally { setBusy(''); }
  }
  useEffect(() => { load(); }, []);

  async function doBreakdown(c) {
    setBusy('bd:' + c.campaignId);
    try { const r = await expansionBreakdown({ campaignId: c.campaignId, fbCampaignId: c.fbCampaignId, startDate: c.createdTime ? String(c.createdTime).slice(0, 10) : undefined }); setBreakdown((m) => ({ ...m, [c.campaignId]: r.countries || [] })); }
    catch (e) { setErr(e.message); }
    finally { setBusy(''); }
  }
  async function doProbe(c) {
    setBusy('pr:' + c.campaignId);
    try { await expansionProbe({ campaignId: c.campaignId, fbCampaignId: c.fbCampaignId, name: c.name }); }
    catch (e) { setErr(e.message); }
    finally { setBusy(''); }
  }

  const th = { textAlign: 'left', fontSize: 11, color: 'var(--text-muted)', fontWeight: 600, padding: '6px 10px', borderBottom: '1px solid var(--border)', whiteSpace: 'nowrap' };
  const td = { fontSize: 12.5, padding: '8px 10px', borderBottom: '1px solid var(--border)', verticalAlign: 'middle' };

  return (
    <div>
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
              <th style={th}>ROI</th><th style={th}>TS RPC</th><th style={th}>CTR</th><th style={th}></th>
            </tr>
          </thead>
          <tbody>
            {rows == null && <tr><td style={td} colSpan={10}>Loading…</td></tr>}
            {rows && rows.length === 0 && <tr><td style={td} colSpan={10}>No campaigns match (running ≥ 2 days & ROI ≥ 20%).</td></tr>}
            {rows && rows.map((c) => {
              const img = firstImg(c.images);
              const bd = breakdown[c.campaignId];
              return (
                <React.Fragment key={c.campaignId || c.name}>
                  <tr>
                    <td style={td}>{img ? <img src={img} alt="" onClick={() => setLightbox(img)} style={{ width: 40, height: 40, objectFit: 'cover', borderRadius: 6, cursor: 'pointer', border: '1px solid var(--border)' }} /> : <span style={{ color: 'var(--text-muted)' }}>—</span>}</td>
                    <td style={{ ...td, maxWidth: 320 }}><div style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={c.name}>{c.name || '(unnamed)'}</div></td>
                    <td style={td}>{c.feed || '—'}</td>
                    <td style={td}>{money(c.cost)}</td>
                    <td style={td}>{money(c.revenue)}</td>
                    <td style={{ ...td, color: c.profit >= 0 ? 'var(--success, #16a34a)' : 'var(--danger)' }}>{money(c.profit)}</td>
                    <td style={{ ...td, fontWeight: 700, color: c.roi >= 0 ? 'var(--success, #16a34a)' : 'var(--danger)' }}>{pct(c.roi)}</td>
                    <td style={td}>{(Number(c.tsRpc) || 0).toFixed(2)}</td>
                    <td style={td}>{pct(c.ctr)}</td>
                    <td style={{ ...td, whiteSpace: 'nowrap' }}>
                      <button className="btn" style={{ padding: '3px 9px', fontSize: 11.5 }} onClick={() => doBreakdown(c)} disabled={!!busy}>{busy === 'bd:' + c.campaignId ? '…' : 'Breakdown'}</button>{' '}
                      <button className="btn" style={{ padding: '3px 9px', fontSize: 11.5 }} onClick={() => doProbe(c)} disabled={!!busy}>{busy === 'pr:' + c.campaignId ? '…' : 'Probe'}</button>
                    </td>
                  </tr>
                  {bd && (
                    <tr><td style={{ ...td, background: 'var(--surface-2)' }} colSpan={10}>
                      {bd.length === 0 ? <span style={{ color: 'var(--text-muted)' }}>No countries with ROI ≥ 1%.</span>
                        : <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>{bd.map((x) => (
                          <span key={x.country} style={{ fontSize: 12, padding: '3px 8px', borderRadius: 999, border: '1px solid var(--border)' }}>
                            {x.country} · <b style={{ color: x.roi >= 0 ? 'var(--success, #16a34a)' : 'var(--danger)' }}>{pct(x.roi)}</b> · {money(x.cost)}
                          </span>))}</div>}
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
