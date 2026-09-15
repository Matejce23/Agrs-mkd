import React, { useMemo, useState } from 'react';
import { csvPrepare } from '../api.js';

const FEEDS = [{ id: 'mine', label: 'Mine' }, { id: 'predicto', label: 'Predicto' }, { id: 'tarzo', label: 'Tarzo' }, { id: 'visymo', label: 'Visymo' }];
const box = { background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 'var(--radius)', width: 'min(680px, 100%)', padding: 22 };
const inp = { background: 'var(--bg)', border: '1px solid var(--border)', borderRadius: 8, padding: '8px 10px', color: 'var(--text)', font: 'inherit', fontSize: 13 };

// Launch from a CSV instead of the ad-spy scan. Parses keyword;headline rows, resolves them
// (fresh = AI keywords, existing = existing articles in a feed), shows readiness + count, then
// hands the prepared items to the parent's normal launch path.
const CAT_LABEL = { none: 'No special', credit: 'Credit', employment: 'Employment', housing: 'Housing' };

// Which (feed, category) pairs in this CSV have no matching Auto preset. launchOne hard-skips those
// rows, so without this warning a CSV of Housing keywords just silently launches nothing.
function coverageGaps({ presetSel, counts, feeds, coverageByFeed, bidStrategyByFeed }) {
  if (presetSel !== 'auto' || !counts || !coverageByFeed) return [];
  const gaps = [];
  for (const cat of ['credit', 'employment', 'housing', 'none']) {
    if (!counts[cat]) continue;
    for (const f of feeds) {
      const strat = (bidStrategyByFeed || {})[f] === 'lc' ? 'lc' : 'troas';
      const cov = (coverageByFeed[f] || {})[strat] || {};
      if (cov[cat] === false) gaps.push({ feed: f, cat, strat, rows: counts[cat] });
    }
  }
  return gaps;
}

export default function CsvLaunchModal({ feeds, langCount = 1, language = 'EN', busy, canFormat = false,
  presetSel = 'auto', coverageByFeed = null, bidStrategyByFeed = null, onClose, onLaunch }) {
  const [mode, setMode] = useState('fresh');           // fresh | existing
  const [feed, setFeed] = useState('mine');
  const [format, setFormat] = useState('basic');       // basic = keyword;headline | langgeo = +lang;geo | full = +pills;lang;geo
  const [fileName, setFileName] = useState('');
  const [rawText, setRawText] = useState('');          // raw file text — rows re-parse when the format toggles
  const [prep, setPrep] = useState(null);              // { items, total, loaded, notFound }
  const [skip, setSkip] = useState('');                // mat/tale: skip first N prepared rows (blank = 0)
  const [take, setTake] = useState('');                // mat/tale: then launch M rows (blank = all remaining)
  const [phase, setPhase] = useState('');              // '' | 'preparing'
  const [err, setErr] = useState('');

  // Extended formats apply on fresh launches only.
  const fullFmt = canFormat && mode === 'fresh' && format === 'full';      // keyword;headline;pills;lang;geo
  const geoFmt = canFormat && mode === 'fresh' && format === 'langgeo';    // keyword;headline;lang;geo
  const perRowFmt = fullFmt || geoFmt;

  // Parse the raw file text into rows for the current format. basic = keyword;headline (headline may
  // contain ';'). langgeo = keyword;headline;lang;geo (4 fields). full = keyword;headline;pills;lang;geo (5 fields).
  // A header line ("main keyword;headline;lang;geo") would otherwise become a real campaign whose
  // keyword is literally "main keyword" — drop it if the first row's first field looks like a header.
  const isHeaderRow = (line) => /^(main[\s_-]*keyword|keyword|kw)$/i.test(String(line).split(';')[0].trim());

  const rows = useMemo(() => {
    if (!rawText) return null;
    const lines = String(rawText).split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    if (lines.length && isHeaderRow(lines[0])) lines.shift();
    const out = lines.map((l) => {
      if (fullFmt) {
        const [keyword = '', headline = '', pills = '', lang = '', geo = ''] = l.split(';').map((s) => s.trim());
        return keyword ? { keyword, headline, pills, lang, geo } : null;
      }
      if (geoFmt) {
        const [keyword = '', headline = '', lang = '', geo = ''] = l.split(';').map((s) => s.trim());
        return keyword ? { keyword, headline, lang, geo } : null;
      }
      const i = l.indexOf(';');
      if (i < 0) return null;
      return { keyword: l.slice(0, i).trim(), headline: l.slice(i + 1).trim() };
    }).filter((r) => r && r.keyword);
    return out.length ? out : null;
  }, [rawText, fullFmt, geoFmt]);

  function parseFile(file) {
    setErr(''); setPrep(null); setFileName(file?.name || '');
    const reader = new FileReader();
    reader.onload = () => setRawText(String(reader.result || ''));
    reader.onerror = () => setErr('Could not read the file.');
    reader.readAsText(file);
  }

  async function prepare() {
    if (!rows?.length) { setErr('Choose a .csv file first.'); return; }
    setPhase('preparing'); setErr('');
    try {
      const r = await csvPrepare({ mode, feed: mode === 'existing' ? feed : undefined, language, rows });
      setPrep(r); setSkip(''); setTake('');
    } catch (e) { setErr(e.message); } finally { setPhase(''); }
  }

  const feedsCount = mode === 'existing' ? 1 : Math.max(1, feeds.length);
  // Per-row formats (full / langgeo) launch each row in its own single language, so no language multiplier.
  const langMult = perRowFmt ? 1 : Math.max(1, langCount);
  // mat/tale only: skip the first N prepared rows, then launch M (blank M = all remaining). Lets you page
  // through a big file across runs — e.g. 0/150, then 150/150, then 300/150. Others launch everything.
  const skipN = canFormat ? Math.max(0, Math.floor(Number(skip) || 0)) : 0;
  const takeN = canFormat ? Math.max(0, Math.floor(Number(take) || 0)) : 0;
  const launchItems = prep ? (prep.items || []).slice(skipN, takeN > 0 ? skipN + takeN : undefined) : [];
  const effLoaded = launchItems.length;
  const campaigns = effLoaded * feedsCount * langMult;
  const canLaunch = prep && effLoaded > 0 && !busy && phase !== 'preparing';
  // Auto-preset coverage check for the categories actually present in this CSV.
  const launchFeeds = mode === 'existing' ? [feed] : feeds;
  const gaps = useMemo(
    () => coverageGaps({ presetSel, counts: prep?.categoryCounts, feeds: launchFeeds, coverageByFeed, bidStrategyByFeed }),
    [presetSel, prep, launchFeeds.join(','), coverageByFeed, bidStrategyByFeed],
  );
  const skippedRows = [...new Set(gaps.map((g) => g.cat))].reduce((s, c) => s + (prep?.categoryCounts?.[c] || 0), 0);

  const formatHint = mode === 'fresh'
    ? (fullFmt ? 'main-keyword;headline;pills;lang;geo' : geoFmt ? 'main-keyword;headline;lang;geo' : 'main-keyword;headline')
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
          {geoFmt && (
            <div style={{ marginTop: 6, paddingTop: 6, borderTop: '1px solid var(--border)' }}>
              <b>Lang + Geo format</b> — <code>main-keyword;headline;lang;geo</code>. <code>lang</code> = that row's language (e.g. <code>EN</code>). <code>geo</code> = country codes for one campaign (e.g. <code>us,ca,au</code>). Blank field falls back to the launch screen.
            </div>
          )}
          {fullFmt && (
            <div style={{ marginTop: 6, paddingTop: 6, borderTop: '1px solid var(--border)' }}>
              <b>Full format</b> — <code>main-keyword;headline;pills;lang;geo</code>. Pills are pipe-separated (<code>Light|Cushioned|Wide</code>) and fill the chosen prompt. <code>lang</code> = that row's language (e.g. <code>EN</code>). <code>geo</code> = country codes for one campaign (e.g. <code>us,ca,au</code>). Blank field falls back to the launch screen.
            </div>
          )}
        </div>

        {/* mode + feed */}
        <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', alignItems: 'flex-end', marginBottom: 12 }}>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12, color: 'var(--text-muted)' }}>Mode
            <select style={inp} value={mode} onChange={(e) => { setMode(e.target.value); setPrep(null); }}>
              <option value="fresh">RSOC Fresh (new keywords)</option>
              <option value="existing">Existing Articles</option>
            </select>
          </label>
          {canFormat && mode === 'fresh' && (
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12, color: 'var(--text-muted)' }}>Format
              <select style={inp} value={format} onChange={(e) => { setFormat(e.target.value); setPrep(null); }}>
                <option value="basic">main keyword;headline</option>
                <option value="langgeo">main keyword;headline;lang;geo</option>
                <option value="full">main keyword;headline;pills;lang;geo</option>
              </select>
            </label>
          )}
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
            {canFormat && (
              <div style={{ marginTop: 8 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5, color: 'var(--text-muted)', flexWrap: 'wrap' }}>
                  Skip first
                  <input type="number" min="0" max={prep.loaded} value={skip} placeholder="0" onChange={(e) => setSkip(e.target.value)} style={{ ...inp, width: 80, padding: '5px 8px' }} />
                  then launch
                  <input type="number" min="1" max={prep.loaded} value={take} placeholder={`all ${Math.max(0, prep.loaded - skipN)}`} onChange={(e) => setTake(e.target.value)} style={{ ...inp, width: 90, padding: '5px 8px' }} />
                  of {prep.loaded} {mode === 'existing' ? 'article' : 'keyword'}{prep.loaded === 1 ? '' : 's'}
                </div>
                <div style={{ fontSize: 11.5, opacity: 0.75, marginTop: 3 }}>
                  Launching rows <b>{skipN + 1}</b>–<b>{skipN + effLoaded}</b>. Page through a big file: 0 / 150, then 150 / 150, then 300 / 150… (leave launch blank for all remaining).
                </div>
              </div>
            )}
            {prep.categoryCounts && (
              <div style={{ marginTop: 8 }}>
                <div style={{ fontSize: 11.5, color: 'var(--text-muted)', marginBottom: 4 }}>
                  Special ad category (same classifier the preview uses):
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                  {['housing', 'credit', 'employment', 'none'].filter((c) => prep.categoryCounts[c]).map((c) => (
                    <span key={c} style={{ fontSize: 11.5, padding: '2px 9px', borderRadius: 999, background: 'var(--surface-2)', border: '1px solid var(--border)' }}>
                      {CAT_LABEL[c]} <b>{prep.categoryCounts[c]}</b>
                    </span>
                  ))}
                </div>
              </div>
            )}
            {gaps.length > 0 && (
              <div style={{ marginTop: 10, padding: '9px 11px', borderRadius: 8, border: '1px solid var(--danger)', background: 'var(--danger-soft, transparent)' }}>
                <div style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--danger)', marginBottom: 4 }}>
                  ⚠ {skippedRows} row{skippedRows === 1 ? '' : 's'} will be skipped — missing Auto preset
                </div>
                <div style={{ fontSize: 11.5, color: 'var(--text-muted)', lineHeight: 1.55 }}>
                  {gaps.map((g, i) => (
                    <div key={i}>
                      {FEEDS.find((f) => f.id === g.feed)?.label || g.feed} has no <b>{CAT_LABEL[g.cat]}</b> preset
                      for {g.strat === 'lc' ? 'Lowest Cost' : 'Target ROAS'} — its {g.rows} row{g.rows === 1 ? '' : 's'} won't launch.
                    </div>
                  ))}
                  <div style={{ marginTop: 4 }}>Add the missing preset in Skalio, or switch that feed's Bid Strategy, then press Preview to refresh preset coverage.</div>
                </div>
              </div>
            )}
            <div style={{ marginTop: 6, fontWeight: 600 }}>{campaigns} campaign{campaigns === 1 ? '' : 's'} will launch{feedsCount > 1 || langMult > 1 ? ` (${effLoaded} × ${feedsCount} feed${feedsCount === 1 ? '' : 's'}${langMult > 1 ? ` × ${langMult} lang` : ''})` : ''}.</div>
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
          <button className="btn primary" disabled={!canLaunch} onClick={() => onLaunch(launchItems, { mode, feed })}>
            {busy === 'launch' ? 'Starting…' : `Launch ${campaigns || ''}`.trim()}
          </button>
        </div>
      </div>
    </div>
  );
}
