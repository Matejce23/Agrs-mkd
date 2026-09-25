import React, { useEffect, useMemo, useState } from 'react';
import { getPrompts, addPrompt, updatePrompt, deletePrompt, addPromptCategory, renamePromptCategory, deletePromptCategory } from '../api.js';

// Downscale a picked image file to a small JPEG data URL (keeps the shared store light).
function fileToDataUrl(file, max = 900, q = 0.72) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      const s = Math.min(1, max / Math.max(img.width, img.height));
      const c = document.createElement('canvas');
      c.width = Math.round(img.width * s); c.height = Math.round(img.height * s);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      resolve(c.toDataURL('image/jpeg', q));
    };
    img.onerror = (e) => { URL.revokeObjectURL(url); reject(e); };
    img.src = url;
  });
}

const field = { display: 'flex', flexDirection: 'column', gap: 5, marginBottom: 12 };
const lbl = { fontSize: 12, color: 'var(--text-muted)' };
const inp = { background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 8, padding: '8px 10px', color: 'var(--text)', font: 'inherit', fontSize: 13 };

export default function PromptLibraryView() {
  const [prompts, setPrompts] = useState([]);
  const [categories, setCategories] = useState([]);
  const [cat, setCat] = useState('All');
  const [copiedId, setCopiedId] = useState('');
  const [modal, setModal] = useState(null);     // null | { mode, id?, name, category, text, images:[] }
  const [manageOpen, setManageOpen] = useState(false);
  const [newCat, setNewCat] = useState('');
  const [catDraft, setCatDraft] = useState({});  // original -> edited name
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => { (async () => { try { const r = await getPrompts(); setPrompts(r.prompts || []); setCategories(r.categories || []); } catch (e) { setErr(e.message); } })(); }, []);

  function applyStore(r) { setPrompts(r.prompts || []); setCategories(r.categories || []); }

  // All categories that should show as buttons = stored categories ∪ any used by a prompt.
  const catCounts = useMemo(() => {
    const counts = {};
    for (const c of categories) counts[c] = 0;
    for (const p of prompts) { const c = p.category || 'General'; counts[c] = (counts[c] || 0) + 1; }
    return Object.entries(counts).sort((a, b) => a[0].localeCompare(b[0]));
  }, [prompts, categories]);
  const knownCats = useMemo(() => catCounts.map(([c]) => c), [catCounts]);
  // Oldest first, newest at the bottom. Seeds carry no createdAt → they count as the oldest and keep
  // their stored order; everything added later follows by creation time.
  const ordered = useMemo(() => prompts
    .map((p, i) => ({ p, i, t: p.createdAt ? Date.parse(p.createdAt) || 0 : -1 }))
    .sort((a, b) => (a.t - b.t) || (a.i - b.i))
    .map((x) => x.p), [prompts]);
  const shown = cat === 'All' ? ordered : ordered.filter((p) => (p.category || 'General') === cat);

  async function copyText(p) {
    try { await navigator.clipboard.writeText(p.text || ''); setCopiedId(p.id); setTimeout(() => setCopiedId(''), 1500); } catch { /* */ }
  }

  function openAdd() { setErr(''); setModal({ mode: 'add', name: '', category: knownCats[0] || 'General', text: '', images: [] }); }
  function openEdit(p) { setErr(''); setModal({ mode: 'edit', id: p.id, name: p.name || '', category: p.category || 'General', text: p.text || '', images: [...(p.images || [])] }); }

  async function pickImages(files) {
    const room = 2 - modal.images.length;
    const take = Array.from(files).slice(0, Math.max(0, room));
    const urls = [];
    for (const f of take) { try { urls.push(await fileToDataUrl(f)); } catch { /* skip */ } }
    setModal((m) => ({ ...m, images: [...m.images, ...urls].slice(0, 2) }));
  }

  async function save() {
    if (!modal.text.trim()) { setErr('Prompt text is required.'); return; }
    if (modal.images.length < 1) { setErr('Add at least 1 image (max 2).'); return; }
    setBusy(true); setErr('');
    const payload = { name: modal.name.trim(), category: (modal.category || 'General').trim() || 'General', text: modal.text, images: modal.images };
    try {
      const r = modal.mode === 'edit' ? await updatePrompt(modal.id, payload) : await addPrompt(payload);
      applyStore(r); setModal(null);
    } catch (e) { setErr(e.message); } finally { setBusy(false); }
  }

  async function remove(p) {
    if (!window.confirm(`Delete prompt "${p.name || 'untitled'}" for everyone?`)) return;
    try { applyStore(await deletePrompt(p.id)); } catch (e) { setErr(e.message); }
  }

  async function createCategory() {
    const name = newCat.trim();
    if (!name) return;
    try { applyStore(await addPromptCategory(name)); setNewCat(''); } catch (e) { setErr(e.message); }
  }
  async function renameCategory(from) {
    const to = (catDraft[from] ?? from).trim();
    if (!to || to === from) { setCatDraft((d) => { const n = { ...d }; delete n[from]; return n; }); return; }
    try { applyStore(await renamePromptCategory(from, to)); if (cat === from) setCat(to); setCatDraft((d) => { const n = { ...d }; delete n[from]; return n; }); }
    catch (e) { setErr(e.message); }
  }
  async function removeCategory(name, count) {
    if (!window.confirm(count > 0 ? `Delete "${name}"? Its ${count} prompt(s) move to General.` : `Delete category "${name}"?`)) return;
    try { applyStore(await deletePromptCategory(name)); if (cat === name) setCat('All'); } catch (e) { setErr(e.message); }
  }

  return (
    <div className="main">
      <div className="page-head">
        <div><h1>Prompt Library</h1><p>Shared image-creative prompts — everyone sees and edits the same library. Filter by category, copy, or add your own.</p></div>
        <button className="btn primary" onClick={openAdd}>+ Add prompt</button>
      </div>

      {err && <div style={{ color: 'var(--danger)', fontSize: 13, marginBottom: 12 }}>{err}</div>}

      {/* category filters — All first, then each category with a count, then a single Manage button */}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 16, alignItems: 'center' }}>
        <CatBtn label="All" count={prompts.length} active={cat === 'All'} onClick={() => setCat('All')} />
        {catCounts.map(([c, n]) => <CatBtn key={c} label={c} count={n} active={cat === c} onClick={() => setCat(c)} />)}
        <button onClick={() => { setErr(''); setNewCat(''); setCatDraft({}); setManageOpen(true); }} title="Add, rename or delete categories"
          style={{ fontSize: 11.5, padding: '4px 10px', borderRadius: 999, cursor: 'pointer', border: '1px dashed var(--border)', background: 'transparent', color: 'var(--text-muted)' }}>⚙ Manage categories</button>
      </div>

      {/* Uniform card grid: every card has the same image strip (2 tiles), title row, 2-line description,
          fixed-height prompt box and action row — so rows line up no matter how many images a prompt has. */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(max(230px, calc((100% - 6 * 14px) / 7)), 1fr))', gap: 14,   /* max 7 per row; fewer on smaller screens */ alignItems: 'stretch' }}>
        {shown.map((p) => {
          const imgs = (p.images || []).filter(Boolean);
          const tiles = imgs.length === 0 ? [] : imgs.length === 1 ? [imgs[0], imgs[0]] : imgs.slice(0, 2);   // 1 image → shown twice
          const desc = p.tag || p.note || '';
          return (
            <div key={p.id} style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 'var(--radius)', padding: 10, display: 'flex', flexDirection: 'column', gap: 8, minWidth: 0 }}>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gridTemplateRows: 'minmax(0, 1fr)', gap: 2, borderRadius: 6, overflow: 'hidden', background: 'var(--surface-2)', aspectRatio: '8/5' }}>
                {tiles.length ? tiles.map((src, i) => (
                  <img key={i} src={src} alt="" loading="lazy" style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block', minHeight: 0 }} />
                )) : <div style={{ gridColumn: '1 / -1', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 11.5, color: 'var(--text-muted)' }}>No preview</div>}
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                <span title={p.name || 'Untitled'} style={{ fontWeight: 600, fontSize: 12.5, flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{p.name || 'Untitled'}</span>
                <span style={{ fontSize: 10.5, padding: '1px 7px', borderRadius: 999, background: 'var(--surface-2)', border: '1px solid var(--border)', color: 'var(--text-muted)', whiteSpace: 'nowrap', maxWidth: '45%', overflow: 'hidden', textOverflow: 'ellipsis' }}>{p.category || 'General'}</span>
              </div>
              <div title={desc} style={{ fontSize: 11, lineHeight: 1.4, color: 'var(--text-muted)', height: '2.8em', overflow: 'hidden', display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical' }}>{desc}</div>
              <pre style={{ margin: 0, fontSize: 11, lineHeight: 1.45, color: 'var(--text)', whiteSpace: 'pre-wrap', wordBreak: 'break-word', height: 96, overflow: 'auto', background: 'var(--surface-2)', border: '1px solid var(--border)', borderRadius: 6, padding: 8, fontFamily: 'inherit' }}>{p.text}</pre>
              <div style={{ display: 'flex', gap: 6, marginTop: 'auto' }}>
                <button className="btn primary" style={{ flex: 1, padding: '6px 8px', fontSize: 12 }} onClick={() => copyText(p)}>{copiedId === p.id ? 'Copied ✓' : 'Copy prompt'}</button>
                <button className="btn" style={{ padding: '6px 10px', fontSize: 12 }} onClick={() => openEdit(p)}>Edit</button>
                <button className="btn" onClick={() => remove(p)} style={{ padding: '6px 10px', fontSize: 12, color: 'var(--danger)' }}>Delete</button>
              </div>
            </div>
          );
        })}
      </div>

      {shown.length === 0 && <div style={{ color: 'var(--text-muted)', fontSize: 13, marginTop: 8 }}>No prompts in this category yet.</div>}

      {modal && (
        <div onClick={() => !busy && setModal(null)} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)', display: 'flex', alignItems: 'flex-start', justifyContent: 'center', padding: 30, zIndex: 50, overflow: 'auto' }}>
          <div onClick={(e) => e.stopPropagation()} style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 'var(--radius)', width: 'min(560px, 100%)', padding: 20 }}>
            <div style={{ display: 'flex', alignItems: 'center', marginBottom: 14 }}>
              <h2 style={{ margin: 0, fontSize: 16, flex: 1 }}>{modal.mode === 'edit' ? 'Edit prompt' : 'Add prompt'}</h2>
              <button className="btn" onClick={() => !busy && setModal(null)}>✕</button>
            </div>

            <div style={field}><label style={lbl}>Name (optional)</label>
              <input style={inp} value={modal.name} onChange={(e) => setModal({ ...modal, name: e.target.value })} placeholder="e.g. Dark Overlay + Red CTA" /></div>

            <div style={field}><label style={lbl}>Category</label>
              <input style={inp} list="prompt-cats" value={modal.category} onChange={(e) => setModal({ ...modal, category: e.target.value })} placeholder="Pick or type a category" />
              <datalist id="prompt-cats">{knownCats.map((c) => <option key={c} value={c} />)}</datalist></div>

            <div style={field}><label style={lbl}>Prompt text</label>
              <textarea style={{ ...inp, minHeight: 160, resize: 'vertical', fontFamily: 'inherit' }} value={modal.text} onChange={(e) => setModal({ ...modal, text: e.target.value })} placeholder="The full image-generation prompt…" /></div>

            <div style={field}><label style={lbl}>Images — {modal.images.length}/2 (min 1, max 2)</label>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                {modal.images.map((src, i) => (
                  <div key={i} style={{ position: 'relative' }}>
                    <img src={src} alt="" style={{ width: 84, height: 112, objectFit: 'cover', borderRadius: 8, border: '1px solid var(--border)' }} />
                    <span onClick={() => setModal({ ...modal, images: modal.images.filter((_, j) => j !== i) })}
                      style={{ position: 'absolute', top: -7, right: -7, width: 20, height: 20, borderRadius: 999, background: 'var(--danger)', color: '#fff', fontSize: 12, display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer' }}>×</span>
                  </div>
                ))}
                {modal.images.length < 2 && (
                  <label style={{ width: 84, height: 112, border: '1px dashed var(--border)', borderRadius: 8, display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer', color: 'var(--text-muted)', fontSize: 12, textAlign: 'center' }}>
                    + Upload
                    <input type="file" accept="image/*" multiple style={{ display: 'none' }} onChange={(e) => { pickImages(e.target.files); e.target.value = ''; }} />
                  </label>
                )}
              </div></div>

            {err && <div style={{ color: 'var(--danger)', fontSize: 13, marginBottom: 10 }}>{err}</div>}
            <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
              <button className="btn" onClick={() => setModal(null)} disabled={busy}>Cancel</button>
              <button className="btn primary" onClick={save} disabled={busy}>{busy ? 'Saving…' : (modal.mode === 'edit' ? 'Save changes' : 'Add prompt')}</button>
            </div>
          </div>
        </div>
      )}

      {manageOpen && (
        <div onClick={() => setManageOpen(false)} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)', display: 'flex', alignItems: 'flex-start', justifyContent: 'center', padding: 30, zIndex: 50, overflow: 'auto' }}>
          <div onClick={(e) => e.stopPropagation()} style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 'var(--radius)', width: 'min(460px, 100%)', padding: 20 }}>
            <div style={{ display: 'flex', alignItems: 'center', marginBottom: 14 }}>
              <h2 style={{ margin: 0, fontSize: 16, flex: 1 }}>Manage categories</h2>
              <button className="btn" onClick={() => setManageOpen(false)}>✕</button>
            </div>

            {/* add a new category */}
            <div style={{ display: 'flex', gap: 8, marginBottom: 14 }}>
              <input style={{ ...inp, flex: 1 }} value={newCat} placeholder="New category name"
                onChange={(e) => setNewCat(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') createCategory(); }} />
              <button className="btn primary" onClick={createCategory} disabled={!newCat.trim()}>Add</button>
            </div>

            {err && <div style={{ color: 'var(--danger)', fontSize: 13, marginBottom: 10 }}>{err}</div>}

            {/* existing categories — rename inline, or delete */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, maxHeight: '50vh', overflow: 'auto' }}>
              {catCounts.length === 0 && <div style={{ fontSize: 13, color: 'var(--text-muted)' }}>No categories yet.</div>}
              {catCounts.map(([c, n]) => {
                const draft = catDraft[c] ?? c;
                const dirty = draft.trim() && draft.trim() !== c;
                return (
                  <div key={c} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <input style={{ ...inp, flex: 1, padding: '6px 10px' }} value={draft}
                      onChange={(e) => setCatDraft((d) => ({ ...d, [c]: e.target.value }))}
                      onKeyDown={(e) => { if (e.key === 'Enter') renameCategory(c); }} />
                    <span style={{ fontSize: 11.5, color: 'var(--text-muted)', minWidth: 54, textAlign: 'right' }}>{n} prompt{n === 1 ? '' : 's'}</span>
                    {dirty && <button className="btn primary" style={{ padding: '6px 10px' }} onClick={() => renameCategory(c)}>Save</button>}
                    <button className="btn" style={{ padding: '6px 10px', color: 'var(--danger)' }} title="Delete category" onClick={() => removeCategory(c, n)}>🗑</button>
                  </div>
                );
              })}
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 16 }}>
              <button className="btn" onClick={() => setManageOpen(false)}>Done</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function CatBtn({ label, count, active, onClick }) {
  return (
    <button onClick={onClick} style={{
      fontSize: 11.5, padding: '4px 10px', borderRadius: 999, cursor: 'pointer',
      border: '1px solid ' + (active ? 'var(--accent)' : 'var(--border)'),
      background: active ? 'var(--accent)' : 'transparent', color: active ? '#fff' : 'var(--text)',
    }}>{label} <span style={{ opacity: 0.7 }}>({count})</span></button>
  );
}
