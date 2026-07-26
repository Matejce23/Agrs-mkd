import React, { useEffect, useState } from 'react';
import { getExpansionCampaigns, expansionBreakdown, expansionRun, getActiveJob, getExpansionHistory, expansionDetails, videoPreviewStart, videoPreviewStatus, videoLaunch } from '../api.js';

// AI Expansion (mat/tale, test). Lists the buyer's own campaigns (running ≥ 2 days, overall ROI ≥ 20%)
// and fires structural expansions (Duplicate N / DD-FB / DD-IG / Country) onto the SHARED launch queue.
const pct = (r) => `${(Number(r) * 100).toFixed(0)}%`;
const money = (n) => `$${(Number(n) || 0).toFixed(2)}`;
const SINGLE_SET = ['US', 'CA', 'AU', 'GB', 'NZ', 'IE'];   // countries that also get a one-per-country launch
const flag = (cc) => { const s = String(cc || '').toUpperCase(); return /^[A-Z]{2}$/.test(s) ? s.replace(/./g, (ch) => String.fromCodePoint(127397 + ch.charCodeAt(0))) : '🌐'; };
const roiBadge = (roi) => ({ display: 'inline-block', minWidth: 52, textAlign: 'center', padding: '2px 8px', borderRadius: 999, fontWeight: 700, fontSize: 11.5, color: roi >= 0 ? '#16a34a' : '#dc2626', background: roi >= 0 ? 'rgba(22,163,74,0.12)' : 'rgba(220,38,38,0.12)' });

const blankExp = () => ({ open: false, duplicates: '', ddfb: false, ddig: false, multi: [], single: [], bidStrategy: 'lowest', roas: '70', budget: '1',
  keywordAi: [], keywordSets: [], kwDraft: '', articles: '', languages: [], creSource: 'original', creBanners: '', creRefs: '', angles: [], introText: 'Guide To',
  videoTemplates: [], videoPrompt: '' });
const lines = (s) => String(s || '').split('\n').map((x) => x.trim()).filter(Boolean);
// Video templates live in v1 (Ken Burns only). Others are shown disabled as "coming soon".
const VIDEO_TEMPLATES = [{ key: 'ken-burns', label: 'Ken Burns (stock slideshow)', live: true }, { key: 'kinetic-text', label: 'Kinetic text', live: false }, { key: 'search-demo', label: 'Search demo', live: false }];
const countExp = (e) => (Math.max(0, Number(e.duplicates) || 0)) + (e.ddfb ? 1 : 0) + (e.ddig ? 1 : 0) + (e.multi.length ? 1 : 0) + e.single.length
  + e.keywordAi.length + e.keywordSets.length + lines(e.articles).length + e.languages.length + lines(e.creBanners).length
  + (e.angles || []).filter((a) => String(a.keyword || '').trim()).length;   // video has its own preview→launch flow
const toggle = (arr, v) => arr.includes(v) ? arr.filter((x) => x !== v) : [...arr, v];
const LAUNCH_LANGUAGES = ['English - en', 'Spanish - es', 'French - fr', 'German - de', 'Italian - it', 'Portuguese - pt', 'Dutch - nl', 'Japanese - ja', 'Korean - ko', 'Swedish - sv', 'Arabic - ar', 'Turkish - tr', 'Russian - ru', 'Hindi - hi', 'Norwegian - no', 'Danish - da', 'Finnish - fi', 'Hebrew - he', 'Greek - el', 'Romanian - ro', 'Polish - pl', 'Hungarian - hu', 'Bulgarian - bg', 'Czech - cs'];
const KW_AI = [['gem', 'Gemini'], ['gpt', 'ChatGPT'], ['cld', 'Claude']];

export default function ExpansionView({ user } = {}) {
  const canVideo = ['mat', 'tale'].includes((user?.username || '').toLowerCase());
  const [rows, setRows] = useState(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState('');
  const [lightbox, setLightbox] = useState(null);
  const [breakdown, setBreakdown] = useState({});   // fbId -> countries[]
  const [exp, setExp] = useState({});                // fbId -> expansion selection
  const [copied, setCopied] = useState('');
  const [job, setJob] = useState(null);
  const [note, setNote] = useState('');
  const [minCost, setMinCost] = useState('');
  const [minDays, setMinDays] = useState('2');    // days running (was hardcoded 2)
  const [minRoi, setMinRoi] = useState('20');     // ROI % (was hardcoded 20%); sent as a ratio
  const [expanded, setExpanded] = useState({});      // sourceFbId -> times expanded (from history)
  const [filter, setFilter] = useState('all');       // all | expanded | not
  const [details, setDetails] = useState({});        // fbId -> { mainKeyword, keywords, language }
  const [vprev, setVprev] = useState({});            // fbId -> { status:'rendering'|'done'|'error', url, error }

  const setVprevFor = (id, patch) => setVprev((m) => ({ ...m, [id]: { ...(m[id] || {}), ...patch } }));

  // Start a video render, then poll until the URL is ready (or it errors).
  async function genVideoPreview(c) {
    const e = getExp(c.fbId);
    const templateKey = (e.videoTemplates || [])[0] || 'ken-burns';
    setVprevFor(c.fbId, { status: 'rendering', url: null, error: null }); setNote('');
    try {
      const { previewId } = await videoPreviewStart({ fbId: c.fbId, prompt: (e.videoPrompt || '').trim(), templateKey });
      const poll = async () => {
        try {
          const s = await videoPreviewStatus(previewId);
          if (s.status === 'done') setVprevFor(c.fbId, { status: 'done', url: s.videoUrl });
          else if (s.status === 'error') setVprevFor(c.fbId, { status: 'error', error: s.error || 'render failed' });
          else setTimeout(poll, 4000);
        } catch (e2) { setVprevFor(c.fbId, { status: 'error', error: e2.message }); }
      };
      setTimeout(poll, 4000);
    } catch (e2) { setVprevFor(c.fbId, { status: 'error', error: e2.message }); }
  }

  // Launch the approved preview video (no re-render).
  async function launchVideo(c) {
    const e = getExp(c.fbId); const pv = vprev[c.fbId];
    if (!pv?.url) return;
    setBusy('vid:' + c.fbId); setNote('');
    try {
      await videoLaunch({
        fbId: c.fbId, name: c.name, feed: c.feed, videoUrl: pv.url,
        templateKey: (e.videoTemplates || [])[0] || 'ken-burns', prompt: (e.videoPrompt || '').trim(),
        bid: { strategy: e.bidStrategy === 'troas' ? 'target_roas' : 'lowest_cost', roas: Number(e.roas) || 70 }, budget: Number(e.budget) || 1,
      });
      setNote(`Video campaign queued for "${c.name.slice(0, 40)}…".`);
      setVprevFor(c.fbId, { status: null, url: null });   // clear preview after launch
      loadHistory();
    } catch (e2) { setErr(e2.message); } finally { setBusy(''); }
  }

  const getExp = (id) => exp[id] || blankExp();
  const setExpFor = (id, patch) => setExp((m) => ({ ...m, [id]: { ...getExp(id), ...patch } }));

  function copyName(c) { try { navigator.clipboard.writeText(c.name || ''); setCopied(c.fbId); setTimeout(() => setCopied(''), 1200); } catch { /* */ } }

  // Campaigns load ON THE FETCH BUTTON (not automatically).
  async function load() {
    setErr(''); setBusy('load');
    // ROI is entered as a percent in the UI but the API filters on a ratio (0.20 = 20%).
    try {
      setRows((await getExpansionCampaigns({
        minCost: Number(minCost) || 0,
        minDays: Number(minDays) || 0,
        minRoi: (Number(minRoi) || 0) / 100,
      })).campaigns || []);
    }
    catch (e) { setErr(e.message); } finally { setBusy(''); }
  }
  async function loadHistory() {
    // Map each source campaign → TOTAL expansion campaigns created from it (same number the History tab shows).
    try { const h = (await getExpansionHistory()).history || []; const m = {}; for (const x of h) { const k = String(x.sourceFbId); m[k] = (m[k] || 0) + (Number(x.total) || 0); } setExpanded(m); } catch { /* */ }
  }
  useEffect(() => { loadHistory(); }, []);   // tags only; campaigns are fetched on demand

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
    try { const r = await expansionBreakdown({ fbId: c.fbId, startDate }); setBreakdown((m) => ({ ...m, [c.fbId]: { countries: r.countries || [], pending: !!r.pending } })); }
    catch (e) { setErr(e.message); } finally { setBusy(''); }
  }
  function openExpand(c) {
    const e = getExp(c.fbId);
    setExpFor(c.fbId, { open: !e.open });
    if (!e.open && !breakdown[c.fbId]) loadBreakdown(c);
    if (!e.open && !details[c.fbId]) {
      expansionDetails({ fbId: c.fbId }).then((d) => setDetails((m) => ({ ...m, [c.fbId]: d }))).catch(() => {});
    }
  }
  async function launch(c) {
    const e = getExp(c.fbId);
    const total = countExp(e);
    if (!total) return;
    setBusy('go:' + c.fbId); setNote('');
    try {
      const r = await expansionRun({ fbId: c.fbId, name: c.name, feed: c.feed, selections: {
        duplicates: Number(e.duplicates) || 0, ddfb: e.ddfb, ddig: e.ddig,
        country: { multi: e.multi, single: e.single },
        budget: Number(e.budget) || 1,
        bid: { strategy: e.bidStrategy === 'troas' ? 'target_roas' : 'lowest_cost', roas: Number(e.roas) || 70 },
        keywordAi: e.keywordAi,
        keywordSets: e.keywordSets,
        articles: lines(e.articles),
        languages: e.languages,
        creative: { source: e.creSource, banners: lines(e.creBanners), refUrls: lines(e.creRefs) },
        angles: (e.angles || []).filter((a) => String(a.keyword || '').trim()),
        introText: (e.introText || '').trim(),
      } });
      setNote(`Queued ${r.total} expansion campaign(s) for "${c.name.slice(0, 40)}…" on the shared launch queue.`);
      setExpFor(c.fbId, blankExp());
      loadHistory();
    } catch (e2) { setErr(e2.message); } finally { setBusy(''); }
  }

  const th = { textAlign: 'left', fontSize: 11, color: 'var(--text-muted)', fontWeight: 600, padding: '6px 10px', borderBottom: '1px solid var(--border)', whiteSpace: 'nowrap' };
  const td = { fontSize: 12.5, padding: '8px 10px', borderBottom: '1px solid var(--border)', verticalAlign: 'middle' };
  const chip = (on) => ({ fontSize: 12, padding: '4px 10px', borderRadius: 8, border: `1px solid ${on ? 'var(--primary, #6366f1)' : 'var(--border)'}`, background: on ? 'var(--primary, #6366f1)' : 'transparent', color: on ? '#fff' : 'var(--text)', cursor: 'pointer' });
  const lbl2 = { fontSize: 11.5, fontWeight: 600, color: 'var(--text-muted)', marginBottom: 5 };
  const ta = { width: '100%', boxSizing: 'border-box', padding: '6px 8px', fontSize: 12, fontFamily: 'inherit', background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 8, color: 'var(--text)', resize: 'vertical' };
  const setChip = { fontSize: 11.5, padding: '3px 8px', borderRadius: 999, border: '1px solid var(--border)', background: 'var(--surface-2)', cursor: 'pointer' };
  const inp1 = { padding: '6px 8px', fontSize: 12, background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 8, color: 'var(--text)' };

  return (
    <div className="main">
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 12, flexWrap: 'wrap' }}>
        <h1>AI Expansion</h1>
        <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>running ≥ {Number(minDays) || 0} days · ROI ≥ {Number(minRoi) || 0}% · scheduled for tomorrow</span>
      </div>
      <div style={{ display: 'flex', alignItems: 'flex-end', gap: 14, flexWrap: 'wrap', margin: '12px 0' }}>
        <label style={{ fontSize: 12, color: 'var(--text-muted)', display: 'flex', flexDirection: 'column', gap: 4 }}>Min days running
          <input type="number" min="0" value={minDays} onChange={(e) => setMinDays(e.target.value)} placeholder="2"
            style={{ width: 110, padding: '7px 9px', fontSize: 13, background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 8, color: 'var(--text)' }} />
        </label>
        <label style={{ fontSize: 12, color: 'var(--text-muted)', display: 'flex', flexDirection: 'column', gap: 4 }}>Min ROI (%)
          <input type="number" value={minRoi} onChange={(e) => setMinRoi(e.target.value)} placeholder="20"
            style={{ width: 100, padding: '7px 9px', fontSize: 13, background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 8, color: 'var(--text)' }} />
        </label>
        <label style={{ fontSize: 12, color: 'var(--text-muted)', display: 'flex', flexDirection: 'column', gap: 4 }}>Min cost ($)
          <input type="number" min="0" value={minCost} onChange={(e) => setMinCost(e.target.value)} placeholder="0"
            style={{ width: 90, padding: '7px 9px', fontSize: 13, background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 8, color: 'var(--text)' }} />
        </label>
        <button className="btn primary" onClick={load} disabled={!!busy}>{busy === 'load' ? 'Fetching…' : 'Fetch campaigns'}</button>
        {rows && <div style={{ display: 'flex', gap: 6, marginLeft: 8 }}>
          {[['all', 'All'], ['expanded', 'Expanded'], ['not', 'Not expanded']].map(([k, l]) => <button key={k} style={chip(filter === k)} onClick={() => setFilter(k)}>{l}</button>)}
        </div>}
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
              <th style={th}>Total exp</th><th style={th}>Campaign</th><th style={th}>Feed</th>
              <th style={th}>Cost</th><th style={th}>Rev</th><th style={th}>Profit</th>
              <th style={th}>ROI</th><th style={th}>TS RPC</th><th style={th}>CTR</th><th style={th}>Days</th><th style={th}></th>
            </tr>
          </thead>
          <tbody>
            {rows == null && <tr><td style={td} colSpan={11}>Click <b>Fetch campaigns</b> to load.</td></tr>}
            {rows && rows.length === 0 && <tr><td style={td} colSpan={11}>No campaigns match (ROI ≥ {Number(minRoi) || 0}% · {Number(minDays) || 0}+ days · min cost ${Number(minCost) || 0}).</td></tr>}
            {(rows || []).filter((c) => filter === 'all' || (filter === 'expanded' ? expanded[String(c.fbId)] : !expanded[String(c.fbId)])).map((c) => {
              const e = getExp(c.fbId);
              const bd = breakdown[c.fbId];
              const n = countExp(e);
              const exCount = expanded[String(c.fbId)] || 0;
              return (
                <React.Fragment key={c.fbId || c.name}>
                  <tr>
                    <td style={td}>{exCount > 0
                      ? <span title={`${exCount} expansion campaigns created from this source`} style={{ fontWeight: 700, fontSize: 13, padding: '2px 9px', borderRadius: 999, background: 'rgba(22,163,74,0.14)', color: 'var(--success,#16a34a)' }}>{exCount}</span>
                      : <span style={{ color: 'var(--text-muted)' }}>—</span>}</td>
                    <td style={{ ...td, maxWidth: 360 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        {exCount ? <span title={`expanded ${exCount}×`} style={{ fontSize: 10, fontWeight: 700, padding: '1px 6px', borderRadius: 999, color: '#fff', background: 'var(--success,#16a34a)', flexShrink: 0 }}>EXPANDED{exCount > 1 ? ` ×${exCount}` : ''}</span>
                          : <span style={{ fontSize: 10, fontWeight: 700, padding: '1px 6px', borderRadius: 999, color: 'var(--text-muted)', border: '1px solid var(--border)', flexShrink: 0 }}>NEW</span>}
                        <span onClick={() => copyName(c)} title="Click to copy name" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', cursor: 'pointer' }}>
                          {c.name || '(unnamed)'}{copied === c.fbId && <span style={{ marginLeft: 6, color: 'var(--success, #16a34a)', fontSize: 11 }}>Copied!</span>}
                        </span>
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
                      {/* Original campaign details */}
                      <div style={{ marginBottom: 12, padding: '8px 12px', borderRadius: 8, background: 'var(--bg)', border: '1px solid var(--border)' }}>
                        {!details[c.fbId] ? <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>Loading campaign details…</span>
                          : <div style={{ display: 'flex', gap: 22, flexWrap: 'wrap', fontSize: 12 }}>
                            <div><span style={{ color: 'var(--text-muted)' }}>Main keyword: </span><b>{details[c.fbId].mainKeyword || '—'}</b></div>
                            <div><span style={{ color: 'var(--text-muted)' }}>Language: </span><b>{details[c.fbId].language || '—'}</b></div>
                          </div>}
                      </div>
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

                        {/* Country expansion — compact boxes side by side */}
                        <div style={{ flex: 1, minWidth: 300 }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 2 }}>
                            <span style={{ fontSize: 12.5, fontWeight: 700 }}>🌍 Country expansion</span>
                            <button className="btn" style={{ padding: '2px 9px', fontSize: 11 }} onClick={() => loadBreakdown(c)} disabled={busy === 'bd:' + c.fbId}>{busy === 'bd:' + c.fbId ? '…' : '↻ Breakdown'}</button>
                          </div>
                          <div style={{ fontSize: 11, color: 'var(--text-muted)', marginBottom: 8 }}>ROI ≥ 1% · click a box to add to one combined campaign · <b>Single</b> = one campaign for that country</div>
                          {bd?.pending && <div style={{ fontSize: 11, color: 'var(--danger)', marginBottom: 6 }}>⚠ Revenue not attributed yet (Skalio data lag) — showing by cost. Click ↻ Breakdown to retry.</div>}
                          {bd == null ? <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>{busy === 'bd:' + c.fbId ? 'Loading breakdown…' : '—'}</span>
                            : (bd.countries || []).length === 0 ? <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>No countries with ROI ≥ 1%.</span>
                              : <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                                {bd.countries.map((x) => {
                                  const sel = e.multi.includes(x.country);
                                  return (
                                    <div key={x.country} onClick={() => setExpFor(c.fbId, { multi: toggle(e.multi, x.country) })}
                                      style={{ width: 132, padding: '8px 10px', borderRadius: 10, cursor: 'pointer', background: sel ? 'rgba(99,102,241,0.10)' : 'var(--bg)', border: `1.5px solid ${sel ? 'var(--primary,#6366f1)' : 'var(--border)'}` }}>
                                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 4 }}>
                                        <span style={{ fontSize: 15 }}>{flag(x.country)}</span>
                                        <span style={{ fontWeight: 700, fontSize: 13 }}>{x.country}</span>
                                        <span style={{ marginLeft: 'auto', ...roiBadge(x.roi), minWidth: 0 }}>{pct(x.roi)}</span>
                                      </div>
                                      <div style={{ fontSize: 10.5, color: 'var(--text-muted)', lineHeight: 1.5 }}>
                                        Cost {money(x.cost)}<br />Profit <b style={{ color: x.profit >= 0 ? '#16a34a' : '#dc2626' }}>{money(x.profit)}</b>
                                      </div>
                                      <label onClick={(ev) => ev.stopPropagation()} style={{ display: 'flex', alignItems: 'center', gap: 5, marginTop: 6, fontSize: 11, cursor: 'pointer' }}>
                                        <input type="checkbox" checked={e.single.includes(x.country)} onChange={() => setExpFor(c.fbId, { single: toggle(e.single, x.country) })} /> Single
                                      </label>
                                    </div>
                                  );
                                })}
                              </div>}
                        </div>

                        {/* Original keywords — one per line */}
                        <div style={{ minWidth: 180 }}>
                          <div style={{ fontSize: 12.5, fontWeight: 700, marginBottom: 6 }}>🔑 Original keywords</div>
                          {(details[c.fbId]?.keywords || []).length
                            ? <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                              {(details[c.fbId].keywords || []).map((k, i) => <div key={i} style={{ fontSize: 12, padding: '3px 8px', borderRadius: 6, background: 'var(--bg)', border: '1px solid var(--border)' }}>{k}</div>)}
                            </div>
                            : <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>—</span>}
                        </div>

                        {/* Bid strategy + budget + Launch */}
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 8, alignItems: 'stretch', minWidth: 210, padding: 12, border: '1px solid var(--border)', borderRadius: 10, background: 'var(--bg)' }}>
                          <div style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', letterSpacing: 0.4, color: 'var(--text-muted)' }}>Bid & budget — applies to all</div>
                          <label style={{ fontSize: 12, display: 'flex', flexDirection: 'column', gap: 3 }}>Bid strategy
                            <select value={e.bidStrategy} onChange={(ev) => setExpFor(c.fbId, { bidStrategy: ev.target.value })}
                              style={{ padding: '6px 8px', fontSize: 13, background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 8, color: 'var(--text)' }}>
                              <option value="lowest">Lowest Cost</option>
                              <option value="troas">Target ROAS</option>
                            </select>
                          </label>
                          {e.bidStrategy === 'troas' && (
                            <label style={{ fontSize: 12, display: 'flex', flexDirection: 'column', gap: 3 }}>Target ROAS %
                              <input type="number" min="1" value={e.roas} onChange={(ev) => setExpFor(c.fbId, { roas: ev.target.value })}
                                style={{ padding: '6px 8px', fontSize: 13, background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 8, color: 'var(--text)' }} placeholder="70" />
                            </label>
                          )}
                          <label style={{ fontSize: 12, display: 'flex', flexDirection: 'column', gap: 3 }}>Daily budget ($)
                            <input type="number" min="1" step="1" value={e.budget} onChange={(ev) => setExpFor(c.fbId, { budget: ev.target.value })}
                              style={{ padding: '6px 8px', fontSize: 14, fontWeight: 700, background: 'var(--surface)', border: `1px solid ${Number(e.budget) > 10 ? 'var(--danger)' : 'var(--border)'}`, borderRadius: 8, color: 'var(--text)' }} placeholder="1" />
                          </label>
                          <div style={{ fontSize: 12.5, color: 'var(--text-muted)' }}>Will create <b style={{ color: 'var(--text)' }}>{n}</b> campaign{n === 1 ? '' : 's'} @ <b style={{ color: 'var(--text)' }}>${Number(e.budget) || 1}/day</b></div>
                          <button className="btn primary" disabled={!n || !!busy} onClick={() => launch(c)}>{busy === 'go:' + c.fbId ? 'Queuing…' : `Launch ${n || ''}`.trim()}</button>
                        </div>

                        {/* AI expansions (each item = one campaign) */}
                        <div style={{ width: '100%', marginTop: 4, paddingTop: 12, borderTop: '1px dashed var(--border)' }}>
                          <div style={{ fontSize: 12.5, fontWeight: 700, marginBottom: 8 }}>🤖 AI expansions <span style={{ color: 'var(--text-muted)', fontWeight: 400 }}>· each item below = one campaign</span></div>
                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 22 }}>
                            <div style={{ minWidth: 150 }}>
                              <div style={lbl2}>Keyword AI</div>
                              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>{KW_AI.map(([k, l]) => <button key={k} style={chip(e.keywordAi.includes(k))} onClick={() => setExpFor(c.fbId, { keywordAi: toggle(e.keywordAi, k) })}>{l}</button>)}</div>
                            </div>
                            <div style={{ minWidth: 200 }}>
                              <div style={lbl2}>Languages (excludes the campaign's own)</div>
                              <select value="" onChange={(ev) => { const v = ev.target.value; if (v && !e.languages.includes(v)) setExpFor(c.fbId, { languages: [...e.languages, v] }); }}
                                style={{ width: '100%', boxSizing: 'border-box', padding: '6px 8px', fontSize: 12, background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 8, color: 'var(--text)' }}>
                                <option value="">Add language…</option>
                                {LAUNCH_LANGUAGES.filter((l) => l !== (details[c.fbId]?.language) && !e.languages.includes(l)).map((l) => <option key={l} value={l}>{l}</option>)}
                              </select>
                              {e.languages.length > 0 && <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 6 }}>
                                {e.languages.map((l) => <span key={l} style={{ ...setChip, display: 'inline-flex', gap: 5 }} onClick={() => setExpFor(c.fbId, { languages: e.languages.filter((x) => x !== l) })}>{l.split(' - ')[0]} ✕</span>)}
                              </div>}
                            </div>
                            <div style={{ minWidth: 210, flex: 1 }}>
                              <div style={lbl2}>Article — new main keywords (1 per line)</div>
                              <textarea value={e.articles} onChange={(ev) => setExpFor(c.fbId, { articles: ev.target.value })} rows={3} style={ta} placeholder={'diabetic shoes\nhearing aids 2026'} />
                            </div>
                            <div style={{ minWidth: 230, flex: 1 }}>
                              <div style={lbl2}>Keyword sets (1 keyword per line → Add)</div>
                              <textarea value={e.kwDraft} onChange={(ev) => setExpFor(c.fbId, { kwDraft: ev.target.value })} rows={3} style={ta} placeholder={'keyword one\nkeyword two\nkeyword three'} />
                              <div style={{ display: 'flex', gap: 6, alignItems: 'center', marginTop: 5, flexWrap: 'wrap' }}>
                                <button className="btn" style={{ padding: '3px 10px', fontSize: 11.5 }} onClick={() => { const s = lines(e.kwDraft); if (s.length) setExpFor(c.fbId, { keywordSets: [...e.keywordSets, s], kwDraft: '' }); }}>Add set</button>
                                {e.keywordSets.map((s, i) => <span key={i} title="remove" style={setChip} onClick={() => setExpFor(c.fbId, { keywordSets: e.keywordSets.filter((_, j) => j !== i) })}>{s.length}kw ✕</span>)}
                              </div>
                            </div>
                            <div style={{ minWidth: 250, flex: 1 }}>
                              <div style={lbl2}>Creative — banner texts <span style={{ fontWeight: 400 }}>(keeps the original article; only the creative changes)</span></div>
                              <div style={{ display: 'flex', gap: 12, marginBottom: 5, fontSize: 12 }}>
                                <label style={{ cursor: 'pointer' }}><input type="radio" checked={e.creSource === 'original'} onChange={() => setExpFor(c.fbId, { creSource: 'original' })} /> Original images</label>
                                <label style={{ cursor: 'pointer' }}><input type="radio" checked={e.creSource === 'reference'} onChange={() => setExpFor(c.fbId, { creSource: 'reference' })} /> Reference URLs</label>
                              </div>
                              <textarea value={e.creBanners} onChange={(ev) => setExpFor(c.fbId, { creBanners: ev.target.value })} rows={2} style={ta} placeholder={'Banner text one\nBanner text two'} />
                              {e.creSource === 'reference' && <textarea value={e.creRefs} onChange={(ev) => setExpFor(c.fbId, { creRefs: ev.target.value })} rows={2} style={{ ...ta, marginTop: 5 }} placeholder={'https://image1.jpg\nhttps://image2.jpg'} />}
                            </div>
                            <div style={{ minWidth: 150 }}>
                              <div style={lbl2}>Intro text <span style={{ fontWeight: 400 }}>(creative + angle)</span></div>
                              <input value={e.introText} onChange={(ev) => setExpFor(c.fbId, { introText: ev.target.value })} style={{ ...inp1, width: '100%', boxSizing: 'border-box' }} placeholder="Guide To" />
                              <div style={{ fontSize: 10.5, color: 'var(--text-muted)', marginTop: 4 }}>Leave blank for no intro.</div>
                            </div>
                          </div>

                          {/* Article + Creative Angle — full AI launch (article+keywords+texts+creative) per keyword/banner pair on the ORIGINAL image */}
                          <div style={{ marginTop: 14, paddingTop: 12, borderTop: '1px dashed var(--border)' }}>
                            <div style={lbl2}>Article + Creative Angle <span style={{ fontWeight: 400 }}>· main keyword + banner text → full AI launch on the original image (each pair = 1 campaign)</span></div>
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxWidth: 760 }}>
                              {(e.angles || []).map((a, i) => (
                                <div key={i} style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                                  <input value={a.keyword} onChange={(ev) => { const arr = [...e.angles]; arr[i] = { ...arr[i], keyword: ev.target.value }; setExpFor(c.fbId, { angles: arr }); }} placeholder="main keyword (→ AI article)" style={{ ...inp1, flex: 1 }} />
                                  <input value={a.banner} onChange={(ev) => { const arr = [...e.angles]; arr[i] = { ...arr[i], banner: ev.target.value }; setExpFor(c.fbId, { angles: arr }); }} placeholder="banner text (on image)" style={{ ...inp1, flex: 1 }} />
                                  <span title="remove" onClick={() => setExpFor(c.fbId, { angles: e.angles.filter((_, j) => j !== i) })} style={{ cursor: 'pointer', color: 'var(--text-muted)', fontWeight: 700 }}>✕</span>
                                </div>
                              ))}
                              <button className="btn" style={{ padding: '4px 12px', fontSize: 12, alignSelf: 'flex-start' }} onClick={() => setExpFor(c.fbId, { angles: [...(e.angles || []), { keyword: '', banner: '' }] })}>+ Add angle</button>
                            </div>
                          </div>

                          {/* Video Expansion (v1 = Ken Burns) — script → TTS → captions → 9:16 render, one campaign per chosen template */}
                          {canVideo && <div style={{ marginTop: 14, paddingTop: 12, borderTop: '1px dashed var(--border)' }}>
                            <div style={lbl2}>🎬 Video Expansion <span style={{ fontWeight: 400 }}>· AI script → voiceover → 9:16 video (keeps the original article; each template = 1 campaign)</span></div>
                            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 6 }}>
                              {VIDEO_TEMPLATES.map((t) => {
                                const on = (e.videoTemplates || []).includes(t.key);
                                return (
                                  <button key={t.key} disabled={!t.live} onClick={() => t.live && setExpFor(c.fbId, { videoTemplates: toggle(e.videoTemplates || [], t.key) })}
                                    style={{ ...chip(on), opacity: t.live ? 1 : 0.4, cursor: t.live ? 'pointer' : 'not-allowed' }}
                                    title={t.live ? '' : 'coming soon'}>{t.label}{t.live ? '' : ' (soon)'}</button>
                                );
                              })}
                            </div>
                            <textarea value={e.videoPrompt} onChange={(ev) => setExpFor(c.fbId, { videoPrompt: ev.target.value })} rows={2} style={{ ...ta, maxWidth: 760 }} placeholder="Optional angle/brief for the script (e.g. 'focus on comfort and mobility for seniors'). Leave blank to script from the keyword." />
                            <div style={{ fontSize: 10.5, color: 'var(--text-muted)', marginTop: 4 }}>Renders take a minute or two each (paid). Preview first, then Launch or Regenerate. Budget/bid/pixel come from the matched preset; geo + language match the source campaign.</div>
                            {(() => {
                              const pv = vprev[c.fbId] || {};
                              const rendering = pv.status === 'rendering';
                              return (
                                <div style={{ marginTop: 8 }}>
                                  {pv.status !== 'done' && (
                                    <button className="btn primary" style={{ padding: '5px 14px', fontSize: 12 }} disabled={rendering || !(e.videoTemplates || []).length}
                                      onClick={() => genVideoPreview(c)}>{rendering ? 'Rendering… (~1–2 min)' : '🎬 Generate preview'}</button>
                                  )}
                                  {pv.status === 'error' && <div style={{ color: 'var(--danger)', fontSize: 12, marginTop: 6 }}>Render failed: {pv.error} <button className="btn" style={{ padding: '2px 8px', fontSize: 11, marginLeft: 6 }} onClick={() => genVideoPreview(c)}>Try again</button></div>}
                                  {pv.status === 'done' && pv.url && (
                                    <div style={{ marginTop: 8, display: 'flex', gap: 12, alignItems: 'flex-start', flexWrap: 'wrap' }}>
                                      <video src={pv.url} controls playsInline style={{ width: 220, borderRadius: 10, border: '1px solid var(--border)', background: '#000' }} />
                                      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                                        <a href={pv.url} target="_blank" rel="noreferrer" style={{ fontSize: 11.5, color: 'var(--primary,#6366f1)' }}>Open video in new tab ↗</a>
                                        <div style={{ display: 'flex', gap: 8 }}>
                                          <button className="btn primary" style={{ padding: '6px 16px', fontSize: 12.5 }} disabled={busy === 'vid:' + c.fbId} onClick={() => launchVideo(c)}>{busy === 'vid:' + c.fbId ? 'Launching…' : '🚀 Launch this video'}</button>
                                          <button className="btn" style={{ padding: '6px 12px', fontSize: 12.5 }} disabled={busy === 'vid:' + c.fbId} onClick={() => genVideoPreview(c)}>↻ Regenerate</button>
                                        </div>
                                        <div style={{ fontSize: 10.5, color: 'var(--text-muted)', maxWidth: 240 }}>Regenerate makes a fresh script + video. Launch schedules it for tomorrow with the matched preset.</div>
                                      </div>
                                    </div>
                                  )}
                                </div>
                              );
                            })()}
                          </div>}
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
