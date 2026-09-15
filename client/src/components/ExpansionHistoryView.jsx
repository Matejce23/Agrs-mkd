import React, { useEffect, useMemo, useState } from 'react';
import { getExpansionHistory } from '../api.js';

// AI Expansion history (mat/tale). One card per SOURCE campaign — every Expand on it merges into the same
// card. Each of the 10 types shows only its TOTAL count; clicking a type opens a modal with the full,
// uncut detail (what / when / how) of every run that used that type.
const feedKey = (f) => { const s = String(f || '').toLowerCase(); if (s.includes('mine')) return 'mine'; if (s.includes('tarzo')) return 'tarzo'; if (s.includes('predicto')) return 'predicto'; if (s.includes('visymo')) return 'visymo'; return 'other'; };
const FEEDS = [['all', 'All feeds'], ['mine', 'Mine'], ['tarzo', 'Tarzo'], ['predicto', 'Predicto'], ['visymo', 'Visymo']];
const arr = (a) => (Array.isArray(a) ? a : []);
const PROVIDER_LABEL = { gem: 'Gemini', gpt: 'OpenAI (GPT)', cld: 'Claude' };
const longDate = (iso) => { try { return new Date(iso).toLocaleString(undefined, { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }); } catch { return String(iso || ''); } };
const shortDate = (iso) => { try { return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }); } catch { return ''; } };

// The 10 expansion types, in order. For each: how to COUNT it and how to render its FULL uncut detail
// (an array of lines) for a single run's selections.
const TYPES = [
  { key: 'duplicate', label: 'Duplicate',
    count: (s) => Number(s.duplicates) || 0,
    full: (s) => (Number(s.duplicates) > 0 ? [`${Number(s.duplicates)} exact 1:1 copies`] : []) },
  { key: 'dd-fb', label: 'DD-FB (Facebook only)',
    count: (s) => (s.ddfb ? 1 : 0),
    full: (s) => (s.ddfb ? ['Facebook-only duplicate'] : []) },
  { key: 'dd-ig', label: 'DD-IG (Instagram only)',
    count: (s) => (s.ddig ? 1 : 0),
    full: (s) => (s.ddig ? ['Instagram-only duplicate'] : []) },
  { key: 'keyword', label: 'Keyword Expansion',
    count: (s) => arr(s.keywordSets).length,
    full: (s) => arr(s.keywordSets).map((set, i) => `Set ${i + 1} (${arr(set).length} kw): ${arr(set).join(', ')}`) },
  { key: 'keyword-ai', label: 'Keyword Expansion AI',
    count: (s) => arr(s.keywordAi).length,
    full: (s) => arr(s.keywordAi).map((p) => PROVIDER_LABEL[p] || p) },
  { key: 'country', label: 'Country Expansion',
    count: (s) => (arr(s.country?.multi).length ? 1 : 0) + arr(s.country?.single).length,
    full: (s) => [
      ...(arr(s.country?.multi).length ? [`Combined campaign: ${arr(s.country.multi).join(', ')}`] : []),
      ...arr(s.country?.single).map((c) => `Single-country campaign: ${c}`),
    ] },
  { key: 'creative', label: 'Creative Expansion',
    count: (s) => arr(s.creative?.banners).length,
    full: (s) => {
      const cr = s.creative || {};
      const head = [];
      if (cr.source) head.push(`Image source: ${cr.source === 'reference' ? 'pasted reference URLs' : 'original campaign images'}`);
      if (arr(cr.refUrls).length) head.push(`Reference URLs: ${arr(cr.refUrls).join('  |  ')}`);
      if (s.introText) head.push(`Intro text: "${s.introText}"`);
      return [...head, ...arr(cr.banners).map((b, i) => `Banner ${i + 1}: "${b}"`)];
    } },
  { key: 'article', label: 'Article Expansion',
    count: (s) => arr(s.articles).length,
    full: (s) => arr(s.articles).map((k, i) => `New main keyword ${i + 1}: "${k}"`) },
  { key: 'language', label: 'Language Expansion',
    count: (s) => arr(s.languages).length,
    full: (s) => arr(s.languages).map((l) => String(l)) },
  { key: 'angle', label: 'Article + Creative Angle',
    count: (s) => arr(s.angles).filter((a) => String(a?.keyword || '').trim()).length,
    full: (s) => arr(s.angles).filter((a) => String(a?.keyword || '').trim()).map((a, i) =>
      `Angle ${i + 1}: keyword "${String(a.keyword).trim()}"${String(a?.banner || '').trim() ? ` · banner "${String(a.banner).trim()}"` : ''}`) },
  { key: 'video', label: 'Video Expansion',
    count: (s) => arr(s.video?.templates).length,
    full: (s) => {
      const v = s.video || {};
      return [
        ...(v.prompt ? [`Brief: "${v.prompt}"`] : []),
        ...arr(v.templates).map((t) => `Template: ${t}`),
      ];
    } },
];

// Normalize an entry to runs[] (back-compat with old flat entries).
const runsOf = (entry) => (arr(entry.runs).length ? entry.runs : (entry.selections ? [{ at: entry.at, selections: entry.selections }] : []));

// Total count per type across all runs of one campaign.
function aggregate(entry) {
  const runs = runsOf(entry);
  return TYPES.map((t) => ({ key: t.key, label: t.label, count: runs.reduce((n, r) => n + t.count(r.selections || {}), 0) }));
}

// For the modal: every run that used `typeKey`, with its date + full uncut lines (newest first).
function runsForType(entry, typeKey) {
  const t = TYPES.find((x) => x.key === typeKey); if (!t) return [];
  const out = [];
  for (const r of runsOf(entry)) {
    const lines = t.full(r.selections || {});
    if (lines.length) out.push({ at: r.at, lines });
  }
  return out.sort((a, b) => (a.at < b.at ? 1 : -1));
}

export default function ExpansionHistoryView() {
  const [history, setHistory] = useState(null);
  const [err, setErr] = useState('');
  const [feed, setFeed] = useState('all');
  const [type, setType] = useState('all');
  const [modal, setModal] = useState(null);   // { entry, typeKey }

  useEffect(() => { (async () => { try { setHistory((await getExpansionHistory()).history || []); } catch (e) { setErr(e.message); } })(); }, []);
  useEffect(() => { const onKey = (e) => { if (e.key === 'Escape') setModal(null); }; window.addEventListener('keydown', onKey); return () => window.removeEventListener('keydown', onKey); }, []);

  const filtered = useMemo(() => (history || []).filter((h) => {
    if (feed !== 'all' && feedKey(h.feed) !== feed) return false;
    if (type !== 'all') { const r = aggregate(h).find((x) => x.key === type); if (!r || r.count <= 0) return false; }
    return true;
  }), [history, feed, type]);

  const chip = (on) => ({ fontSize: 12, padding: '5px 12px', borderRadius: 999, border: `1px solid ${on ? 'var(--primary,#6366f1)' : 'var(--border)'}`, background: on ? 'var(--primary,#6366f1)' : 'transparent', color: on ? '#fff' : 'var(--text)', cursor: 'pointer' });

  const modalType = modal && TYPES.find((t) => t.key === modal.typeKey);
  const modalRuns = modal ? runsForType(modal.entry, modal.typeKey) : [];

  return (
    <div className="main">
      <h1>AI Expansion — History</h1>
      <p style={{ color: 'var(--text-muted)', fontSize: 13, marginTop: 2 }}>One card per campaign. Each type shows its total count — click a type to see the full, uncut detail of every expansion you fired.</p>

      <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', alignItems: 'center', margin: '14px 0' }}>
        <div style={{ display: 'flex', gap: 6 }}>{FEEDS.map(([k, l]) => <button key={k} style={chip(feed === k)} onClick={() => setFeed(k)}>{l}</button>)}</div>
        <select value={type} onChange={(e) => setType(e.target.value)} style={{ padding: '6px 10px', fontSize: 12.5, background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 8, color: 'var(--text)' }}>
          <option value="all">All types</option>
          {TYPES.map((r) => <option key={r.key} value={r.key}>Used: {r.label}</option>)}
        </select>
      </div>

      {err && <div style={{ color: 'var(--danger)', fontSize: 13 }}>{err}</div>}
      {history && filtered.length === 0 && <div style={{ color: 'var(--text-muted)', fontSize: 13 }}>No expansions yet{feed !== 'all' || type !== 'all' ? ' for this filter' : ''}.</div>}

      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        {filtered.map((h) => {
          const rows = aggregate(h);
          const runCount = runsOf(h).length;
          return (
            <div key={h.id} className="stat" style={{ padding: 14 }}>
              <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, flexWrap: 'wrap', marginBottom: 10 }}>
                <span style={{ fontSize: 11, fontWeight: 700, padding: '2px 8px', borderRadius: 6, background: 'var(--surface-2)', color: 'var(--text-muted)' }}>{h.feed || '—'}</span>
                <span style={{ fontWeight: 600, fontSize: 13.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: 540 }} title={h.sourceName}>{h.sourceName || h.sourceFbId}</span>
                <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>· <b style={{ color: 'var(--text)' }}>{h.total}</b> campaigns over {runCount} expansion{runCount === 1 ? '' : 's'}</span>
                <span style={{ marginLeft: 'auto', fontSize: 12, color: 'var(--text-muted)' }}>last {shortDate(h.at)}</span>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))', gap: 8 }}>
                {rows.map((r) => {
                  const on = r.count > 0;
                  return (
                    <button key={r.key} disabled={!on} onClick={() => on && setModal({ entry: h, typeKey: r.key })}
                      style={{ textAlign: 'left', padding: '10px 12px', borderRadius: 8, border: '1px solid var(--border)', background: on ? 'var(--surface-2)' : 'transparent', opacity: on ? 1 : 0.45, cursor: on ? 'pointer' : 'default', color: 'var(--text)', font: 'inherit' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <span style={{ fontSize: 12.5, fontWeight: 600 }}>{r.label}</span>
                        <span style={{ marginLeft: 'auto', fontSize: 14, fontWeight: 700, color: on ? 'var(--success,#16a34a)' : 'var(--text-muted)' }}>{r.count}</span>
                      </div>
                      {on && <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 4 }}>Click to view details →</div>}
                    </button>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>

      {modal && modalType && (
        <div onClick={() => setModal(null)} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)', display: 'flex', alignItems: 'flex-start', justifyContent: 'center', padding: 30, zIndex: 80, overflow: 'auto' }}>
          <div onClick={(e) => e.stopPropagation()} style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 'var(--radius)', width: 'min(720px, 100%)', padding: 22 }}>
            <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10, marginBottom: 4 }}>
              <div style={{ flex: 1 }}>
                <h2 style={{ margin: 0, fontSize: 16 }}>{modalType.label}</h2>
                <div style={{ fontSize: 12.5, color: 'var(--text-muted)', marginTop: 3, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={modal.entry.sourceName}>{modal.entry.sourceName || modal.entry.sourceFbId}</div>
              </div>
              <button className="btn" onClick={() => setModal(null)}>✕</button>
            </div>
            <div style={{ fontSize: 12, color: 'var(--text-muted)', margin: '8px 0 14px' }}>{modalRuns.length} expansion{modalRuns.length === 1 ? '' : 's'} used this type.</div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 12, maxHeight: '62vh', overflow: 'auto' }}>
              {modalRuns.map((run, i) => (
                <div key={i} style={{ border: '1px solid var(--border)', borderRadius: 8, padding: '10px 12px' }}>
                  <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-muted)', marginBottom: 6 }}>{longDate(run.at)} · {run.lines.length} item{run.lines.length === 1 ? '' : 's'}</div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    {run.lines.map((line, j) => (
                      <div key={j} style={{ fontSize: 13, lineHeight: 1.5, background: 'var(--surface-2)', borderRadius: 6, padding: '6px 9px', whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>{line}</div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
