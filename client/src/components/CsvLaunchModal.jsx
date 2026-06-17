import React, { useMemo, useState } from 'react';
import { csvPrepare } from '../api.js';

const FEEDS = [{ id: 'mine', label: 'Mine' }, { id: 'predicto', label: 'Predicto' }, { id: 'tarzo', label: 'Tarzo' }];
const box = { background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 'var(--radius)', width: 'min(680px, 100%)', padding: 22 };
const inp = { background: 'var(--bg)', border: '1px solid var(--border)', borderRadius: 8, padding: '8px 10px', color: 'var(--text)', font: 'inherit', fontSize: 13 };

// Launch from a CSV instead of the ad-spy scan. Parses keyword;headline rows, resolves them
// (fresh = AI keywords, existing = existing articles in a feed), shows readiness + count, then
// hands the prepared items to the parent's normal launch path.
export default function CsvLaunchModal({ feeds, langCount = 1, language = 'EN', busy, onClose, onLaunch }) {
  const [mode, setMode] = useState('fresh');           // fresh | existing
  const [feed, setFeed] = useState('mine');
  const [fileName, setFileName] = useState('');
  const [rows, setRows] = useState(null);
  const [prep, setPrep] = useState(null);              // { items, total, loaded, notFound }
  const [phase, setPhase] = useState('');              // '' | 'preparing'
  const [err, setErr] = useState('');

  function parseFile(file) {
    setErr(''); setPrep(null); setFileName(file?.name || '');
    const reader = new FileReader();
    reader.onload = () => {
      const text = String(reader.result || '');
      const parsed = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).map((l) => {
        const i = l.indexOf(';');
        if (i < 0) return null;
        return { keyword: l.slice(0, i).trim(), headline: l.slice(i + 1).trim() };
      }).filter((r) => r && r.keyword);
      if (!parsed.length) { setErr('No valid rows. Each line must be  keyword;headline'); setRows(null); return; }
      setRows(parsed);
    };
    reader.onerror = () => setErr('Could not read the file.');
    reader.readAsText(file);
  }

  async function prepare() {
    if (!rows?.length) { setErr('Choose a .csv file first.'); return; }
    setPhase('preparing'); setErr('');
    try {
      const r = await csvPrepare({ mode, feed: mode === 'existing' ? feed : undefined, language, rows });
      setPrep(r);
    } catch (e) { setErr(e.message); } finally { setPhase(''); }
  }

  const feedsCount = mode === 'existing' ? 1 : Math.max(1, feeds.length);
  const campaigns = prep ? prep.loaded * feedsCount * Math.max(1, langCount) : 0;
  const canLaunch = prep && prep.loaded > 0 && !busy && phase !== 'preparing';

  const formatHint = mode === 'fresh'
    ? 'main-keyword;headline'
    : 'article-keyword;headline';

  return (
    <div onClick={onClose} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)', display: 'flex', alignItems: 'flex-start', justifyContent: 'center', padding: 30, zIndex: 70, overflow: 'auto' }}>
      <div onClick={(e) => e.stopPropagation()} style={box}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 12 }}>
          <h2 style={{ margin: 0, fontSize: 16, flex: 1 }}>Launch from CSV</h2>
          <button className="btn" onClick={onClose}>✕</button>
        </div>

        {/* how it works */}
        <div style={{ fontSize: 12, color: 'var(--text-muted)', lineHeight: 1.55, background: 'var(--surface-2)', border: '1px solid var(--border)', borderRadius: 8, padding: '10px 12px', marginBottom: 14 }}>
          One row per campaign, semicolon-separated, <b>no header line</b>. Geo, language, preset and creative come from the
          launch screen — set <b>Creative = AI + Choose prompts</b> and <b>API = New Api</b> before launching. Dedupe is off
          (every row launches).
          <div style={{ marginTop: 6 }}>
            <b>RSOC Fresh</b> — new keywords: <code>main-keyword;headline</code> (headline = the on-image banner text). Launches on the feeds checked on the screen.
          </div>
          <div style={{ marginTop: 3 }}>
            <b>Existing Articles</b> — <code>article-keyword;headline</code> where article-keyword is the exact, unique keyword of an article that already exists in the chosen feed. Launches in that feed only.
          </div>
        </div>

        {/* mode + feed */}
        <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', alignItems: 'flex-end', marginBottom: 12 }}>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12, color: 'var(--text-muted)' }}>Mode
            <select style={inp} value={mode} onChange={(e) => { setMode(e.target.value); setPrep(null); }}>
              <option value="fresh">RSOC Fresh (new keywords)</option>
              <option value="existing">Existing Articles</option>
            </select>
          </label>
          {mode === 'existing' && (
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12, color: 'var(--text-muted)' }}>Articles feed
              <select style={inp} value={feed} onChange={(e) => { setFeed(e.target.value); setPrep(null); }}>
                {FEEDS.map((f) => <option key={f.id} value={f.id}>{f.label}</option>)}
              </select>
            </label>
          )}
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12, color: 'var(--text-muted)' }}>CSV file ({formatHint})
            <input type="file" accept=".csv,text/csv,text/plain" onChange={(e) => { if (e.target.files[0]) parseFile(e.target.files[0]); e.target.value = ''; }} style={{ fontSize: 12 }} />
          </label>
        </div>

        {rows && <div style={{ fontSize: 12.5, marginBottom: 10 }}>{fileName ? `${fileName}: ` : ''}{rows.length} row{rows.length === 1 ? '' : 's'} parsed. {!prep && <button className="btn" style={{ padding: '4px 12px', marginLeft: 6 }} onClick={prepare} disabled={phase === 'preparing'}>{phase === 'preparing' ? 'Loading…' : (mode === 'existing' ? 'Load articles' : 'Prepare')}</button>}</div>}

        {err && <div style={{ color: 'var(--danger)', fontSize: 13, marginBottom: 10 }}>{err}</div>}

        {prep && (
          <div style={{ border: '1px solid var(--border)', borderRadius: 8, padding: 12, marginBottom: 14, fontSize: 13 }}>
            {mode === 'existing'
              ? <div>Articles loaded: <b style={{ color: prep.loaded === prep.total ? 'var(--success, #16a34a)' : 'var(--text)' }}>{prep.loaded}/{prep.total}</b>{prep.notFound?.length ? <span style={{ color: 'var(--danger)' }}> · {prep.notFound.length} not found</span> : ' · all found ✓'}</div>
              : <div>{prep.total} keyword{prep.total === 1 ? '' : 's'} ready.</div>}
            <div style={{ marginTop: 6, fontWeight: 600 }}>{campaigns} campaign{campaigns === 1 ? '' : 's'} will launch{feedsCount > 1 || langCount > 1 ? ` (${prep.loaded} × ${feedsCount} feed${feedsCount === 1 ? '' : 's'}${langCount > 1 ? ` × ${langCount} lang` : ''})` : ''}.</div>
            {mode === 'existing' && prep.notFound?.length > 0 && (
              <details style={{ marginTop: 8 }}>
                <summary style={{ cursor: 'pointer', color: 'var(--danger)', fontSize: 12 }}>{prep.notFound.length} not found (won't launch)</summary>
                <div style={{ fontSize: 11.5, color: 'var(--text-muted)', marginTop: 6, maxHeight: 140, overflow: 'auto', whiteSpace: 'pre-wrap' }}>{prep.notFound.join('\n')}</div>
              </details>
            )}
          </div>
        )}

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
          <button className="btn" onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={!canLaunch} onClick={() => onLaunch(prep.items, { mode, feed })}>
            {busy === 'launch' ? 'Starting…' : `Launch ${campaigns || ''}`.trim()}
          </button>
        </div>
      </div>
    </div>
  );
}
