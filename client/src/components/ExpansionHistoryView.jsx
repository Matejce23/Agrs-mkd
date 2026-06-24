import React, { useEffect, useMemo, useState } from 'react';
import { getExpansionHistory } from '../api.js';

// AI Expansion history (mat/tale). One card per SOURCE campaign — every Expand on it merges into the same
// card. Each of the 10 types shows its TOTAL count plus a dated sub-row per expansion that used it.
const feedKey = (f) => { const s = String(f || '').toLowerCase(); if (s.includes('mine')) return 'mine'; if (s.includes('tarzo')) return 'tarzo'; if (s.includes('predicto')) return 'predicto'; return 'other'; };
const FEEDS = [['all', 'All feeds'], ['mine', 'Mine'], ['tarzo', 'Tarzo'], ['predicto', 'Predicto']];
const arr = (a) => (Array.isArray(a) ? a : []);
const shortDate = (iso) => { try { return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }); } catch { return ''; } };

// For ONE run's selections, the count + a value summary per type.
function runTypes(sel = {}) {
  const c = sel.country || {}; const cr = sel.creative || {};
  const multi = arr(c.multi); const single = arr(c.single);
  return [
    { key: 'duplicate', label: 'Duplicate', count: Number(sel.duplicates) || 0, detail: '' },
    { key: 'dd-fb', label: 'DD-FB (Facebook only)', count: sel.ddfb ? 1 : 0, detail: '' },
    { key: 'dd-ig', label: 'DD-IG (Instagram only)', count: sel.ddig ? 1 : 0, detail: '' },
    { key: 'keyword', label: 'Keyword Expansion', count: arr(sel.keywordSets).length, detail: arr(sel.keywordSets).map((s) => `${arr(s).length}kw`).join(', ') },
    { key: 'keyword-ai', label: 'Keyword Expansion AI', count: arr(sel.keywordAi).length, detail: arr(sel.keywordAi).join(', ') },
    { key: 'country', label: 'Country Expansion', count: (multi.length ? 1 : 0) + single.length, detail: [multi.length ? `combined [${multi.join(',')}]` : '', single.length ? `single [${single.join(',')}]` : ''].filter(Boolean).join(' · ') },
    { key: 'creative', label: 'Creative Expansion', count: arr(cr.banners).length, detail: arr(cr.banners).map((b) => `"${String(b).slice(0, 16)}"`).join(', ') },
    { key: 'article', label: 'Article Expansion', count: arr(sel.articles).length, detail: arr(sel.articles).map((k) => `"${String(k).slice(0, 16)}"`).join(', ') },
    { key: 'language', label: 'Language Expansion', count: arr(sel.languages).length, detail: arr(sel.languages).map((l) => String(l).split(' - ')[0]).join(', ') },
    { key: 'angle', label: 'Article + Creative Angle', count: arr(sel.angles).filter((a) => String(a?.keyword || '').trim()).length, detail: arr(sel.angles).map((a) => `"${String(a?.keyword || '').slice(0, 14)}"`).join(', ') },
  ];
}

// Normalize an entry to runs[] (back-compat with old flat entries), then aggregate per type.
function aggregate(entry) {
  const runs = arr(entry.runs).length ? entry.runs : (entry.selections ? [{ at: entry.at, selections: entry.selections }] : []);
  const order = runTypes({}).map((t) => ({ key: t.key, label: t.label, count: 0, rows: [] }));
  const byKey = Object.fromEntries(order.map((o) => [o.key, o]));
  for (const r of runs) {
    for (const t of runTypes(r.selections || {})) {
      if (t.count > 0) { byKey[t.key].count += t.count; byKey[t.key].rows.push({ at: r.at, detail: t.detail, count: t.count }); }
    }
  }
  return order;
}

export default function ExpansionHistoryView() {
  const [history, setHistory] = useState(null);
  const [err, setErr] = useState('');
  const [feed, setFeed] = useState('all');
  const [type, setType] = useState('all');

  useEffect(() => { (async () => { try { setHistory((await getExpansionHistory()).history || []); } catch (e) { setErr(e.message); } })(); }, []);

  const filtered = useMemo(() => (history || []).filter((h) => {
    if (feed !== 'all' && feedKey(h.feed) !== feed) return false;
    if (type !== 'all') { const r = aggregate(h).find((x) => x.key === type); if (!r || r.count <= 0) return false; }
    return true;
  }), [history, feed, type]);

  const chip = (on) => ({ fontSize: 12, padding: '5px 12px', borderRadius: 999, border: `1px solid ${on ? 'var(--primary,#6366f1)' : 'var(--border)'}`, background: on ? 'var(--primary,#6366f1)' : 'transparent', color: on ? '#fff' : 'var(--text)', cursor: 'pointer' });

  return (
    <div className="main">
      <h1>AI Expansion — History</h1>
      <p style={{ color: 'var(--text-muted)', fontSize: 13, marginTop: 2 }}>One card per campaign — every expansion you fire on it is merged in, with all ten types and the values used (dated).</p>

      <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', alignItems: 'center', margin: '14px 0' }}>
        <div style={{ display: 'flex', gap: 6 }}>{FEEDS.map(([k, l]) => <button key={k} style={chip(feed === k)} onClick={() => setFeed(k)}>{l}</button>)}</div>
        <select value={type} onChange={(e) => setType(e.target.value)} style={{ padding: '6px 10px', fontSize: 12.5, background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 8, color: 'var(--text)' }}>
          <option value="all">All types</option>
          {runTypes({}).map((r) => <option key={r.key} value={r.key}>Used: {r.label}</option>)}
        </select>
      </div>

      {err && <div style={{ color: 'var(--danger)', fontSize: 13 }}>{err}</div>}
      {history && filtered.length === 0 && <div style={{ color: 'var(--text-muted)', fontSize: 13 }}>No expansions yet{feed !== 'all' || type !== 'all' ? ' for this filter' : ''}.</div>}

      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        {filtered.map((h) => {
          const rows = aggregate(h);
          const runCount = arr(h.runs).length || (h.selections ? 1 : 0);
          return (
            <div key={h.id} className="stat" style={{ padding: 14 }}>
              <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, flexWrap: 'wrap', marginBottom: 10 }}>
                <span style={{ fontSize: 11, fontWeight: 700, padding: '2px 8px', borderRadius: 6, background: 'var(--surface-2)', color: 'var(--text-muted)' }}>{h.feed || '—'}</span>
                <span style={{ fontWeight: 600, fontSize: 13.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: 540 }} title={h.sourceName}>{h.sourceName || h.sourceFbId}</span>
                <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>· <b style={{ color: 'var(--text)' }}>{h.total}</b> campaigns over {runCount} expansion{runCount === 1 ? '' : 's'}</span>
                <span style={{ marginLeft: 'auto', fontSize: 12, color: 'var(--text-muted)' }}>last {shortDate(h.at)}</span>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))', gap: 8 }}>
                {rows.map((r) => {
                  const on = r.count > 0;
                  return (
                    <div key={r.key} style={{ padding: '8px 10px', borderRadius: 8, border: '1px solid var(--border)', background: on ? 'var(--surface-2)' : 'transparent', opacity: on ? 1 : 0.5 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <span style={{ fontSize: 12.5, fontWeight: 600 }}>{r.label}</span>
                        <span style={{ marginLeft: 'auto', fontSize: 12.5, fontWeight: 700, color: on ? 'var(--success,#16a34a)' : 'var(--text-muted)' }}>{r.count}</span>
                      </div>
                      {on && r.rows.map((x, i) => (
                        <div key={i} style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 3, display: 'flex', gap: 6 }}>
                          <span style={{ flexShrink: 0, opacity: 0.8 }}>{shortDate(x.at)}</span>
                          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{x.detail || `${x.count}`}</span>
                        </div>
                      ))}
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
