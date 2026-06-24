import React, { useEffect, useMemo, useState } from 'react';
import { getExpansionHistory } from '../api.js';

// AI Expansion history (mat/tale). One card per "Expand" click: shows the source campaign + ALL nine
// expansion types (even the ones with 0) and the exact values used. Filters: by feed + by type.
const feedKey = (f) => { const s = String(f || '').toLowerCase(); if (s.includes('mine')) return 'mine'; if (s.includes('tarzo')) return 'tarzo'; if (s.includes('predicto')) return 'predicto'; return 'other'; };
const FEEDS = [['all', 'All feeds'], ['mine', 'Mine'], ['tarzo', 'Tarzo'], ['predicto', 'Predicto']];

// Derive the per-type rows (count + value summary) from a stored selections object. ALWAYS all 9.
function typeRows(sel = {}) {
  const c = sel.country || {}; const cr = sel.creative || {};
  const arr = (a) => (Array.isArray(a) ? a : []);
  const multi = arr(c.multi); const single = arr(c.single);
  return [
    { key: 'duplicate', label: 'Duplicate', count: Number(sel.duplicates) || 0, detail: '' },
    { key: 'dd-fb', label: 'DD-FB (Facebook only)', count: sel.ddfb ? 1 : 0, detail: '' },
    { key: 'dd-ig', label: 'DD-IG (Instagram only)', count: sel.ddig ? 1 : 0, detail: '' },
    { key: 'keyword', label: 'Keyword Expansion', count: arr(sel.keywordSets).length, detail: arr(sel.keywordSets).map((s) => `${arr(s).length}kw`).join(', ') },
    { key: 'keyword-ai', label: 'Keyword Expansion AI', count: arr(sel.keywordAi).length, detail: arr(sel.keywordAi).join(', ') },
    { key: 'country', label: 'Country Expansion', count: (multi.length ? 1 : 0) + single.length, detail: [multi.length ? `combined [${multi.join(',')}]` : '', single.length ? `single [${single.join(',')}]` : ''].filter(Boolean).join(' · ') },
    { key: 'creative', label: 'Creative Expansion', count: arr(cr.banners).length, detail: arr(cr.banners).map((b) => `"${String(b).slice(0, 18)}"`).join(', ') },
    { key: 'article', label: 'Article Expansion', count: arr(sel.articles).length, detail: arr(sel.articles).map((k) => `"${String(k).slice(0, 18)}"`).join(', ') },
    { key: 'language', label: 'Language Expansion', count: arr(sel.languages).length, detail: arr(sel.languages).join(', ') },
    { key: 'angle', label: 'Article + Creative Angle', count: arr(sel.angles).filter((a) => String(a?.keyword || '').trim()).length, detail: arr(sel.angles).map((a) => `"${String(a?.keyword || '').slice(0, 16)}"`).join(', ') },
  ];
}

export default function ExpansionHistoryView() {
  const [history, setHistory] = useState(null);
  const [err, setErr] = useState('');
  const [feed, setFeed] = useState('all');
  const [type, setType] = useState('all');   // 'all' | a type key (only entries that used it)

  useEffect(() => { (async () => { try { setHistory((await getExpansionHistory()).history || []); } catch (e) { setErr(e.message); } })(); }, []);

  const filtered = useMemo(() => {
    return (history || []).filter((h) => {
      if (feed !== 'all' && feedKey(h.feed) !== feed) return false;
      if (type !== 'all') { const r = typeRows(h.selections).find((x) => x.key === type); if (!r || r.count <= 0) return false; }
      return true;
    });
  }, [history, feed, type]);

  const chip = (on) => ({ fontSize: 12, padding: '5px 12px', borderRadius: 999, border: `1px solid ${on ? 'var(--primary,#6366f1)' : 'var(--border)'}`, background: on ? 'var(--primary,#6366f1)' : 'transparent', color: on ? '#fff' : 'var(--text)', cursor: 'pointer' });
  const fmtBid = (sel = {}) => { const b = sel.bid || {}; return b.strategy === 'target_roas' ? `Target ROAS ${b.roas || 70}%` : 'Lowest Cost'; };

  return (
    <div className="main">
      <h1>AI Expansion — History</h1>
      <p style={{ color: 'var(--text-muted)', fontSize: 13, marginTop: 2 }}>Every expansion you've fired, with all nine types and the values used.</p>

      <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', alignItems: 'center', margin: '14px 0' }}>
        <div style={{ display: 'flex', gap: 6 }}>{FEEDS.map(([k, l]) => <button key={k} style={chip(feed === k)} onClick={() => setFeed(k)}>{l}</button>)}</div>
        <select value={type} onChange={(e) => setType(e.target.value)} style={{ padding: '6px 10px', fontSize: 12.5, background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 8, color: 'var(--text)' }}>
          <option value="all">All types</option>
          {typeRows({}).map((r) => <option key={r.key} value={r.key}>Used: {r.label}</option>)}
        </select>
      </div>

      {err && <div style={{ color: 'var(--danger)', fontSize: 13 }}>{err}</div>}
      {history && filtered.length === 0 && <div style={{ color: 'var(--text-muted)', fontSize: 13 }}>No expansions yet{feed !== 'all' || type !== 'all' ? ' for this filter' : ''}.</div>}

      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        {filtered.map((h) => {
          const rows = typeRows(h.selections);
          return (
            <div key={h.id} className="stat" style={{ padding: 14 }}>
              <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, flexWrap: 'wrap', marginBottom: 10 }}>
                <span style={{ fontSize: 11, fontWeight: 700, padding: '2px 8px', borderRadius: 6, background: 'var(--surface-2)', color: 'var(--text-muted)' }}>{h.feed || '—'}</span>
                <span style={{ fontWeight: 600, fontSize: 13.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: 540 }} title={h.sourceName}>{h.sourceName || h.sourceFbId}</span>
                <span style={{ marginLeft: 'auto', fontSize: 12, color: 'var(--text-muted)' }}>{new Date(h.at).toLocaleString()}</span>
              </div>
              <div style={{ fontSize: 12.5, color: 'var(--text-muted)', marginBottom: 10 }}>
                <b style={{ color: 'var(--text)' }}>{h.total}</b> campaign{h.total === 1 ? '' : 's'} · {fmtBid(h.selections)} · ${(h.selections?.budget) || '?'}/day
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))', gap: 8 }}>
                {rows.map((r) => {
                  const on = r.count > 0;
                  return (
                    <div key={r.key} style={{ display: 'flex', flexDirection: 'column', gap: 2, padding: '7px 10px', borderRadius: 8, border: '1px solid var(--border)', background: on ? 'var(--surface-2)' : 'transparent', opacity: on ? 1 : 0.55 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <span style={{ fontSize: 12.5, fontWeight: 600 }}>{r.label}</span>
                        <span style={{ marginLeft: 'auto', fontSize: 12.5, fontWeight: 700, color: on ? 'var(--success,#16a34a)' : 'var(--text-muted)' }}>{r.count}</span>
                      </div>
                      {on && r.detail && <div style={{ fontSize: 11, color: 'var(--text-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={r.detail}>{r.detail}</div>}
                    </div>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
