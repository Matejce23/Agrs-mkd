import React, { useEffect, useMemo, useState } from 'react';
import { getPrompts } from '../api.js';

// Pick prompts from the shared Prompt Library for AI-creative generation. Multi-select with images +
// category filter (same look as the library). Number of prompts chosen = number of creatives created.
export default function PromptPicker({ initialSelectedIds = [], max = 10, onDone, onClose }) {
  const [prompts, setPrompts] = useState([]);
  const [categories, setCategories] = useState([]);
  const [cat, setCat] = useState('All');
  const [sel, setSel] = useState(() => new Set(initialSelectedIds));
  const [err, setErr] = useState('');

  useEffect(() => { (async () => { try { const r = await getPrompts(); setPrompts(r.prompts || []); setCategories(r.categories || []); } catch (e) { setErr(e.message); } })(); }, []);

  const catCounts = useMemo(() => {
    const counts = {};
    for (const c of categories) counts[c] = 0;
    for (const p of prompts) { const c = p.category || 'General'; counts[c] = (counts[c] || 0) + 1; }
    return Object.entries(counts).sort((a, b) => a[0].localeCompare(b[0]));
  }, [prompts, categories]);
  const shown = cat === 'All' ? prompts : prompts.filter((p) => (p.category || 'General') === cat);

  function toggle(p) {
    setSel((s) => {
      const n = new Set(s);
      if (n.has(p.id)) { n.delete(p.id); setErr(''); }
      else if (n.size >= max) { setErr(`You can choose up to ${max} prompts.`); }
      else { n.add(p.id); setErr(''); }
      return n;
    });
  }

  return (
    <div onClick={onClose} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)', display: 'flex', alignItems: 'flex-start', justifyContent: 'center', padding: 30, zIndex: 60, overflow: 'auto' }}>
      <div onClick={(e) => e.stopPropagation()} style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 'var(--radius)', width: 'min(940px, 100%)', padding: 20 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 14 }}>
          <h2 style={{ margin: 0, fontSize: 16, flex: 1 }}>Choose prompts — {sel.size}/{max} selected</h2>
          <button className="btn" onClick={onClose}>✕</button>
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: 16 }}>
          <CatBtn label="All" count={prompts.length} active={cat === 'All'} onClick={() => setCat('All')} />
          {catCounts.map(([c, n]) => <CatBtn key={c} label={c} count={n} active={cat === c} onClick={() => setCat(c)} />)}
        </div>

        {err && <div style={{ color: 'var(--danger)', fontSize: 13, marginBottom: 10 }}>{err}</div>}

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(190px, 1fr))', gap: 12, maxHeight: '55vh', overflow: 'auto' }}>
          {shown.map((p) => {
            const on = sel.has(p.id);
            return (
              <div key={p.id} onClick={() => toggle(p)} title={p.text || ''}
                style={{ position: 'relative', cursor: 'pointer', background: 'var(--surface-2)', border: '2px solid ' + (on ? 'var(--accent)' : 'var(--border)'), borderRadius: 10, overflow: 'hidden' }}>
                <div style={{ display: 'grid', gridTemplateColumns: (p.images?.length > 1 ? '1fr 1fr' : '1fr'), gap: 2 }}>
                  {(p.images || []).map((src, i) => <img key={i} src={src} alt="" loading="lazy" style={{ width: '100%', aspectRatio: '3/4', objectFit: 'cover', display: 'block' }} />)}
                </div>
                {on && <span style={{ position: 'absolute', top: 6, right: 6, width: 22, height: 22, borderRadius: 999, background: 'var(--accent)', color: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 13 }}>✓</span>}
                <div style={{ padding: '7px 9px', fontSize: 12, fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{p.name || 'Untitled'}</div>
              </div>
            );
          })}
        </div>
        {shown.length === 0 && <div style={{ color: 'var(--text-muted)', fontSize: 13, marginTop: 10 }}>No prompts in this category yet — add them in the Prompt Library.</div>}

        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 16 }}>
          <span style={{ fontSize: 12.5, color: 'var(--text-muted)' }}>{sel.size} prompt{sel.size === 1 ? '' : 's'} = {sel.size} creative{sel.size === 1 ? '' : 's'} per campaign</span>
          <div style={{ display: 'flex', gap: 10 }}>
            <button className="btn" onClick={onClose}>Cancel</button>
            <button className="btn primary" onClick={() => onDone(prompts.filter((p) => sel.has(p.id)))}>Done</button>
          </div>
        </div>
      </div>
    </div>
  );
}

function CatBtn({ label, count, active, onClick }) {
  return (
    <button onClick={onClick} style={{
      fontSize: 12.5, padding: '6px 12px', borderRadius: 999, cursor: 'pointer',
      border: '1px solid ' + (active ? 'var(--accent)' : 'var(--border)'),
      background: active ? 'var(--accent)' : 'transparent', color: active ? '#fff' : 'var(--text)',
    }}>{label} <span style={{ opacity: 0.7 }}>({count})</span></button>
  );
}
