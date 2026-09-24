import React, { useEffect, useState, useMemo, useRef } from 'react';
import { getLaunchOptions, getLaunchPresets, getLaunchCreativePresets, launchPreview, getPreviewStatus, launchRun, getLaunchLog, getActiveJob, clearDedupe, skipKeyword, geoAi, searchArticles, getAiInstructions, saveAiInstructions, getApiStatus } from '../api.js';
import { countryName, GEO_TEMPLATE_LABELS } from '../countries.js';
import PromptPicker from './PromptPicker.jsx';
import CsvLaunchModal from './CsvLaunchModal.jsx';

const FEED_LABEL = { predicto: 'Predicto', mine: 'Mine', tarzo: 'Tarzo', visymo: 'Visymo', frontstory: 'FrontStory', mobitech: 'Mobitech', singular: 'Singular', tonic: 'Tonic' };

// Landing domains per feed (auto = rotate). Mirror server/launchConfig.js.
const PREDICTO_DOMAINS = ['therocketsscience.com', 'query-pilot.com', 'familylifespace.com', 'analogaudiohub.com', 'wealthyandstylish.com', 'traveler-door.com', 'butterflyarchive.com', 'normapproves.com', 'quizquests.com', 'instructseek.com', 'theinkforager.com', 'storyimagur.com', 'sportfoy.com', 'searchpredictor.com'];
const MINE_DOMAINS = ['www.owlsintel.com', 'sharpminute.com', 'www.insights-daily.com', 'www.wiserlens.com', 'www.trendspeaks.com', 'www.getdailyinsights.com', 'articlespeaks.com', 'www.trendy-topics.com', 'www.earlybullets.com', 'www.sharksmind.com', 'www.digestinsights.com', 'www.yourinsightvault.com', 'www.topinsightstoday.com', 'www.whatpeoplesee.com', 'www.morningpools.com', 'www.all-you-search.com'];
const MINE_STYLES = [['bluen', 'Blue (Image)'], ['blackn', 'Black (Image)'], ['ngreen', 'Green (Image)'], ['nred', 'Red (Image)'], ['nyellow', 'Yellow (Image)'], ['nbrown', 'Brown (Image)'], ['ngrey', 'Grey (Image)'], ['norange', 'Orange (Image)'], ['nwhite', 'White Blue (Image)'], ['nwhitey', 'White Yellow (Image)']];
// Geo options — the SAME list drives the launch-wide "Geo targeting" select and each preview card's own.
const GEO_OPTIONS = [
  ['competitor', "Competitor's countries"], ['ai', 'AI target (from keyword)'],
  ['t1en', 'Tier 1 English (US/AU/CA/GB)'], ['t1', 'Tier 1 (17 countries)'], ['t1t2eu', 'Tier 1 + Tier 2 + Europe'],
  ['t2', 'Tier 2'], ['europe', 'Europe'], ['t1fr', 'Tier 1 (French)'], ['t1de', 'Tier 1 (German)'],
  ['t1nl', 'Tier 1 (Dutch)'], ['latam', 'LATAM'], ['worldwide', 'Worldwide'], ['worldwideEs', 'Worldwide (Spanish)'],
  ['custom', 'Custom…'],
];
const MINE_ADS_CATEGORIES = [['l', 'Low (Default)'], ['m', 'Medium'], ['h', 'High']];
// Mirrors VISYMO_DOMAINS in server/launchConfig.js — fill both when Visymo domains are known.
const VISYMO_DOMAINS = ['www.questivefinds.com'];
// Per-feed default Bid Strategy. Visymo presets are LC-only ("VSM -5$ - LC - …"), so defaulting it to
// Target Roas would match no preset and hard-skip every Visymo campaign.
const DEFAULT_BID_STRATEGY = { visymo: 'lc' };
const bidStratFor = (f, map = {}) => (map[f] || DEFAULT_BID_STRATEGY[f] || 'troas');
const INTRO_OPTIONS = ['Read More On', 'Guide To', 'Explore Information', 'Learn About', 'Find More About'];

// Target languages for "Also launch in" (labeled "Name - code" form Skalio accepts).
const LAUNCH_LANGUAGES = ['English - en', 'Spanish - es', 'French - fr', 'German - de', 'Italian - it', 'Portuguese - pt', 'Dutch - nl', 'Japanese - ja', 'Korean - ko', 'Swedish - sv', 'Arabic - ar', 'Turkish - tr', 'Russian - ru', 'Hindi - hi', 'Norwegian - no', 'Danish - da', 'Finnish - fi', 'Hebrew - he', 'Greek - el', 'Romanian - ro', 'Polish - pl', 'Hungarian - hu', 'Bulgarian - bg', 'Czech - cs'];
const LANG_LONG = { EN: 'English', ES: 'Spanish', DE: 'German', FR: 'French', IT: 'Italian', PT: 'Portuguese' };

// Per-feed manual-article field: shows the matched article and a debounced search
// box with a roomy dropdown to pick a different one. value = {articleId, articleName}|null.
function ArticleField({ feed, value, language, onPick }) {
  const [q, setQ] = useState('');
  const [results, setResults] = useState(null);   // null = idle
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [coords, setCoords] = useState(null);
  const inputRef = useRef(null);
  const dropRef = useRef(null);

  // Position the dropdown with position:fixed anchored to the input, so it escapes the
  // card's clipping/overflow and never depends on card spacing.
  const place = () => {
    const el = inputRef.current; if (!el) return;
    const r = el.getBoundingClientRect();
    const width = Math.max(r.width, 420);
    let left = r.left;
    if (left + width > window.innerWidth - 10) left = Math.max(10, window.innerWidth - 10 - width);
    setCoords({ top: Math.round(r.bottom + 5), left: Math.round(left), width: Math.round(width) });
  };

  useEffect(() => {
    if (!q.trim()) { setResults(null); return; }
    const id = setTimeout(async () => {
      setBusy(true);
      try { const r = await searchArticles({ feed, search: q, language }); setResults(r.articles || []); setOpen(true); place(); }
      catch { setResults([]); }
      finally { setBusy(false); }
    }, 500);   // fire when done typing, not on a button
    return () => clearTimeout(id);
  }, [q, feed, language]);

  // keep the dropdown aligned while open (scroll / resize) and close on outside click
  useEffect(() => {
    if (!open) return;
    place();
    const reposition = () => place();
    const outside = (e) => { if (!inputRef.current?.contains(e.target) && !dropRef.current?.contains(e.target)) setOpen(false); };
    window.addEventListener('scroll', reposition, true);
    window.addEventListener('resize', reposition);
    document.addEventListener('mousedown', outside);
    return () => {
      window.removeEventListener('scroll', reposition, true);
      window.removeEventListener('resize', reposition);
      document.removeEventListener('mousedown', outside);
    };
  }, [open]);

  return (
    <div style={{ marginTop: 8 }}>
      <label style={{ fontSize: 11, color: 'var(--text-muted)', display: 'block', marginBottom: 3 }}>{FEED_LABEL[feed] || feed} Article</label>
      <div style={{ fontSize: 12, marginBottom: 4, color: value?.articleName ? 'var(--text)' : 'var(--danger)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }} title={value?.articleName || ''}>
        {value?.articleName ? `✓ ${value.articleName}` : 'No match — search below'}
      </div>
      <input ref={inputRef} value={q} placeholder={busy ? 'Searching…' : 'Search article…'} onChange={(e) => setQ(e.target.value)} onFocus={() => { if (results) { setOpen(true); place(); } }}
        style={{ width: '100%', fontSize: 12.5, padding: '6px 8px', border: '1px solid var(--border)', borderRadius: 6, background: 'var(--surface-2)', color: 'inherit', boxSizing: 'border-box' }} />
      {open && results && coords && (
        <div ref={dropRef} style={{ position: 'fixed', top: coords.top, left: coords.left, width: coords.width, zIndex: 4000, background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 10, maxHeight: 460, overflow: 'auto', boxShadow: '0 12px 36px rgba(0,0,0,0.35)' }}>
          {!results.length && <div style={{ padding: '12px 14px', fontSize: 13, color: 'var(--text-muted)' }}>No articles found.</div>}
          {results.map((a) => (
            <div key={a.articleId} onClick={() => { onPick({ articleId: a.articleId, articleName: a.headline, articleUrl: a.articleUrl || '' }); setOpen(false); setQ(''); }}
              style={{ padding: '11px 14px', cursor: 'pointer', borderBottom: '1px solid var(--border)' }}
              onMouseEnter={(e) => (e.currentTarget.style.background = 'var(--surface-2)')}
              onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}>
              <div style={{ fontSize: 13.5, lineHeight: 1.35 }}>{a.headline}</div>
              <div style={{ fontSize: 11.5, color: 'var(--text-muted)', marginTop: 2 }}>{a.mainKeyword}</div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// Ad-spy VIDEO ads return a bare .mp4 in media_url (and carry no media_url_gcs image copy), so the
// scraped "image" can actually be a video. Rendering it in an <img> is what produced blank cards.
export const isVideoUrl = (u) => /\.(mp4|mov|webm|m4v)(\?|#|$)/i.test(String(u || ''));
function Media({ url, style, onClick, title, controls = false }) {
  if (!url) return null;
  return isVideoUrl(url)
    ? <video src={url} style={style} onClick={onClick} title={title} controls={controls} muted playsInline preload="metadata" />
    : <img src={url} alt="" style={style} onClick={onClick} title={title} />;
}

const inp = { padding: '8px 10px', border: '1px solid var(--border)', borderRadius: 8, background: 'var(--bg)', color: 'var(--text)', fontSize: 14 };
const sel = { ...inp, background: 'var(--surface)' };
const lbl = { fontSize: 12, color: 'var(--text-muted)', marginBottom: 5, display: 'block' };
const field = { display: 'flex', flexDirection: 'column' };
// Grouped-form styling: each launch-form section is a labeled card; fields inside flow in a responsive grid.
const GROUP_HEAD = { fontSize: 12.5, fontWeight: 700, textTransform: 'uppercase', letterSpacing: 0.5, color: 'var(--text-muted)', marginBottom: 12 };
const GROUP_GRID = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 12 };
// All groups sit in ONE full-width row, each box flexing to fit (wraps on narrow screens).
const GROUP_ROW = { display: 'flex', gap: 14, alignItems: 'stretch', flexWrap: 'wrap', marginBottom: 14 };
const GROUP_BOX = { flex: '1 1 300px', minWidth: 0 };
const CAT = { none: ['No special', 'var(--surface-2)', 'var(--text-muted)'], credit: ['Credit', 'var(--accent-soft)', 'var(--accent)'], employment: ['Employment', 'var(--warning-soft)', 'var(--warning)'], housing: ['Housing', 'var(--success-soft)', 'var(--success)'] };

export default function AILaunchView({ user } = {}) {
  // CSV extended formats (lang/geo and pills/lang/geo per row) + the skip/launch range controls.
  const canCsvFormat = true;
  const [opts, setOpts] = useState({ feedProviders: [], languages: [], feeds: [] });
  const [presets, setPresets] = useState([]);
  const [creativePresets, setCreativePresets] = useState([]);
  const [chosenPrompts, setChosenPrompts] = useState([]);   // prompts-mode: selected Prompt-Library prompts
  const [promptPickerOpen, setPromptPickerOpen] = useState(false);
  const [csvOpen, setCsvOpen] = useState(false);   // Launch-from-CSV modal
  // Custom Preset: per-feed bid strategy + budget + target ROAS (%). targetRoas is sent as a percent
  // and converted to a decimal server-side.
  const [customByFeed, setCustomByFeed] = useState({
    mine: { bidStrategy: 'lowest_cost', dailyBudget: 1, targetRoas: 100 },
    predicto: { bidStrategy: 'lowest_cost', dailyBudget: 1, targetRoas: 100 },
    tarzo: { bidStrategy: 'lowest_cost', dailyBudget: 1, targetRoas: 100 },
  });
  const [notesByFeed, setNotesByFeed] = useState({});   // per-feed campaign notes (tracking tags)
  const [launchNote, setLaunchNote] = useState('');     // free-text launch note — shown in Launch History
  const [launchCountByFeed, setLaunchCountByFeed] = useState({});   // per-feed launch cap (top-N of previewed keywords; blank = all)
  const [log, setLog] = useState([]);
  const [p, setP] = useState({ feedProvider: '', feeds: ['tarzo', 'mine'], keyword: '', notes: '', introText: 'Guide To', language: 'EN', mediaType: 'image', lastDays: 7, daysActiveMin: '', daysActiveMax: '', quantity: 5, geoMode: 'competitor', presetSel: 'auto', bidStrategyByFeed: {}, creativeMode: 'ai', creativePresetId: 'general', keywordProvider: 'gemini', textTemplate: 'RSOC Template 5', scanImages: false, complianceFilter: false, concurrency: 4, articleModeByFeed: {}, aspectRatio: '1:1', tarzoDomain: 'auto', mineDomain: 'auto', predictoDomain: 'auto', visymoDomain: 'auto', mineStyle: 'bluen', mineAdsCategory: 'l', textSource: 'keyword', apiVersion: 'v1', extraLanguages: [] });
  const [items, setItems] = useState(null);
  const [meta, setMeta] = useState(null);
  const [previewProg, setPreviewProg] = useState(null);   // { status, found, scanned, total } while a preview job runs
  const [busy, setBusy] = useState('');
  const [result, setResult] = useState(null);
  const [err, setErr] = useState('');
  const [showBlocked, setShowBlocked] = useState(false);
  const [modalIndex, setModalIndex] = useState(null);
  const [job, setJob] = useState(null);
  const [apiStatus, setApiStatus] = useState(null);   // { skalioOld, skalioNew, facebook }
  const modalItem = (modalIndex != null && items) ? items[modalIndex] : null;
  // Custom geo builder
  const [customGeo, setCustomGeo] = useState([]);      // array of country codes
  const [introOther, setIntroOther] = useState(false); // intro-text dropdown is on "Other" (free text)
  const [geoOpen, setGeoOpen] = useState(false);       // popup visible
  const [geoTarget, setGeoTarget] = useState(null);     // null = launch-wide Custom geo; number = that preview card
  const [cardGeoDraft, setCardGeoDraft] = useState([]); // the card's country list while its modal is open
  const [geoSearch, setGeoSearch] = useState('');
  // General AI-creative instructions (server-side per buyer)
  const [aiInstr, setAiInstr] = useState('');
  const [aiInstrOpen, setAiInstrOpen] = useState(false);
  const [aiInstrSaving, setAiInstrSaving] = useState(false);

  // Poll the active background launch job every 5s — resumes automatically on refresh.
  useEffect(() => {
    let alive = true;
    const tick = async () => { try { const r = await getActiveJob(); if (alive) setJob(r.job); } catch { /* */ } };
    tick();
    const id = setInterval(tick, 5000);
    return () => { alive = false; clearInterval(id); };
  }, []);

  // On mount, re-attach to a preview job already running/finished on the server (survives refresh).
  useEffect(() => {
    (async () => {
      try {
        const { job } = await getPreviewStatus();
        if (!job) return;
        if (Array.isArray(job.items) && job.items.length) setItems(job.items);
        if (job.status === 'running') { setBusy('preview'); setPreviewProg({ status: 'running', phase: job.phase, found: job.found || 0, scanned: job.scanned || 0, total: job.total || 0, articlesDone: job.articlesDone || 0, articlesTotal: job.articlesTotal || 0 }); pollPreview(); }
        else if (job.status === 'done') setMeta(job);
      } catch { /* */ }
    })();
  }, []);

  // Poll live API status (Old + New Skalio + Facebook) every 30s.
  useEffect(() => {
    let alive = true;
    const tick = async () => { try { const s = await getApiStatus(); if (alive) setApiStatus(s); } catch { if (alive) setApiStatus({ error: true }); } };
    tick();
    const id = setInterval(tick, 30000);
    return () => { alive = false; clearInterval(id); };
  }, []);

  const set = (k, v) => setP((x) => ({ ...x, [k]: v }));
  async function loadLog() { try { setLog((await getLaunchLog()).log || []); } catch { /* */ } }
  // Re-pull options (preset coverage) + the preset dropdown — used after Preview, which force-refreshes
  // the server's preset cache, so newly created MM/TZ/PRD presets show up without waiting out the TTL.
  async function reloadPresets() {
    try { setOpts(await getLaunchOptions()); } catch { /* */ }
    try { setPresets((await getLaunchPresets()).presets || []); } catch { /* */ }
  }
  useEffect(() => {
    (async () => {
      try { const o = await getLaunchOptions(); setOpts(o); } catch (e) { setErr(e.message); }  // default feedProvider '' = All
      try { setPresets((await getLaunchPresets()).presets || []); } catch { /* */ }
      try { setCreativePresets((await getLaunchCreativePresets()).presets || []); } catch { /* */ }
      try { setAiInstr((await getAiInstructions()).instructions || ''); } catch { /* */ }
      loadLog();
    })();
  }, []);

  const baseParams = () => ({
    language: p.language, feedProvider: p.feedProvider || undefined, mediaType: p.mediaType === 'both' ? undefined : p.mediaType,
    mainKeywordContains: p.keyword.trim() || undefined, notes: p.notes.trim(),
    introText: p.introText.trim() || undefined,
    lastDays: Number(p.lastDays) || 7, daysActiveMin: p.daysActiveMin || undefined, daysActiveMax: p.daysActiveMax || undefined,
    quantity: Number(p.quantity) || 1, geoMode: p.geoMode, feeds: p.feeds,
    // Per-feed bid strategy: each selected feed is 'troas' (Troas100 presets) or 'lc' (LC presets);
    // drives Auto preset selection per feed. Unset feed = 'troas'.
    bidStrategyByFeed: p.feeds.reduce((acc, f) => { acc[f] = bidStratFor(f, p.bidStrategyByFeed) === 'lc' ? 'lc' : 'troas'; return acc; }, {}),
    customGeo: p.geoMode === 'custom' ? customGeo : undefined,
    complianceFilter: !!p.complianceFilter,   // OFF by default: prohibited keywords are flagged, not removed
    keywordProvider: p.keywordProvider, textTemplate: p.textTemplate, scanImages: p.scanImages,
    articleModeByFeed: p.articleModeByFeed,
    creativeMode: p.creativeMode,
    creativePreset: p.creativeMode === 'ai' ? p.creativePresetId : undefined,
    creativeInstructions: (p.creativeMode === 'ai' && p.creativePresetId === 'general') ? aiInstr : undefined,
    // Prompts mode: send the chosen prompts' instructions — one creative per prompt.
    creativePrompts: (p.creativeMode === 'ai' && p.creativePresetId === 'prompts') ? chosenPrompts.map((x) => x.text) : undefined,
    aspectRatio: p.aspectRatio,
    tarzoDomain: p.feeds.includes('tarzo') ? p.tarzoDomain : undefined,
    mineDomain: p.feeds.includes('mine') ? p.mineDomain : undefined,
    visymoDomain: p.feeds.includes('visymo') ? p.visymoDomain : undefined,
    predictoDomain: p.feeds.includes('predicto') ? p.predictoDomain : undefined,
    mineStyle: p.feeds.includes('mine') ? p.mineStyle : undefined,
    mineAdsCategory: p.feeds.includes('mine') ? p.mineAdsCategory : undefined,
    textSource: p.creativeMode === 'ai' ? p.textSource : undefined,
    apiVersion: p.apiVersion,
    extraLanguages: p.extraLanguages,   // "Launch in" — extra target languages (empty = scrape lang only)
    notesByFeed,                        // per-feed campaign notes (each feed's launch uses its own note)
    launchNote: launchNote.trim() || undefined,   // free-text launch note for History
    // Per-feed launch caps: only send explicitly-set numeric values; an unset/blank feed = launch all.
    launchCountByFeed: p.feeds.reduce((acc, f) => { const v = launchCountByFeed[f]; if (v !== undefined && v !== '' && Number.isFinite(Number(v))) acc[f] = Number(v); return acc; }, {}),
  });

  // ---- Custom geo builder helpers ----
  const geoTemplates = opts.geoTemplates || {};
  // every country that appears across the fixed templates (the selectable universe)
  const geoUniverse = useMemo(() => {
    const set = new Set();
    for (const codes of Object.values(geoTemplates)) for (const c of codes) set.add(c);
    return [...set].map((code) => ({ code, name: countryName(code) })).sort((a, b) => a.name.localeCompare(b.name));
  }, [geoTemplates]);
  const editGeo = geoTarget == null ? customGeo : cardGeoDraft;
  const setEditGeo = geoTarget == null ? setCustomGeo : setCardGeoDraft;
  const addCountry = (code) => setEditGeo((xs) => (xs.includes(code) ? xs : [...xs, code]));
  const removeCountry = (code) => setEditGeo((xs) => xs.filter((c) => c !== code));
  const addTemplate = (key) => setEditGeo((xs) => [...new Set([...xs, ...(geoTemplates[key] || [])])]); // dedupe
  // Closing the modal for a CARD commits that card's list as its own Custom geo.
  function closeGeo() {
    if (geoTarget != null) updateItem(geoTarget, { geoMode: 'custom', geo: [...new Set(cardGeoDraft)] });
    setGeoTarget(null); setGeoOpen(false);
  }
  const geoMatches = geoSearch.trim()
    ? geoUniverse.filter((c) => !editGeo.includes(c.code)
        && (c.name.toLowerCase().includes(geoSearch.trim().toLowerCase()) || c.code.toLowerCase() === geoSearch.trim().toLowerCase()))
    : [];
  function onGeoModeChange(v) { set('geoMode', v); if (v === 'custom') { setGeoTarget(null); setGeoOpen(true); } }

  // ---- Per-card geo ----
  // A card starts on the launch-wide Geo setting (geoMode null). Picking something on the card pins it to
  // that card only, and the launch uses it instead of the launch-wide setting.
  const cardGeoFor = (mode, it) => {
    const base = it.competitorGeo && it.competitorGeo.length ? it.competitorGeo : (it.geo || []);
    if (mode === 'competitor') return [...new Set(base)];
    const t = (opts.geoTemplates || {})[mode];
    return Array.isArray(t) ? [...new Set(t)] : [...new Set(base)];
  };
  async function setCardGeo(i, mode) {
    const it = items && items[i]; if (!it) return;
    if (mode === 'custom') { setCardGeoDraft([...(it.geo || [])]); setGeoSearch(''); setGeoTarget(i); setGeoOpen(true); return; }
    if (mode === 'ai') {
      updateItem(i, { geoMode: 'ai', geoLoading: true });
      try {
        const r = await geoAi({ keyword: it.keyword, language: p.language, category: it.category });
        updateItem(i, { geo: (r.countries && r.countries.length) ? r.countries : cardGeoFor('competitor', it), geoLoading: false });
      } catch { updateItem(i, { geo: cardGeoFor('competitor', it), geoLoading: false }); }
      return;
    }
    updateItem(i, { geoMode: mode, geo: cardGeoFor(mode, it) });
  }
  // Changing the LAUNCH-WIDE geo after Preview re-resolves every card that hasn't been set individually, so
  // each card always shows the countries it will actually launch with. (AI needs the model; left as-is.)
  useEffect(() => {
    setItems((xs) => (xs ? xs.map((it) => {
      if (it.geoMode) return it;
      if (p.geoMode === 'ai') return it;
      if (p.geoMode === 'custom') return customGeo.length ? { ...it, geo: [...new Set(customGeo)] } : it;
      return { ...it, geo: cardGeoFor(p.geoMode, it) };
    }) : xs));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.geoMode, customGeo, opts.geoTemplates]);

  // Poll the background preview job. Recursive via setTimeout so it RESUMES after a page refresh
  // (the job lives on the server) and streams partial items as they're found.
  async function pollPreview() {
    let job;
    try { job = (await getPreviewStatus()).job; } catch { setTimeout(pollPreview, 4000); return; }
    if (!job) { setBusy((b) => (b === 'preview' ? '' : b)); setPreviewProg(null); return; }
    setPreviewProg({ status: job.status, phase: job.phase, found: job.found || 0, scanned: job.scanned || 0, total: job.total || 0, articlesDone: job.articlesDone || 0, articlesTotal: job.articlesTotal || 0 });
    if (Array.isArray(job.items) && job.items.length) setItems(job.items);   // stream partial results
    if (job.status === 'running') { setBusy('preview'); setTimeout(pollPreview, 1500); }
    else if (job.status === 'error') { setBusy(''); setErr(job.error || 'Preview failed'); setPreviewProg(null); }
    else { setBusy(''); setItems(job.items || []); setMeta(job); setPreviewProg(null); }   // done
  }
  async function doPreview() {
    if (!p.feeds.length) { setErr('Select at least one feed to publish.'); return; }
    setBusy('preview'); setErr(''); setResult(null); setItems(null); setMeta(null);
    setPreviewProg({ status: 'running', found: 0, scanned: 0, total: Number(p.quantity) || 1 });
    try { await launchPreview(baseParams()); reloadPresets(); setTimeout(pollPreview, 800); }   // Preview refreshes presets (server busts the cache) so new MM/TZ/PRD presets are picked up
    catch (e) { setErr(e.message); setBusy(''); setPreviewProg(null); }
  }
  function removeItem(i) { setItems((xs) => xs.filter((_, j) => j !== i)); setModalIndex(null); }
  // Skip: record the keyword as a duplicate (so a refresh won't surface it again) and drop the card.
  function skipItem(i) {
    setItems((xs) => {
      const kw = xs[i]?.sourceKey || xs[i]?.keyword;   // dedupe by the stable source key
      if (kw) skipKeyword(kw).catch(() => {});
      return xs.filter((_, j) => j !== i);
    });
    setModalIndex(null);
  }
  function updateItem(i, patch) { setItems((xs) => xs.map((it, j) => (j === i ? { ...it, ...patch } : it))); }
  function updateItemArticle(i, feed, article) {
    setItems((xs) => xs.map((it, j) => (j === i ? { ...it, articleByFeed: { ...(it.articleByFeed || {}), [feed]: article } } : it)));
  }
  // Per-card article-mode override: flip ONE campaign's feed to AI article (when no manual
  // article exists) without skipping the whole card. Pass mode 'ai' to flip, 'manual' to undo.
  function setItemFeedMode(i, feed, mode) {
    setItems((xs) => xs.map((it, j) => (j === i ? { ...it, articleModeByFeed: { ...(it.articleModeByFeed || {}), [feed]: mode } } : it)));
  }
  // Remove a single creative from a campaign (so it can launch with just 1 image).
  function removeCreative(i, kind, idx) {
    setItems((xs) => xs.map((it, j) => {
      if (j !== i) return it;
      const images = it.images || [];
      const fixCreatives = it.fixCreatives || [];
      const removedUrl = kind === 'image' ? images[idx]?.URL : fixCreatives[idx]?.referenceFile?.url;
      const nextImages = kind === 'image' ? images.filter((_, k) => k !== idx) : images;
      const nextFix = kind === 'fix' ? fixCreatives.filter((_, k) => k !== idx) : fixCreatives;
      const imageReview = (it.imageReview || []).filter((r) => r.url !== removedUrl);
      return { ...it, images: nextImages, fixCreatives: nextFix, imageReview,
        imageCount: nextImages.length + nextFix.length, fixedCount: nextFix.length };
    }));
  }

  async function doLaunch() {
    if (!items?.length) return;
    if (!p.feeds.length) { setErr('Select at least one feed.'); return; }
    if (p.creativeMode === 'ai' && p.creativePresetId === 'prompts') {
      if (!chosenPrompts.length) { setErr('Choose at least one prompt for the creative (or switch the creative preset).'); return; }
      if (p.apiVersion !== 'v1') { setErr('Prompts-mode creatives run on the New Api only — set API version to New Api.'); return; }
    }
    if (p.presetSel === 'custom' && p.apiVersion !== 'v1') { setErr('Custom Preset runs on the New Api only — set API version to New Api.'); return; }
    if (p.creativeMode === 'video') {
      if (p.apiVersion !== 'v1') { setErr('Competitor video runs on the New Api only — set API version to New Api.'); return; }
      const withVideo = items.filter((it) => (it.images || []).some((im) => isVideoUrl(im.URL))).length;
      if (!withVideo) { setErr('No competitor videos in this preview — set Media type to Video and press Preview again.'); return; }
      if (withVideo < items.length && !window.confirm(`${items.length - withVideo} of ${items.length} keyword(s) have no competitor video and will be skipped. Continue?`)) return;
    }
    const cc = items.reduce((a, it) => { a[it.category] = (a[it.category] || 0) + 1; return a; }, {});
    const langCount = 1 + (p.extraLanguages?.length || 0);   // scrape language + extras
    const breakdown = Object.entries(cc).map(([k, v]) => `${CAT[k][0]}: ${v}`).join(', ');
    const running = job?.status === 'running';
    const langNote = langCount > 1 ? ` in ${langCount} languages (${items.length} kw × ${langCount})` : '';
    const verb = running ? `Add ${items.length} keyword(s) to the running batch` : `Launch ${items.length} keyword(s)${langNote}`;
    if (!window.confirm(`${verb}?\n${breakdown}\nContinue?`)) return;
    setBusy('launch'); setErr('');
    const presetMode = p.presetSel === 'auto' ? 'auto' : (p.presetSel === 'custom' ? 'custom' : 'static');
    const presetId = (p.presetSel === 'auto' || p.presetSel === 'custom') ? undefined : p.presetSel;
    try {
      const r = await launchRun({ ...baseParams(), items, presetMode, presetId, creativeMode: p.creativeMode, creativePresetId: p.creativePresetId || undefined, concurrency: Number(p.concurrency) || undefined, customByFeed: p.presetSel === 'custom' ? customByFeed : undefined });
      setJob(r.job || { status: 'running', total: r.total, launched: 0, failed: 0, skipped: 0, processed: 0, remaining: r.total });
      setItems(null); setMeta(null); setResult(null); await loadLog();
    } catch (e) { setErr(e.message); } finally { setBusy(''); }
  }
  // Launch the items prepared from a CSV — reuses the exact same run path + current launch settings
  // (geo/language/preset/creative). Overrides feeds/articleMode per mode; dedupe off.
  async function doCsvLaunch(csvItems, { mode, feed }) {
    if (!csvItems?.length) return;
    if (p.apiVersion !== 'v1') { setErr('CSV launch runs on the New Api — set API version to New Api.'); return; }
    if (!(p.creativeMode === 'ai' && p.creativePresetId === 'prompts' && chosenPrompts.length)) {
      setErr('CSV launch needs Creative = AI-generated + Choose prompts (pick at least one prompt).'); return;
    }
    const feeds = mode === 'existing' ? [feed] : p.feeds;
    if (!feeds.length) { setErr('Select at least one feed.'); return; }
    if (p.presetSel === 'custom' && p.apiVersion !== 'v1') { setErr('Custom Preset runs on the New Api.'); return; }
    const articleModeByFeed = mode === 'existing' ? { [feed]: 'manual' } : {};
    const presetMode = p.presetSel === 'auto' ? 'auto' : (p.presetSel === 'custom' ? 'custom' : 'static');
    const presetId = (p.presetSel === 'auto' || p.presetSel === 'custom') ? undefined : p.presetSel;
    setBusy('launch'); setErr('');
    try {
      const r = await launchRun({ ...baseParams(), items: csvItems, feeds, articleModeByFeed, presetMode, presetId,
        creativeMode: p.creativeMode, creativePresetId: p.creativePresetId || undefined,
        concurrency: Number(p.concurrency) || undefined, customByFeed: p.presetSel === 'custom' ? customByFeed : undefined,
        skipDedupe: true });
      setJob(r.job || { status: 'running', total: r.total, launched: 0, failed: 0, skipped: 0, processed: 0, remaining: r.total });
      setCsvOpen(false); await loadLog();
    } catch (e) { setErr(e.message); } finally { setBusy(''); }
  }
  async function doClearDedupe() {
    if (!window.confirm('Clear the launched-keyword history? Campaigns you already launched will be able to launch again (possible duplicates).')) return;
    try { const r = await clearDedupe(); setErr(''); window.alert(`Cleared ${r.cleared || 0} launched keyword(s).`); } catch (e) { setErr(e.message); }
  }

  const statusPill = (label, s) => {
    const ok = s && s.ok;
    const color = !s ? 'var(--text-muted)' : ok ? '#16a34a' : '#dc2626';
    const txt = !s ? '…' : ok ? `OK${s.ms != null ? ` · ${s.ms}ms` : ''}` : (s.reason === 'no_token' ? 'no token' : 'down');
    return (
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, padding: '4px 10px', borderRadius: 999, border: '1px solid var(--border)' }}
        title={s ? JSON.stringify(s) : 'checking…'}>
        <span style={{ width: 8, height: 8, borderRadius: 999, background: color, display: 'inline-block' }} />
        <b style={{ fontWeight: 600 }}>{label}</b>
        <span style={{ color: 'var(--text-muted)' }}>{txt}</span>
      </span>
    );
  };

  return (
    <div className="main">
      <div className="page-head">
        <div><h1>AI launch</h1><p>Bulk-launch 1:1 from a competitor feed. Auto-tROAS picks the right special-category preset per keyword.</p></div>
      </div>

      <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 12, flexWrap: 'wrap' }}>
        <span style={{ fontSize: 11.5, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: 0.4 }}>Live status</span>
        {statusPill('Old Api', apiStatus?.skalioOld)}
        {statusPill('New Api', apiStatus?.skalioNew)}
        {statusPill('Facebook', apiStatus?.facebook)}
      </div>

      <div style={GROUP_ROW}>
      {/* ===== GROUP 1 — AdSpy ===== */}
      <div className="stat" style={GROUP_BOX}>
        <div style={GROUP_HEAD}>AdSpy</div>
        <div style={GROUP_GRID}>
          <div style={field}><label style={lbl}>Competitor</label>
            <select style={sel} value={p.feedProvider} onChange={(e) => set('feedProvider', e.target.value)}>
              <option value="">All competitors</option>
              {opts.feedProviders.map((f) => <option key={f.name} value={f.name}>{f.name} ({f.count})</option>)}
            </select></div>
          <div style={field}><label style={lbl}>Search keyword (contains)</label>
            <input style={inp} type="text" placeholder="e.g. grants" value={p.keyword} onChange={(e) => set('keyword', e.target.value)} /></div>
          <div style={field}><label style={lbl}>Language</label>
            <select style={sel} value={p.language} onChange={(e) => set('language', e.target.value)}>
              {(opts.languages.length ? opts.languages : [{ name: 'EN' }]).map((l) => <option key={l.name} value={l.name}>{l.name}{l.count ? ` (${l.count})` : ''}</option>)}
            </select></div>
          <div style={field}><label style={lbl}>Media type</label>
            <select style={sel} value={p.mediaType} onChange={(e) => set('mediaType', e.target.value)}><option value="image">Image</option><option value="video">Video</option><option value="both">Both</option></select></div>
          <div style={field}><label style={lbl}>Last X days</label><input style={inp} type="number" min="1" value={p.lastDays} onChange={(e) => set('lastDays', e.target.value)} /></div>
          <div style={field}><label style={lbl}>Days active (min–max)</label>
            <div style={{ display: 'flex', gap: 6 }}>
              <input style={{ ...inp, width: '50%' }} type="number" min="1" placeholder="min" value={p.daysActiveMin} onChange={(e) => set('daysActiveMin', e.target.value)} />
              <input style={{ ...inp, width: '50%' }} type="number" min="1" placeholder="max" value={p.daysActiveMax} onChange={(e) => set('daysActiveMax', e.target.value)} />
            </div></div>
          <div style={field}><label style={lbl}>Preview campaigns</label><input style={inp} type="number" min="1" max="200" value={p.quantity} onChange={(e) => set('quantity', e.target.value)} title="How many keywords to scan/preview." /></div>
          <div style={field}><label style={lbl}>Keyword compliance filter</label>
            <label title="On: keywords containing a prohibited term are removed from the preview. Off: they are kept and marked ⚠ on the card."
              style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 13, minHeight: 38, cursor: 'pointer' }}>
              <input type="checkbox" checked={!!p.complianceFilter} onChange={(e) => set('complianceFilter', e.target.checked)} />
              {p.complianceFilter ? 'Block prohibited keywords' : 'Off — flag only'}
            </label></div>
        </div>
        {p.feeds.length > 0 && (
          <div style={{ marginTop: 12 }}>
            <label style={lbl}>Launch count per feed (how many of the previewed keywords go to each feed — top-ranked first)</label>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))', gap: 10 }}>
              {p.feeds.map((f) => {
                const max = items?.length || Number(p.quantity) || 200;
                const val = launchCountByFeed[f] ?? max;
                return (
                  <div key={f} style={field}>
                    <label style={{ ...lbl, marginBottom: 3 }}>{FEED_LABEL[f] || f}</label>
                    <input style={inp} type="number" min="0" max={max} value={val}
                      onChange={(e) => setLaunchCountByFeed((x) => ({ ...x, [f]: e.target.value === '' ? '' : Math.max(0, Math.min(max, Number(e.target.value) || 0)) }))} />
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {/* ===== GROUP 2 — Feed settings ===== */}
      <div className="stat" style={GROUP_BOX}>
        <div style={GROUP_HEAD}>Feed settings</div>
        <div style={GROUP_GRID}>
          <div style={field}><label style={lbl}>Feeds to publish</label>
            <div style={{ border: '1px solid var(--border)', borderRadius: 8, padding: '5px 6px', display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center', minHeight: 38, background: 'var(--surface)' }}>
              {p.feeds.map((f) => {
                const ch = opts.feeds?.find((x) => x.name === f)?.channels;
                return (
                  <span key={f} style={{ display: 'inline-flex', alignItems: 'center', gap: 5, background: 'var(--surface-2)', borderRadius: 999, padding: '2px 4px 2px 9px', fontSize: 12 }}>
                    {f}{ch != null ? ` · ${ch} ch` : ''}
                    <button type="button" onClick={() => set('feeds', p.feeds.filter((x) => x !== f))} style={{ border: 'none', background: 'none', cursor: 'pointer', fontSize: 14, lineHeight: 1, color: 'var(--text-muted)', padding: '0 2px' }}>×</button>
                  </span>
                );
              })}
              {(opts.feeds || []).some((x) => !p.feeds.includes(x.name)) && (
                <select value="" onChange={(e) => { if (e.target.value) set('feeds', [...p.feeds, e.target.value]); }} style={{ border: 'none', background: 'none', fontSize: 12, color: 'var(--text-muted)', cursor: 'pointer', outline: 'none' }}>
                  <option value="">+ add feed</option>
                  {(opts.feeds || []).filter((x) => !p.feeds.includes(x.name)).map((x) => <option key={x.name} value={x.name}>{x.name} ({x.channels} ch)</option>)}
                </select>
              )}
              {!p.feeds.length && <span style={{ fontSize: 12, color: 'var(--danger)' }}>Select at least one feed</span>}
            </div></div>
          {p.feeds.includes('tarzo') && (
            <div style={field}><label style={lbl}>Tarzo domain</label>
              <select style={sel} value={p.tarzoDomain} onChange={(e) => set('tarzoDomain', e.target.value)} title="Landing domain for Tarzo. Auto Select rotates across all domains.">
                <option value="auto">Auto Select (rotate)</option>
                <option value="www.atv.com/dcg">atv.com/dcg</option>
                <option value="www.snowmobile.com/dcg">snowmobile.com/dcg</option>
                <option value="www.thesimplifydaily.com/dcg">thesimplifydaily.com/dcg</option>
                <option value="www.thetruthaboutcars.com/dcg">thetruthaboutcars.com/dcg</option>
              </select></div>
          )}
          {p.feeds.includes('predicto') && (
            <div style={field}><label style={lbl}>Predicto domain</label>
              <select style={sel} value={p.predictoDomain} onChange={(e) => set('predictoDomain', e.target.value)} title="Landing domain for Predicto. Auto Select rotates across all domains.">
                <option value="auto">Auto Select (rotate)</option>
                {PREDICTO_DOMAINS.map((d) => <option key={d} value={d}>{d}</option>)}
              </select></div>
          )}
          {p.feeds.includes('visymo') && (
            <div style={field}><label style={lbl}>Visymo domain</label>
              <select style={sel} value={p.visymoDomain} onChange={(e) => set('visymoDomain', e.target.value)} title="Landing domain for Visymo. Auto Select rotates across all domains.">
                <option value="auto">Auto Select (rotate)</option>
                {VISYMO_DOMAINS.map((d) => <option key={d} value={d}>{d}</option>)}
              </select>
              {!VISYMO_DOMAINS.length && <div style={{ fontSize: 11, color: 'var(--danger)', marginTop: 4 }}>No Visymo domains configured — set VISYMO_DOMAINS in server/launchConfig.js (GET /api/launch/feeds?domains=visymo).</div>}
            </div>
          )}
          {p.feeds.includes('mine') && (
            <div style={field}><label style={lbl}>Mine domain</label>
              <select style={sel} value={p.mineDomain} onChange={(e) => set('mineDomain', e.target.value)} title="Landing domain for Mine. Auto Select rotates across all domains.">
                <option value="auto">Auto Select (rotate)</option>
                {MINE_DOMAINS.map((d) => <option key={d} value={d}>{d}</option>)}
              </select></div>
          )}
          {p.feeds.includes('mine') && (
            <div style={field}><label style={lbl}>Mine style</label>
              <select style={sel} value={p.mineStyle} onChange={(e) => set('mineStyle', e.target.value)} title="Mine landing-page style (Image variants embed an image header).">
                {MINE_STYLES.map(([code, label]) => <option key={code} value={code}>{label}</option>)}
              </select></div>
          )}
          {p.feeds.includes('mine') && (
            <div style={field}><label style={lbl}>Mine ads category</label>
              <select style={sel} value={p.mineAdsCategory} onChange={(e) => set('mineAdsCategory', e.target.value)} title="Mine ads category.">
                {MINE_ADS_CATEGORIES.map(([code, label]) => <option key={code} value={code}>{label}</option>)}
              </select></div>
          )}
        </div>
      </div>

      {/* ===== GROUP 3 — AI ===== */}
      <div className="stat" style={GROUP_BOX}>
        <div style={GROUP_HEAD}>AI</div>
        <div style={GROUP_GRID}>
          <div style={field}><label style={lbl}>Geo targeting</label>
            <select style={sel} value={p.geoMode} onChange={(e) => onGeoModeChange(e.target.value)}>
              {GEO_OPTIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
            {p.geoMode === 'custom' && (
              <button type="button" onClick={() => { setGeoTarget(null); setGeoOpen(true); }} style={{ ...inp, marginTop: 5, cursor: 'pointer', textAlign: 'left', color: customGeo.length ? 'var(--text)' : 'var(--danger)' }}>
                {customGeo.length ? `${customGeo.length} countries — edit` : 'No countries — click to build'}
              </button>
            )}
          </div>
          <div style={field}><label style={lbl}>Launch in</label>
            <select style={sel} value="" title="Launch each scraped keyword in these languages too. Empty = scrape language only."
              onChange={(e) => { const v = e.target.value; if (v && !p.extraLanguages.includes(v)) set('extraLanguages', [...p.extraLanguages, v]); }}>
              <option value="">Add language…</option>
              {LAUNCH_LANGUAGES.filter((l) => !p.extraLanguages.includes(l)).map((l) => <option key={l} value={l}>{l}</option>)}
            </select>
            {p.extraLanguages.length > 0 && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 6 }}>
                {p.extraLanguages.map((l) => (
                  <span key={l} style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 12, padding: '3px 8px', borderRadius: 999, border: '1px solid var(--border)' }}>
                    {l}
                    <span onClick={() => set('extraLanguages', p.extraLanguages.filter((x) => x !== l))} style={{ cursor: 'pointer', color: 'var(--text-muted)', fontWeight: 700 }}>×</span>
                  </span>
                ))}
              </div>
            )}
          </div>
          <div style={field}><label style={lbl}>Text template</label>
            <select style={sel} value={p.textTemplate} onChange={(e) => set('textTemplate', e.target.value)}>
              <option value="Custom">Custom (manual text)</option>
              <option value="RSOC Template 5">RSOC Template 5</option>
              <option value="RSOC Template 6">RSOC Template 6</option>
            </select></div>
          <div style={field}><label style={lbl}>AI keywords</label>
            <select style={sel} value={p.keywordProvider} onChange={(e) => set('keywordProvider', e.target.value)}>
              <option value="openai">ChatGPT</option>
              <option value="gemini">Gemini</option>
              <option value="claude">Claude</option>
            </select></div>
          <div style={field}><label style={lbl}>Article (per feed)</label>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
              {p.feeds.map((f) => (
                <div key={f} style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                  <span style={{ fontSize: 11.5, width: 48, flexShrink: 0, color: 'var(--text-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={FEED_LABEL[f] || f}>{FEED_LABEL[f] || f}</span>
                  <select style={{ ...sel, flex: 1, minWidth: 0, padding: '4px 6px', fontSize: 12 }} value={p.articleModeByFeed[f] || 'ai'}
                    onChange={(e) => set('articleModeByFeed', { ...p.articleModeByFeed, [f]: e.target.value })}>
                    <option value="ai">AI</option>
                    <option value="manual">Manual</option>
                  </select>
                </div>
              ))}
              {!p.feeds.length && <span style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>Select feeds first</span>}
            </div></div>
          <div style={field}><label style={lbl}>Bid Strategy (per feed)</label>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
              {p.feeds.map((f) => (
                <div key={f} style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                  <span style={{ fontSize: 11.5, width: 48, flexShrink: 0, color: 'var(--text-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={FEED_LABEL[f] || f}>{FEED_LABEL[f] || f}</span>
                  <select style={{ ...sel, flex: 1, minWidth: 0, padding: '4px 6px', fontSize: 12 }} value={bidStratFor(f, p.bidStrategyByFeed)}
                    title="Auto preset selection uses this feed's Troas100 presets (Target Roas) or LC presets (Lowest Cost)."
                    onChange={(e) => set('bidStrategyByFeed', { ...p.bidStrategyByFeed, [f]: e.target.value })}>
                    <option value="troas">Target Roas</option>
                    <option value="lc">Lowest Cost</option>
                  </select>
                </div>
              ))}
              {!p.feeds.length && <span style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>Select feeds first</span>}
            </div></div>
          <div style={field}><label style={lbl}>Preset</label>
            <select style={sel} value={p.presetSel} onChange={(e) => set('presetSel', e.target.value)}>
              <option value="auto">Auto (by category)</option>
              {presets.map((pr) => <option key={pr.id} value={pr.id}>{pr.name}</option>)}
            </select></div>
        </div>
        {opts.presetCoverageByFeed && p.presetSel === 'auto' && p.feeds.length > 0 && (
          <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 10 }}>
            {p.feeds.map((f) => {
              const lc = bidStratFor(f, p.bidStrategyByFeed) === 'lc';
              const tok = lc ? 'LC' : 'Troas100';
              const cov = (opts.presetCoverageByFeed[f] || {})[lc ? 'lc' : 'troas'] || {};
              return (
                <div key={f} style={{ marginBottom: 2 }}>
                  {FEED_LABEL[f] || f} — {tok}: {['none', 'credit', 'employment', 'housing'].map((c) => `${CAT[c][0]} ${cov[c] ? '✓' : '✗'}`).join('  ·  ')}
                  {(!cov.none || !cov.credit || !cov.employment || !cov.housing) && (
                    <span style={{ color: 'var(--danger)' }}> — missing a {tok} preset hard-skips that category for this feed.</span>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* ===== GROUP 4 — Creative ===== */}
      <div className="stat" style={GROUP_BOX}>
        <div style={GROUP_HEAD}>Creative</div>
        <div style={GROUP_GRID}>
          <div style={field}><label style={lbl}>Creative</label>
            <select style={sel} value={p.creativeMode} onChange={(e) => set('creativeMode', e.target.value)}>
              <option value="manual">Competitor image (1:1)</option>
              <option value="ai">AI-generated</option>
              <option value="video">Competitor video (1:1)</option>
            </select>
            {p.creativeMode === 'video' && (
              <div style={{ fontSize: 11, color: p.mediaType === 'image' ? 'var(--danger)' : 'var(--text-muted)', marginTop: 5, lineHeight: 1.45 }}>
                {p.mediaType === 'image'
                  ? 'Set Media type to Video (or Both) — an Image scan finds no videos to launch.'
                  : 'Each competitor video is re-hosted on Skalio’s file manager, then launched as a single-video ad. New Api only. Videos over ~4.5 MB are rejected by the upload and that keyword is reported as failed.'}
              </div>
            )}</div>
          <div style={field}><label style={lbl}>Aspect ratio (AI image)</label>
            <select style={sel} value={p.aspectRatio} onChange={(e) => set('aspectRatio', e.target.value)} title="Aspect ratio for gpt-image creatives (AI / fixed images)">
              <option value="1:1">1:1 (square)</option>
              <option value="2:3">2:3</option>
              <option value="9:16">9:16</option>
              <option value="16:9">16:9</option>
              <option value="3:4">3:4</option>
              <option value="4:3">4:3</option>
            </select></div>
          <div style={field}><label style={lbl}>Intro text (top of image)</label>
            <select style={sel} value={introOther ? 'Other' : p.introText}
              onChange={(e) => { const v = e.target.value; if (v === 'Other') { setIntroOther(true); set('introText', ''); } else { setIntroOther(false); set('introText', v); } }}>
              {INTRO_OPTIONS.map((o) => <option key={o} value={o}>{o}</option>)}
              <option value="Other">Other…</option>
            </select>
            {introOther && <input style={{ ...inp, marginTop: 5 }} type="text" autoFocus placeholder="Type your intro text…" value={p.introText} onChange={(e) => set('introText', e.target.value)} />}
          </div>
          {p.creativeMode === 'ai' && (
            <div style={field}><label style={lbl}>Text Source</label>
              <select style={sel} value={p.textSource} onChange={(e) => set('textSource', e.target.value)} title="Where the on-image text comes from: Reference (keep the competitor image's text) or Keyword (use the main keyword).">
                <option value="reference">Reference</option>
                <option value="keyword">Keyword</option>
              </select></div>
          )}
          {p.creativeMode === 'ai' && (
            <div style={field}><label style={lbl}>Creative preset</label>
              <select style={sel} value={p.creativePresetId} onChange={(e) => set('creativePresetId', e.target.value)}>
                <option value="general">General (reference + instructions)</option>
                <option value="prompts">Choose prompts (templates)</option>
                {creativePresets.map((cp) => <option key={cp.id} value={cp.id}>{cp.name}</option>)}
              </select>
              {p.creativePresetId === 'general' && (
                <button type="button" onClick={() => setAiInstrOpen(true)} title="Edit the gpt-image instructions sent with every creative"
                  style={{ ...inp, marginTop: 5, cursor: 'pointer', textAlign: 'left' }}>Instructions — edit</button>
              )}
              {p.creativePresetId === 'prompts' && (
                <button type="button" onClick={() => setPromptPickerOpen(true)} title="Pick prompts from the Prompt Library — one creative per prompt"
                  style={{ ...inp, marginTop: 5, cursor: 'pointer', textAlign: 'left' }}>
                  {chosenPrompts.length ? `${chosenPrompts.length} prompt${chosenPrompts.length === 1 ? '' : 's'} chosen — ${chosenPrompts.length} creative${chosenPrompts.length === 1 ? '' : 's'}` : 'Choose prompts…'}
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      {/* ===== GROUP 5 — Notes ===== */}
      <div className="stat" style={GROUP_BOX}>
        <div style={GROUP_HEAD}>Notes</div>
        <div style={{ marginTop: 4 }}>
          <label style={lbl}>Campaign note — per feed</label>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(230px, 1fr))', gap: 10 }}>
            {p.feeds.map((f) => (
              <div key={f} style={field}>
                <label style={{ ...lbl, marginBottom: 3 }}>{FEED_LABEL[f] || f}</label>
                <textarea style={{ ...inp, minHeight: 58, resize: 'vertical', fontFamily: 'inherit', boxSizing: 'border-box' }}
                  value={notesByFeed[f] || ''} onChange={(e) => setNotesByFeed((x) => ({ ...x, [f]: e.target.value }))}
                  placeholder={`Tracking note for ${FEED_LABEL[f] || f}`} />
              </div>
            ))}
            {!p.feeds.length && <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>Select feeds first to add per-feed notes.</span>}
          </div>
        </div>

        <div style={{ marginTop: 14 }}>
          <label style={lbl}>Launch note (shown in History)</label>
          <textarea style={{ ...inp, width: '100%', minHeight: 72, resize: 'vertical', fontFamily: 'inherit', boxSizing: 'border-box' }}
            value={launchNote} onChange={(e) => setLaunchNote(e.target.value)}
            placeholder="Describe this launch — angle, test, source… (saved to Launch History)" />
        </div>
      </div>

      </div>

      {/* actions */}
      <div className="stat" style={{ marginBottom: 14 }}>
        {false && (
          <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 10 }}>
            Auto-tROAS presets (per feed): {['none', 'credit', 'employment', 'housing'].map((c) => `${CAT[c][0]} ${opts.presetCoverage[c] ? '✓' : '✗'}`).join('  ·  ')}
            {(!opts.presetCoverage.none || !opts.presetCoverage.credit || !opts.presetCoverage.employment || !opts.presetCoverage.housing) && (
              <span style={{ color: 'var(--danger)' }}> — each category needs an “MM …” (Mine), “TZ …” (Tarzo), and “PRD …” (Predicto) Troas100 preset; a missing feed-preset hard-skips that feed.</span>
            )}
          </div>
        )}
        <div style={{ display: 'flex', gap: 10, marginTop: 14, flexWrap: 'wrap', alignItems: 'center' }}>
          <button className="btn" onClick={doPreview} disabled={!!busy}>
            {busy === 'preview'
              ? (previewProg?.phase === 'articles' ? `Searching articles… ${previewProg.articlesDone}/${previewProg.articlesTotal}` : (previewProg ? `Scanning… ${previewProg.found}/${previewProg.total}` : 'Scanning…'))
              : 'Preview'}
          </button>
          <button className="btn" onClick={() => setCsvOpen(true)} disabled={!!busy} title="Launch from a CSV of keywords/articles (no ad-spy scan)">Launch with CSV</button>
          {items && <button className="btn primary" onClick={doLaunch} disabled={!!busy || !items.length}>{busy === 'launch' ? 'Starting…' : (job?.status === 'running' ? `Add ${items.length} to batch` : `Launch all (${items.length})`)}</button>}
          {busy === 'preview' && previewProg && (
            <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
              {previewProg.phase === 'articles'
                ? `matching articles ${previewProg.articlesDone} of ${previewProg.articlesTotal}`
                : `found ${previewProg.found} of ${previewProg.total} · scanned ${previewProg.scanned}`} — runs in the background, safe to leave or refresh
            </span>
          )}
          <button className="btn" onClick={doClearDedupe} disabled={!!busy} title="Clear launched history so campaigns can be launched again" style={{ marginLeft: 'auto' }}>Remove duplicates</button>
        </div>
      </div>

      {err && <div className="err" style={{ padding: 12 }}>{err}</div>}

      {job && (
        <div className="stat" style={{ marginBottom: 16 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <strong>{job.status === 'running' ? '⏳ Launching…' : '✅ Launch complete'}</strong>
            <span style={{ fontVariantNumeric: 'tabular-nums' }}>{job.processed ?? (job.launched + job.failed + job.skipped)} / {job.total}</span>
            <span style={{ fontSize: 12.5, color: 'var(--text-muted)' }}>
              {job.launched} launched{job.skipped ? ` · ${job.skipped} skipped` : ''}{job.failed ? ` · ${job.failed} failed` : ''}
            </span>
            {job.status !== 'running' && <button className="btn" onClick={() => setJob(null)} style={{ marginLeft: 'auto', padding: '4px 10px' }}>Dismiss</button>}
          </div>
          <div style={{ height: 8, background: 'var(--surface-2)', borderRadius: 999, overflow: 'hidden', marginTop: 10 }}>
            <div style={{ width: `${job.total ? Math.round(((job.processed ?? (job.launched + job.failed + job.skipped)) / job.total) * 100) : 0}%`, height: '100%', background: job.status === 'running' ? 'var(--accent, #2e5aac)' : 'var(--success, #2e9e5b)', transition: 'width .4s' }} />
          </div>
          {job.status === 'running' && <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 6 }}>Running in the background — safe to close this tab. You can Preview and add more to this batch.</div>}
        </div>
      )}

      {meta && items && (
        <div style={{ marginBottom: 18 }}>
          <div style={{ fontSize: 13, color: 'var(--text-muted)', marginBottom: 4 }}>
            {items.length} keyword(s){p.extraLanguages.length ? ` × ${1 + p.extraLanguages.length} languages = ${items.length * (1 + p.extraLanguages.length)} campaigns` : ' to launch'}
          </div>
          <div style={{ fontSize: 12.5, color: 'var(--text-muted)', marginBottom: 12 }}>
            scanned {meta.stats.scanned} ·{' '}
            <button
              type="button"
              onClick={() => setShowBlocked((v) => !v)}
              disabled={!meta.blocked?.length}
              style={{ background: 'none', border: 'none', padding: 0, font: 'inherit', cursor: meta.blocked?.length ? 'pointer' : 'default', color: 'var(--danger)', textDecoration: meta.blocked?.length ? 'underline' : 'none' }}
            >
              blocked {meta.blocked?.length || 0}{meta.blocked?.length ? (showBlocked ? ' ▴' : ' ▾') : ''}
            </button>
            {meta.stats.flaggedCompliance ? <span style={{ color: 'var(--warning)' }}> · flagged {meta.stats.flaggedCompliance} (kept — compliance filter off)</span> : null}
            {' · '}skipped duplicate {meta.stats.skippedDuplicate} · no image {meta.stats.noImage}{meta.stats.oneWord ? ` · 1-word kws ${meta.stats.oneWord}` : ''}
            {meta.stats.imageScanned > 0 ? ` · images ${meta.stats.imageScanned} scanned, ${meta.stats.imageFixed || 0} to fix, ${meta.stats.imageRejected} dropped` : ''}
            {' · '}{Object.entries(items.reduce((a, it) => { a[it.category] = (a[it.category] || 0) + 1; return a; }, {})).map(([k, v]) => `${CAT[k]?.[0] || k} ${v}`).join(' · ')}
            {meta.stats.exhausted ? <span style={{ color: 'var(--text)' }}> · scanned all {meta.stats.pagesScanned} page(s) — Ad Spy has no more keywords</span> : ''}
          </div>
          {showBlocked && meta.blocked?.length > 0 && (
            <div style={{ border: '1px solid var(--border)', borderRadius: 8, padding: '10px 12px', marginBottom: 12, background: 'var(--surface)', maxHeight: 220, overflow: 'auto' }}>
              <div style={{ fontSize: 12, color: 'var(--text-muted)', marginBottom: 8 }}>Auto-deleted keywords (non-compliant) — trigger word in red:</div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                {meta.blocked.map((b, i) => (
                  <span key={i} title={`blocked by "${b.term}"`} style={{ fontSize: 11.5, padding: '3px 8px', borderRadius: 999, background: 'var(--surface-2)', border: '1px solid var(--border)' }}>
                    {b.keyword} <span style={{ color: 'var(--danger)' }}>· {b.term}</span>
                  </span>
                ))}
              </div>
            </div>
          )}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(276px, 1fr))', gap: 15 }}>
            {items.map((it, i) => {
              const [label, bg, fg] = CAT[it.category] || CAT.none;
              return (
                <div key={i} style={{ border: '1px solid var(--border)', borderRadius: 14, overflow: 'hidden', background: 'var(--surface)', position: 'relative' }}>
                  <button onClick={() => skipItem(i)} aria-label="Skip" title="Skip — mark as duplicate so it won't show again on refresh" style={{ position: 'absolute', top: 9, right: 45, height: 30, padding: '0 11px', borderRadius: 15, border: 'none', background: 'rgba(0,0,0,0.55)', color: '#fff', cursor: 'pointer', fontSize: 12.5, lineHeight: '30px', fontWeight: 600 }}>Skip</button>
                  <button onClick={() => removeItem(i)} aria-label="Remove" style={{ position: 'absolute', top: 9, right: 9, width: 30, height: 30, borderRadius: '50%', border: 'none', background: 'rgba(0,0,0,0.55)', color: '#fff', cursor: 'pointer', fontSize: 17, lineHeight: '30px', padding: 0 }}>×</button>
                  {it.fixedCount > 0 && <span style={{ position: 'absolute', top: 9, left: 9, fontSize: 12, padding: '3px 10px', borderRadius: 999, background: 'rgba(180,120,0,0.85)', color: '#fff' }}>fixing {it.fixedCount}</span>}
                  {(it.images?.[0]?.URL || it.fixCreatives?.[0]?.referenceFile?.url)
                    ? <Media url={it.images?.[0]?.URL || it.fixCreatives[0].referenceFile.url} onClick={() => setModalIndex(i)} title="Click to preview all creatives" style={{ width: '100%', height: 180, objectFit: 'cover', display: 'block', cursor: 'zoom-in', background: 'var(--surface-2)' }} />
                    : <div style={{ width: '100%', height: 180, background: 'var(--surface-2)' }} />}
                  <div style={{ padding: '12px 14px' }}>
                    <label style={{ fontSize: 11, color: 'var(--text-muted)', display: 'block', marginBottom: 4 }}>Main keyword</label>
                    <textarea value={it.keyword} onChange={(e) => updateItem(i, { keyword: e.target.value })} title="Edit main keyword (used for the article — keep 4+ words)" rows={2}
                      style={{ width: '100%', fontSize: 15, fontWeight: 500, padding: '8px 10px', border: '1px solid var(--border)', borderRadius: 7, background: 'var(--surface-2)', color: 'inherit', boxSizing: 'border-box', resize: 'vertical', fontFamily: 'inherit', lineHeight: 1.4 }} />
                    <label style={{ fontSize: 11, color: 'var(--text-muted)', display: 'block', margin: '9px 0 4px' }}>Banner text (on image)</label>
                    <textarea value={it.bannerHeadline != null ? it.bannerHeadline : it.keyword} onChange={(e) => updateItem(i, { bannerHeadline: e.target.value })} title="Text the AI creative renders on the image (creativeSettings.headline). Pre-filled with the main keyword — edit freely." rows={2}
                      style={{ width: '100%', fontSize: 13.5, padding: '8px 10px', border: '1px solid var(--border)', borderRadius: 7, background: 'var(--surface-2)', color: 'inherit', boxSizing: 'border-box', resize: 'vertical', fontFamily: 'inherit', lineHeight: 1.4 }} />
                    <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 9, flexWrap: 'wrap' }}>
                      <select value={it.category} onChange={(e) => updateItem(i, { category: e.target.value })} title="Special category"
                        style={{ fontSize: 12.5, padding: '4px 7px', borderRadius: 7, background: bg, color: fg, border: 'none', cursor: 'pointer' }}>
                        <option value="none">No special</option>
                        <option value="credit">Credit</option>
                        <option value="employment">Employment</option>
                        <option value="housing">Housing</option>
                      </select>
                      {(() => {
                        const vids = (it.images || []).filter((im) => isVideoUrl(im.URL)).length;
                        const imgs = (it.imageCount || 0) - vids;
                        return (
                          <span style={{ fontSize: 12.5, color: 'var(--text-muted)' }}>
                            {it.competitors} ads · {imgs > 0 ? `${imgs} img` : ''}{imgs > 0 && vids > 0 ? ' · ' : ''}
                            {vids > 0 ? <span style={{ color: 'var(--warning)' }}>{vids} vid</span> : ''}
                            {it.fixedCount > 0 ? ` (${it.fixedCount} fix)` : ''}
                          </span>
                        );
                      })()}
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 7, minWidth: 0 }}>
                      <select value={it.geoMode || p.geoMode} onChange={(e) => setCardGeo(i, e.target.value)}
                        title={it.geoMode ? 'Geo set for this card only' : 'Follows the launch-wide Geo targeting — change it to set this card only'}
                        style={{ fontSize: 11.5, padding: '3px 5px', borderRadius: 6, background: 'var(--surface-2)', color: 'inherit', border: `1px solid ${it.geoMode ? 'var(--accent)' : 'var(--border)'}`, maxWidth: 140, flexShrink: 0 }}>
                        {GEO_OPTIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                      </select>
                      {(it.geoMode || p.geoMode) === 'custom' && (
                        <button type="button" onClick={() => setCardGeo(i, 'custom')} style={{ fontSize: 11, padding: '2px 7px', borderRadius: 6, border: '1px solid var(--border)', background: 'transparent', color: 'var(--text-muted)', cursor: 'pointer', flexShrink: 0 }}>edit</button>
                      )}
                      <span title={(it.geo || []).join(', ')} style={{ fontSize: 12.5, color: 'var(--text-muted)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', flex: 1, minWidth: 0 }}>
                        {it.geoLoading ? 'AI picking countries…' : (it.geo?.length ? `${it.geo.slice(0, 6).join(', ')}${it.geo.length > 6 ? ` +${it.geo.length - 6}` : ''}` : 'no geo')}
                      </span>
                    </div>
                    {it.complianceTerm && (
                      <div title="Compliance filter is off — this keyword was kept, not blocked" style={{ fontSize: 12, color: 'var(--warning)', marginTop: 6 }}>
                        ⚠ contains “{it.complianceTerm}”
                      </div>
                    )}
                    {it.fixedCount > 0 && <div onClick={() => setModalIndex(i)} style={{ fontSize: 12.5, color: '#c98a00', marginTop: 7, cursor: 'pointer', textDecoration: 'underline' }}>⚠ {it.fixedCount} image{it.fixedCount > 1 ? 's' : ''} need fixing</div>}
                    {(p.feeds || []).filter((feed) => (p.articleModeByFeed[feed] || 'ai') === 'manual').map((feed) => (
                      (it.articleModeByFeed?.[feed] === 'ai') ? (
                        <div key={feed} style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 6, fontSize: 12.5 }}>
                          <span style={{ color: 'var(--text-muted)' }}>{FEED_LABEL[feed] || feed}: <b style={{ color: 'var(--text)' }}>AI article</b></span>
                          <button type="button" onClick={() => setItemFeedMode(i, feed, 'manual')}
                            style={{ fontSize: 11.5, padding: '2px 8px', borderRadius: 6, border: '1px solid var(--border)', background: 'transparent', color: 'var(--text-muted)', cursor: 'pointer' }}>Undo</button>
                        </div>
                      ) : (
                        <div key={feed} style={{ display: 'flex', alignItems: 'flex-start', gap: 8, marginTop: 6 }}>
                          <div style={{ flex: 1, minWidth: 0 }}>
                            <ArticleField feed={feed} language={LANG_LONG[p.language] || 'English'}
                              value={it.articleByFeed?.[feed] || null} onPick={(art) => updateItemArticle(i, feed, art)} />
                          </div>
                          <button type="button" onClick={() => setItemFeedMode(i, feed, 'ai')} title="No manual article for this keyword? Switch just this campaign to an AI-generated article."
                            style={{ fontSize: 11.5, padding: '6px 10px', borderRadius: 6, border: '1px solid var(--border)', background: 'transparent', color: 'var(--text-muted)', cursor: 'pointer', whiteSpace: 'nowrap' }}>AI Article</button>
                        </div>
                      )
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {result && (
        <div style={{ marginBottom: 18 }}>
          <div style={{ fontSize: 14, fontWeight: 500, marginBottom: 4 }}>Launched {result.launched}/{result.total}</div>
          <div style={{ fontSize: 12.5, color: 'var(--text-muted)', marginBottom: 8 }}>{Object.entries(result.categoryCounts || {}).map(([k, v]) => `${CAT[k]?.[0] || k} ${v}`).join(' · ')}</div>
          <div className="list">
            {result.results.map((r, i) => (
              <div className="sug" key={i}>
                <span className={`pill ${r.ok ? 'success' : 'danger'}`}>{r.ok ? 'Launched' : 'Skipped'}</span>
                <div className="sug-main"><div className="sug-name">{r.keyword}</div>{!r.ok && <div className="sug-reason">{r.error || r.skipped}</div>}</div>
              </div>
            ))}
          </div>
        </div>
      )}

      {modalItem && (() => {
        // Build the live creative list (the images that will actually launch), each
        // tagged with its source array + index so the X button can remove just that one.
        const reviewFor = (url) => (modalItem.imageReview || []).find((r) => r.url === url);
        const creatives = [
          ...(modalItem.images || []).map((im, idx) => ({ url: im.URL, kind: 'image', idx, status: 'ok', reason: '' })),
          ...(modalItem.fixCreatives || []).map((fc, idx) => {
            const r = reviewFor(fc.referenceFile?.url);
            return { url: fc.referenceFile?.url, kind: 'fix', idx, status: 'fix', reason: r?.reason || 'non-compliant' };
          }),
        ];
        const dropped = (modalItem.imageReview || []).filter((r) => r.status === 'dropped');
        const total = creatives.length;
        return (
        <div
          onClick={() => setModalIndex(null)}
          style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.6)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000, padding: 20 }}
        >
          <div onClick={(e) => e.stopPropagation()} style={{ background: 'var(--surface)', borderRadius: 12, padding: 18, maxWidth: 900, width: '100%', maxHeight: '90vh', overflow: 'auto', border: '1px solid var(--border)' }}>
            <div style={{ display: 'flex', alignItems: 'center', marginBottom: 14 }}>
              <div>
                <div style={{ fontSize: 15, fontWeight: 600 }}>{modalItem.keyword}</div>
                <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 2 }}>
                  {total} image{total !== 1 ? 's' : ''} will launch
                  {modalItem.fixedCount > 0 ? ` · ${modalItem.fixedCount} fixed by gpt-image at launch` : ' · all compliant'}
                  {' · '}click ✕ on an image to drop it
                </div>
              </div>
              <button onClick={() => setModalIndex(null)} style={{ marginLeft: 'auto', border: 'none', background: 'var(--surface-2)', borderRadius: 8, width: 30, height: 30, cursor: 'pointer', fontSize: 16 }}>×</button>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 14 }}>
              {creatives.map((im, i) => {
                const tag = im.status === 'fix'
                  ? { t: `⚠ Will be fixed: ${im.reason || ''}`, c: '#c98a00' }
                  : { t: '✓ Compliant', c: 'var(--success, #2e9e5b)' };
                return (
                  <div key={`${im.kind}-${im.idx}`} style={{ border: '1px solid var(--border)', borderRadius: 10, overflow: 'hidden', position: 'relative' }}>
                    {total > 1 && (
                      <button onClick={() => removeCreative(modalIndex, im.kind, im.idx)} aria-label="Drop this image"
                        title="Drop this image — campaign launches without it"
                        style={{ position: 'absolute', top: 8, right: 8, width: 26, height: 26, borderRadius: '50%', border: 'none', background: 'rgba(0,0,0,0.6)', color: '#fff', cursor: 'pointer', fontSize: 15, lineHeight: '26px', padding: 0, zIndex: 2 }}>×</button>
                    )}
                    <Media url={im.url} controls style={{ width: '100%', height: 'auto', display: 'block', background: 'var(--surface-2)' }} />
                    <div style={{ padding: '7px 9px', fontSize: 11.5, color: tag.c }}>
                      {isVideoUrl(im.url) ? '🎬 Video — preview only, see note below' : tag.t}
                    </div>
                  </div>
                );
              })}
              {dropped.map((im, i) => (
                <div key={`drop-${i}`} style={{ border: '1px solid var(--border)', borderRadius: 10, overflow: 'hidden', opacity: 0.5 }}>
                  <img src={im.url} alt="" style={{ width: '100%', height: 'auto', display: 'block', background: 'var(--surface-2)', filter: 'grayscale(1)' }} />
                  <div style={{ padding: '7px 9px', fontSize: 11.5, color: 'var(--danger)' }}>✕ Dropped: {im.reason || ''}</div>
                </div>
              ))}
            </div>
            {total === 0 && <div style={{ fontSize: 12, color: 'var(--danger)', marginTop: 12 }}>No images left — this campaign can’t launch. Remove the card or re-preview.</div>}
            {creatives.some((c) => isVideoUrl(c.url)) && (
              p.creativeMode === 'video'
                ? <div style={{ fontSize: 11.5, color: 'var(--success)', marginTop: 12, lineHeight: 1.5, border: '1px solid var(--success)', borderRadius: 8, padding: '9px 11px' }}>
                    <b>Will launch as a single-video ad.</b> At launch each video is downloaded and re-hosted on
                    Skalio’s file manager, then sent as a manual creative with <code>format: "single"</code>.
                    Videos over ~4.5 MB fail the upload and that keyword is reported as failed.
                  </div>
                : <div style={{ fontSize: 11.5, color: 'var(--danger)', marginTop: 12, lineHeight: 1.5, border: '1px solid var(--danger)', borderRadius: 8, padding: '9px 11px' }}>
                    <b>This is a video, but Creative is set to “{p.creativeMode === 'ai' ? 'AI-generated' : 'Competitor image'}”.</b>{' '}
                    Switch Creative to <b>Competitor video (1:1)</b> to launch it as a video ad — otherwise the
                    <code>.mp4</code> goes out as an image file and Skalio/Facebook will reject it.
                  </div>
            )}
            {modalItem.fixedCount > 0 && (
              <div style={{ fontSize: 11.5, color: 'var(--text-muted)', marginTop: 12, lineHeight: 1.4 }}>
                Flagged images shown here are the original references. gpt-image-2-low generates the compliant version at launch; it isn’t shown here.
              </div>
            )}
          </div>
        </div>
        );
      })()}

      {geoOpen && (
        <div onClick={() => closeGeo()} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.6)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000, padding: 20 }}>
          <div onClick={(e) => e.stopPropagation()} style={{ background: 'var(--surface)', borderRadius: 12, padding: 20, maxWidth: 760, width: '100%', maxHeight: '88vh', overflow: 'auto', border: '1px solid var(--border)' }}>
            <div style={{ display: 'flex', alignItems: 'center', marginBottom: 14 }}>
              <div>
                <div style={{ fontSize: 16, fontWeight: 600 }}>{geoTarget != null ? `Custom geo — this card only${items?.[geoTarget] ? `: ${items[geoTarget].keyword}` : ""}` : "Custom geo targeting"}</div>
                <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 2 }}>{editGeo.length} countr{editGeo.length === 1 ? 'y' : 'ies'} selected · search to add, or add whole templates below</div>
              </div>
              <button onClick={() => closeGeo()} style={{ marginLeft: 'auto', border: 'none', background: 'var(--surface-2)', borderRadius: 8, width: 32, height: 32, cursor: 'pointer', fontSize: 17 }}>×</button>
            </div>

            {/* search to add a single country */}
            <div style={{ position: 'relative', marginBottom: 10 }}>
              <input autoFocus value={geoSearch} onChange={(e) => setGeoSearch(e.target.value)} placeholder="Search a country to add (e.g. Germany or DE)…"
                style={{ ...inp, width: '100%', boxSizing: 'border-box' }} />
              {geoMatches.length > 0 && (
                <div style={{ position: 'absolute', top: '100%', left: 0, right: 0, zIndex: 5, marginTop: 4, background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 8, maxHeight: 220, overflow: 'auto', boxShadow: '0 6px 20px rgba(0,0,0,0.18)' }}>
                  {geoMatches.slice(0, 30).map((c) => (
                    <div key={c.code} onClick={() => { addCountry(c.code); setGeoSearch(''); }}
                      style={{ padding: '8px 11px', cursor: 'pointer', fontSize: 13.5, display: 'flex', justifyContent: 'space-between', gap: 8, borderBottom: '1px solid var(--border)' }}
                      onMouseEnter={(e) => (e.currentTarget.style.background = 'var(--surface-2)')}
                      onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}>
                      <span>{c.name}</span><span style={{ color: 'var(--text-muted)' }}>{c.code}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* selected countries — the "textarea" of chips */}
            <div style={{ border: '1px solid var(--border)', borderRadius: 10, background: 'var(--surface-2)', minHeight: 140, maxHeight: 280, overflow: 'auto', padding: 10, display: 'flex', flexWrap: 'wrap', gap: 7, alignContent: 'flex-start' }}>
              {editGeo.length === 0 && <span style={{ fontSize: 13, color: 'var(--text-muted)' }}>No countries yet — search above or add a template below.</span>}
              {editGeo.map((code) => (
                <span key={code} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 8, padding: '4px 6px 4px 10px', fontSize: 13 }}>
                  {countryName(code)} <span style={{ color: 'var(--text-muted)' }}>- {code}</span>
                  <button onClick={() => removeCountry(code)} aria-label={`Remove ${code}`} style={{ border: 'none', background: 'none', cursor: 'pointer', fontSize: 15, lineHeight: 1, color: 'var(--danger)', padding: '0 2px' }}>×</button>
                </span>
              ))}
            </div>
            <div style={{ display: 'flex', alignItems: 'center', marginTop: 8 }}>
              <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>{editGeo.length} selected (duplicates auto-filtered)</span>
              {editGeo.length > 0 && <button onClick={() => setEditGeo([])} style={{ marginLeft: 'auto', border: 'none', background: 'none', color: 'var(--danger)', cursor: 'pointer', fontSize: 12.5, textDecoration: 'underline' }}>Clear all</button>}
            </div>

            {/* add whole templates */}
            <div style={{ marginTop: 16 }}>
              <div style={{ fontSize: 12.5, color: 'var(--text-muted)', marginBottom: 8 }}>Add a whole template (only new countries are added):</div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))', gap: 8 }}>
                {Object.entries(geoTemplates).map(([key, codes]) => {
                  const uniq = [...new Set(codes)];
                  const have = uniq.filter((c) => editGeo.includes(c)).length;
                  const allIn = have === uniq.length;
                  return (
                    <button key={key} onClick={() => addTemplate(key)} disabled={allIn}
                      style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, padding: '9px 11px', borderRadius: 9, border: '1px solid var(--border)', background: allIn ? 'var(--surface-2)' : 'var(--surface)', color: allIn ? 'var(--text-muted)' : 'var(--text)', cursor: allIn ? 'default' : 'pointer', fontSize: 13, textAlign: 'left' }}>
                      <span>{GEO_TEMPLATE_LABELS[key] || key}</span>
                      <span style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>{allIn ? '✓ all added' : `+ ${uniq.length - have}/${uniq.length}`}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div style={{ display: 'flex', gap: 10, marginTop: 18 }}>
              <button className="btn primary" onClick={() => closeGeo()} style={{ marginLeft: 'auto' }}>Done ({editGeo.length})</button>
            </div>
          </div>
        </div>
      )}

      {aiInstrOpen && (
        <div onClick={() => setAiInstrOpen(false)} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.6)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000, padding: 20 }}>
          <div onClick={(e) => e.stopPropagation()} style={{ background: 'var(--surface)', borderRadius: 12, padding: 20, maxWidth: 820, width: '100%', maxHeight: '90vh', overflow: 'auto', border: '1px solid var(--border)' }}>
            <div style={{ display: 'flex', alignItems: 'center', marginBottom: 12 }}>
              <div>
                <div style={{ fontSize: 16, fontWeight: 600 }}>AI creative instructions (General)</div>
                <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 2 }}>Sent in the gpt-image instructions key with every reference creative. Saved to your account.</div>
              </div>
              <button onClick={() => setAiInstrOpen(false)} style={{ marginLeft: 'auto', border: 'none', background: 'var(--surface-2)', borderRadius: 8, width: 32, height: 32, cursor: 'pointer', fontSize: 17 }}>×</button>
            </div>
            <textarea value={aiInstr} onChange={(e) => setAiInstr(e.target.value)} rows={20}
              style={{ width: '100%', boxSizing: 'border-box', fontSize: 13, lineHeight: 1.5, padding: '12px 14px', border: '1px solid var(--border)', borderRadius: 8, background: 'var(--surface-2)', color: 'inherit', fontFamily: 'inherit', resize: 'vertical' }} />
            <div style={{ display: 'flex', gap: 10, marginTop: 14, alignItems: 'center' }}>
              <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>{aiInstr.length} chars</span>
              <button className="btn primary" disabled={aiInstrSaving} onClick={async () => { setAiInstrSaving(true); try { await saveAiInstructions(aiInstr); setAiInstrOpen(false); } catch (e) { setErr(e.message); } finally { setAiInstrSaving(false); } }}
                style={{ marginLeft: 'auto' }}>{aiInstrSaving ? 'Saving…' : 'Save'}</button>
            </div>
          </div>
        </div>
      )}

      {promptPickerOpen && (
        <PromptPicker
          initialSelectedIds={chosenPrompts.map((x) => x.id)}
          onClose={() => setPromptPickerOpen(false)}
          onDone={(chosen) => { setChosenPrompts(chosen); setPromptPickerOpen(false); }}
        />
      )}

      {csvOpen && (
        <CsvLaunchModal
          feeds={p.feeds} langCount={1 + (p.extraLanguages?.length || 0)} language={p.language} busy={busy} canFormat={canCsvFormat}
          presetSel={p.presetSel} coverageByFeed={opts.presetCoverageByFeed} bidStrategyByFeed={p.bidStrategyByFeed}
          onClose={() => setCsvOpen(false)} onLaunch={doCsvLaunch}
        />
      )}
    </div>
  );
}
