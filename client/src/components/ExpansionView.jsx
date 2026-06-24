import React, { useEffect, useState } from 'react';
import { getExpansionCampaigns, expansionBreakdown, expansionRun, getActiveJob } from '../api.js';

// AI Expansion (mat/tale, test). Lists the buyer's own campaigns (running ≥ 2 days, overall ROI ≥ 20%)
// and fires structural expansions (Duplicate N / DD-FB / DD-IG / Country) onto the SHARED launch queue.
const pct = (r) => `${(Number(r) * 100).toFixed(0)}%`;
const money = (n) => `$${(Number(n) || 0).toFixed(2)}`;
const SINGLE_SET = ['US', 'CA', 'AU', 'GB', 'NZ', 'IE'];   // countries that also get a one-per-country launch
const flag = (cc) => { const s = String(cc || '').toUpperCase(); return /^[A-Z]{2}$/.test(s) ? s.replace(/./g, (ch) => String.fromCodePoint(127397 + ch.charCodeAt(0))) : '🌐'; };
const roiBadge = (roi) => ({ display: 'inline-block', minWidth: 52, textAlign: 'center', padding: '2px 8px', borderRadius: 999, fontWeight: 700, fontSize: 11.5, color: roi >= 0 ? '#16a34a' : '#dc2626', background: roi >= 0 ? 'rgba(22,163,74,0.12)' : 'rgba(220,38,38,0.12)' });

const blankExp = () => ({ open: false, duplicates: '', ddfb: false, ddig: false, multi: [], single: [] });
const countExp = (e) => (Math.max(0, Number(e.duplicates) || 0)) + (e.ddfb ? 1 : 0) + (e.ddig ? 1 : 0) + (e.multi.length ? 1 : 0) + e.single.length;
const toggle = (arr, v) => arr.includes(v) ? arr.filter((x) => x !== v) : [...arr, v];

export default function ExpansionView() {
  const [rows, setRows] = useState(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState('');
  const [lightbox, setLightbox] = useState(null);
  const [breakdown, setBreakdown] = useState({});   // fbId -> countries[]
  const [exp, setExp] = useState({});                // fbId -> expansion selection
  const [copied, setCopied] = useState('');
  const [job, setJob] = useState(null);
  const [note, setNote] = useState('');

  const getExp = (id) => exp[id] || blankExp();
  const setExpFor = (id, patch) => setExp((m) => ({ ...m, [id]: { ...getExp(id), ...patch } }));

  function copyName(c) { try { navigator.clipboard.writeText(c.name || ''); setCopied(c.fbId); setTimeout(() => setCopied(''), 1200); } catch { /* */ } }

  async function load() {
    setErr(''); setBusy('load');
    try { setRows((await getExpansionCampaigns()).campaigns || []); }
    catch (e) { setErr(e.message); } finally { setBusy(''); }
  }
  useEffect(() => { load(); }, []);

  // Poll the shared launch job for live progress.
  useEffect(() => {
    let alive = true;
    const tick = async () => { try { const r = await getActiveJob(); if (alive) setJob(r.job); } catch { /* */ } };
    tick(); const id = setInterval(tick, 4000);
    return () => { alive = false; clearInterval(id); };
  }, []);

  async function loadBreakdown(c) {
    setBusy('bd:' + c.fbId);
    // Window = last 14 days (or the campaign's age if younger). Longer ranges make AdInsights drop
    // revenue/ROI and return cost-only rows.
    const days = Math.min(14, Math.max(1, Number(c.daysRunning) || 14));
    const startDate = new Date(Date.now() - (days - 1) * 86400000).toISOString().slice(0, 10);
    try { const r = await expansionBreakdown({ fbId: c.fbId, startDate }); setBreakdown((m) => ({ ...m, [c.fbId]: r.countries || [] })); }
    catch (e) { setErr(e.message); } finally { setBusy(''); }
  }
  function openExpand(c) {
    const e = getExp(c.fbId);
    setExpFor(c.fbId, { open: !e.open });
    if (!e.open && !breakdown[c.fbId]) loadBreakdown(c);
  }
  async function launch(c) {
    const e = getExp(c.fbId);
    const total = countExp(e);
    if (!total) return;
    setBusy('go:' + c.fbId); setNote('');
    try {
      const r = await expansionRun({ fbId: c.fbId, name: c.name, feed: c.feed, selections: { duplicates: Number(e.duplicates) || 0, ddfb: e.ddfb, ddig: e.ddig, country: { multi: e.multi, single: e.single } } });
      setNote(`Queued ${r.total} expansion campaign(s) for "${c.name.slice(0, 40)}…" on the shared launch queue.`);
      setExpFor(c.fbId, blankExp());
    } catch (e2) { setErr(e2.message); } finally { setBusy(''); }
  }

  const th = { textAlign: 'left', fontSize: 11, color: 'var(--text-muted)', fontWeight: 600, padding: '6px 10px', borderBottom: '1px solid var(--border)', whiteSpace: 'nowrap' };
  const td = { fontSize: 12.5, padding: '8px 10px', borderBottom: '1px solid var(--border)', verticalAlign: 'middle' };
  const chip = (on) => ({ fontSize: 12, padding: '4px 10px', borderRadius: 8, border: `1px solid ${on ? 'var(--primary, #6366f1)' : 'var(--border)'}`, background: on ? 'var(--primary, #6366f1)' : 'transparent', color: on ? '#fff' : 'var(--text)', cursor: 'pointer' });

  return (
    <div className="main">
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 12 }}>
        <h1>AI Expansion</h1>
        <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>test — mat/tale only · running ≥ 2 days · overall ROI ≥ 20%</span>
        <button className="btn" style={{ marginLeft: 'auto' }} onClick={load} disabled={!!busy}>{busy === 'load' ? 'Loading…' : 'Refresh'}</button>
      </div>

      {job && job.status === 'running' && (
        <div style={{ marginTop: 10, fontSize: 12.5, color: 'var(--text-muted)' }}>
          Shared launch queue: <b>{job.launched}/{job.total}</b> launched{job.failed ? `, ${job.failed} failed` : ''} · {job.remaining} queued.
        </div>
      )}
      {note && <div style={{ marginTop: 8, fontSize: 13, color: 'var(--success, #16a34a)' }}>{note}</div>}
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
              const e = getExp(c.fbId);
              const bd = breakdown[c.fbId];
              const n = countExp(e);
              return (
                <React.Fragment key={c.fbId || c.name}>
                  <tr>
                    <td style={td}><span style={{ color: 'var(--text-muted)' }}>—</span></td>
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
                      <button className="btn" style={{ padding: '3px 11px', fontSize: 12 }} onClick={() => openExpand(c)}>{e.open ? 'Close' : 'Expand'}{n > 0 ? ` (${n})` : ''}</button>
                    </td>
                  </tr>

                  {e.open && (
                    <tr><td style={{ ...td, background: 'var(--surface-2)' }} colSpan={11}>
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 18, alignItems: 'flex-start' }}>
                        {/* Structural toggles */}
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                          <label style={{ fontSize: 12, display: 'flex', alignItems: 'center', gap: 8 }}>
                            Duplicate
                            <input type="number" min="0" max="100" value={e.duplicates} onChange={(ev) => setExpFor(c.fbId, { duplicates: ev.target.value })}
                              style={{ width: 64, padding: '4px 6px', fontSize: 12, background: 'var(--bg)', border: '1px solid var(--border)', borderRadius: 6, color: 'var(--text)' }} placeholder="0" />
                            <span style={{ color: 'var(--text-muted)' }}>exact copies</span>
                          </label>
                          <div style={{ display: 'flex', gap: 8 }}>
                            <button style={chip(e.ddfb)} onClick={() => setExpFor(c.fbId, { ddfb: !e.ddfb })}>DD-FB (Facebook only)</button>
                            <button style={chip(e.ddig)} onClick={() => setExpFor(c.fbId, { ddig: !e.ddig })}>DD-IG (Instagram only)</button>
                          </div>
                        </div>

                        {/* Country expansion */}
                        <div style={{ flex: 1, minWidth: 420 }}>
                          <div style={{ fontSize: 12.5, fontWeight: 700, marginBottom: 2 }}>🌍 Country expansion</div>
                          <div style={{ fontSize: 11, color: 'var(--text-muted)', marginBottom: 8 }}>ROI ≥ 1% · check a country to add it to one combined campaign · <b>Single</b> fires one campaign per country (US/CA/AU/GB/NZ/IE)</div>
                          {bd == null ? <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>{busy === 'bd:' + c.fbId ? 'Loading breakdown…' : '—'}</span>
                            : bd.length === 0 ? <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>No countries with ROI ≥ 1%.</span>
                              : <div style={{ border: '1px solid var(--border)', borderRadius: 10, overflow: 'hidden', background: 'var(--bg)' }}>
                                <div style={{ display: 'grid', gridTemplateColumns: '34px 1.4fr 1fr 1fr 1fr 72px 64px', gap: 0, fontSize: 10.5, fontWeight: 700, letterSpacing: 0.4, textTransform: 'uppercase', color: 'var(--text-muted)', padding: '7px 10px', background: 'var(--surface-2)', borderBottom: '1px solid var(--border)' }}>
                                  <span></span><span>Country</span><span style={{ textAlign: 'right' }}>Cost</span><span style={{ textAlign: 'right' }}>Rev</span><span style={{ textAlign: 'right' }}>Profit</span><span style={{ textAlign: 'right' }}>ROI</span><span style={{ textAlign: 'center' }}>Single</span>
                                </div>
                                {bd.map((x, i) => {
                                  const sel = e.multi.includes(x.country);
                                  return (
                                    <div key={x.country} style={{ display: 'grid', gridTemplateColumns: '34px 1.4fr 1fr 1fr 1fr 72px 64px', alignItems: 'center', padding: '7px 10px', fontSize: 12.5, borderBottom: i < bd.length - 1 ? '1px solid var(--border)' : 'none', background: sel ? 'var(--surface-2)' : 'transparent', cursor: 'pointer' }}
                                      onClick={() => setExpFor(c.fbId, { multi: toggle(e.multi, x.country) })}>
                                      <input type="checkbox" checked={sel} readOnly style={{ pointerEvents: 'none' }} />
                                      <span style={{ fontWeight: 600 }}><span style={{ marginRight: 6 }}>{flag(x.country)}</span>{x.country}</span>
                                      <span style={{ textAlign: 'right', color: 'var(--text-muted)' }}>{money(x.cost)}</span>
                                      <span style={{ textAlign: 'right', color: 'var(--text-muted)' }}>{money(x.revenue)}</span>
                                      <span style={{ textAlign: 'right', fontWeight: 600, color: x.profit >= 0 ? '#16a34a' : '#dc2626' }}>{money(x.profit)}</span>
                                      <span style={{ textAlign: 'right' }}><span style={roiBadge(x.roi)}>{pct(x.roi)}</span></span>
                                      <span style={{ textAlign: 'center' }} onClick={(ev) => ev.stopPropagation()}>{SINGLE_SET.includes(x.country) ? <input type="checkbox" checked={e.single.includes(x.country)} onChange={() => setExpFor(c.fbId, { single: toggle(e.single, x.country) })} /> : <span style={{ color: 'var(--text-muted)' }}>—</span>}</span>
                                    </div>
                                  );
                                })}
                              </div>}
                        </div>

                        {/* Launch */}
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 8, alignItems: 'flex-end' }}>
                          <div style={{ fontSize: 13 }}>Will create <b>{n}</b> campaign{n === 1 ? '' : 's'}</div>
                          <button className="btn primary" disabled={!n || !!busy} onClick={() => launch(c)}>{busy === 'go:' + c.fbId ? 'Queuing…' : `Launch ${n || ''}`.trim()}</button>
                        </div>
                      </div>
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
