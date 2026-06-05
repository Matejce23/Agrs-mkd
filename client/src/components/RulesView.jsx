import React, { useEffect, useState } from 'react';
import { getRules, saveRules, resetRules, saveBotSettings, botTestRun, getBotLog } from '../api.js';

// Param display metadata.
const PCT_DECIMAL = new Set(['troasStep', 'troasCap', 'step', 'cap', 'minUtil']); // stored 0-1.3, shown as %
const PCT = new Set(['maxRoi', 'minRoi', 'aggressiveRoi', 'floorRoi', 'cutPct']);   // stored as %, shown as %
const DOLLAR = new Set(['minSpend']);
const LABELS = {
  minSpend: 'Min spend', maxRoi: 'Max ROI', minDays: 'Min days', floorRoi: 'Floor ROI',
  days: 'Days', cutPct: 'Cut', minUtil: 'Min budget spent', step: 'tROAS step', cap: 'tROAS cap',
  minRoi: 'Scale ROI', aggressiveRoi: 'Aggressive ROI', troasStep: 'tROAS step', troasCap: 'tROAS cap',
};
const label = (k) => LABELS[k] || k;
const unitOf = (k) => (PCT_DECIMAL.has(k) || PCT.has(k) ? '%' : DOLLAR.has(k) ? '$' : '');
const toDisplay = (k, v) => (PCT_DECIMAL.has(k) ? Math.round(Number(v) * 100) : v);
const fromDisplay = (k, raw) => {
  if (raw === '' || raw === '-') return raw;
  const n = Number(raw);
  return PCT_DECIMAL.has(k) ? Math.round(n) / 100 : n;
};

const inp = { padding: '6px 8px', border: '1px solid var(--border)', borderRadius: 8, background: 'var(--bg)', color: 'var(--text)' };
const sel = { padding: '7px 9px', border: '1px solid var(--border)', borderRadius: 8, background: 'var(--surface)', color: 'var(--text)', fontSize: 13 };

export default function RulesView() {
  const [rules, setRules] = useState(null);
  const [bot, setBot] = useState({ enabled: false, emergencyStop: false });
  const [types, setTypes] = useState({});
  const [vocab, setVocab] = useState({ metrics: {}, ops: {}, actions: {} });
  const [dirty, setDirty] = useState(false);
  const [msg, setMsg] = useState('');
  const [addType, setAddType] = useState('');
  const [testing, setTesting] = useState(false);
  const [testRes, setTestRes] = useState(null);
  const [log, setLog] = useState([]);

  async function loadLog() { try { setLog((await getBotLog()).log || []); } catch { /* ignore */ } }

  async function runTest() {
    setTesting(true); setTestRes(null);
    try { setTestRes(await botTestRun()); await loadLog(); }
    catch (e) { setTestRes({ error: e.message }); }
    finally { setTesting(false); }
  }

  const setMode = (m) => {
    if (m === 'live' && !window.confirm('Live mode lets the bot make REAL changes (kill, raise, budget) on your campaigns on schedule. Continue?')) return;
    toggleBot({ mode: m });
  };

  async function load() {
    const d = await getRules();
    setRules(d.rules); setBot(d.bot); setTypes(d.ruleTypes); setVocab(d.vocab || { metrics: {}, ops: {}, actions: {} });
    setDirty(false);
  }
  useEffect(() => { load(); loadLog(); }, []);

  const mutate = (next) => { setRules(next); setDirty(true); };
  const update = (i, patch) => mutate(rules.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const setParams = (i, params) => mutate(rules.map((r, j) => (j === i ? { ...r, params } : r)));
  const remove = (i) => mutate(rules.filter((_, j) => j !== i));

  function addRule() {
    if (!addType) return;
    const priority = Math.max(0, ...rules.map((r) => r.priority || 0)) + 10;
    let params;
    if (addType === 'custom') {
      const m0 = Object.keys(vocab.metrics)[0] || 'today_roi';
      params = { conditions: [{ metric: m0, op: 'gte', value: 0 }], action: { type: 'kill' }, explain: '' };
    } else {
      params = Object.fromEntries((types[addType]?.fields || []).map((f) => [f, 0]));
    }
    mutate([...rules, { id: `${addType}-${Date.now()}`, type: addType, name: types[addType]?.label || addType, enabled: true, priority, params }]);
    setAddType('');
  }

  async function save() { await saveRules(rules); setDirty(false); flash('Saved'); }
  async function reset() { const d = await resetRules(); setRules(d.rules); setDirty(false); flash('Reset to defaults'); }
  async function toggleBot(patch) { const d = await saveBotSettings(patch); setBot(d.bot); }
  const flash = (t) => { setMsg(t); setTimeout(() => setMsg(''), 1500); };

  if (!rules) return <div className="main"><div className="loading">Loading rules…</div></div>;
  const sorted = rules.map((r, i) => ({ r, i })).sort((a, b) => (a.r.priority || 0) - (b.r.priority || 0));

  return (
    <div className="main">
      <div className="page-head">
        <div>
          <h1>Optimization bot</h1>
          <p>These rules drive the suggestions now, and will drive auto-execution in Phase 2. They run top-down; the first rule that matches wins.</p>
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          {dirty && <button className="btn primary" onClick={save}>Save changes</button>}
          <button className="btn" onClick={reset}>Reset to defaults</button>
        </div>
      </div>

      <div className="stat" style={{ marginBottom: 14 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 16, flexWrap: 'wrap' }}>
          <div>
            <div style={{ fontWeight: 500 }}>Auto-optimize</div>
            <div style={{ fontSize: 12, color: 'var(--text-muted)', maxWidth: 480, lineHeight: 1.5 }}>
              <strong>Off</strong> — does nothing. <strong>Test</strong> — runs on your schedule and reports to Telegram what it would do (no changes). <strong>Live</strong> — really updates, raises, and kills, with an audit log. <strong>Test run</strong> checks instantly.
            </div>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 14, flexWrap: 'wrap' }}>
            <button className="btn" onClick={runTest} disabled={testing}>{testing ? 'Running…' : 'Test run'}</button>
            <div style={{ display: 'flex', border: '1px solid var(--border)', borderRadius: 8, overflow: 'hidden' }}>
              {['off', 'test', 'live'].map((m) => (
                <button key={m} onClick={() => setMode(m)} style={{
                  padding: '7px 14px', fontSize: 13, border: 'none', cursor: 'pointer', textTransform: 'capitalize',
                  background: bot.mode === m ? (m === 'live' ? 'var(--success)' : m === 'test' ? 'var(--accent)' : 'var(--surface-2)') : 'transparent',
                  color: bot.mode === m ? (m === 'off' ? 'var(--text)' : '#fff') : 'var(--text-muted)',
                }}>{m}</button>
              ))}
            </div>
            <span style={{ fontSize: 13, color: bot.emergencyStop ? 'var(--danger)' : 'var(--text-muted)' }}>{bot.emergencyStop ? 'Emergency stop ON' : 'Emergency stop'}</span>
            <button className={`switch ${bot.emergencyStop ? 'on' : ''}`} onClick={() => toggleBot({ emergencyStop: !bot.emergencyStop })} aria-label="Emergency stop"><span className="knob" /></button>
          </div>
        </div>
        {testRes && (
          <div style={{ marginTop: 14, borderTop: '1px solid var(--border)', paddingTop: 12 }}>
            {testRes.error
              ? <div style={{ color: 'var(--danger)', fontSize: 13 }}>Test run failed: {testRes.error}</div>
              : (
                <div style={{ fontSize: 13 }}>
                  <div style={{ marginBottom: 6 }}>
                    Test run complete — {testRes.actionable} action(s) across {testRes.total} campaigns.{' '}
                    {testRes.sentToTelegram
                      ? <span style={{ color: 'var(--success)' }}>Report sent to Telegram.</span>
                      : <span style={{ color: 'var(--text-muted)' }}>Connect Telegram in Settings to receive it.</span>}
                  </div>
                  <pre style={{ whiteSpace: 'pre-wrap', fontSize: 12, background: 'var(--bg)', border: '1px solid var(--border)', borderRadius: 8, padding: 12, margin: 0, maxHeight: 260, overflow: 'auto', color: 'var(--text)' }}>{testRes.report}</pre>
                </div>
              )}
          </div>
        )}
      </div>

      {msg && <div style={{ color: 'var(--success)', fontSize: 13, marginBottom: 12 }}>{msg}</div>}

      <div style={{ display: 'flex', gap: 8, marginBottom: 14, alignItems: 'center' }}>
        <select value={addType} onChange={(e) => setAddType(e.target.value)} style={sel}>
          <option value="">Add a rule…</option>
          {Object.entries(types).map(([t, meta]) => <option key={t} value={t}>{meta.label}</option>)}
        </select>
        <button className="btn" onClick={addRule} disabled={!addType}>Add</button>
      </div>

      <div className="list">
        {sorted.map(({ r, i }) => (
          <div className="sug" key={r.id} style={{ alignItems: 'flex-start', flexDirection: 'column', gap: 8 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 12, width: '100%' }}>
              <span className={`switch ${r.enabled ? 'on' : ''}`} onClick={() => update(i, { enabled: !r.enabled })} role="button" aria-label="Toggle rule"><span className="knob" /></span>
              <input value={r.name} onChange={(e) => update(i, { name: e.target.value })} style={{ ...inp, flex: 1, fontSize: 14, fontWeight: 500 }} />
              <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>prio {r.priority}</span>
              <button className="btn" style={{ padding: '6px 10px' }} onClick={() => remove(i)}>Delete</button>
            </div>

            {types[r.type]?.help && (
              <div style={{ fontSize: 12.5, color: 'var(--text-muted)', paddingLeft: 50, lineHeight: 1.5 }}>{types[r.type].help}</div>
            )}

            {r.type === 'custom'
              ? <CustomEditor rule={r} vocab={vocab} onChange={(params) => setParams(i, params)} />
              : (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, paddingLeft: 50 }}>
                  {Object.entries(r.params || {}).map(([k, v]) => (
                    <label key={k} style={{ fontSize: 12, color: 'var(--text-muted)', display: 'flex', flexDirection: 'column', gap: 3 }}>
                      {label(k)} {unitOf(k) && <span style={{ opacity: 0.7 }}>({unitOf(k)})</span>}
                      <input type="number" step="any" value={toDisplay(k, v)} onChange={(e) => update(i, { params: { ...r.params, [k]: fromDisplay(k, e.target.value) } })} style={{ ...inp, width: 90 }} />
                    </label>
                  ))}
                </div>
              )}
          </div>
        ))}
      </div>

      {log.length > 0 && (
        <div style={{ marginTop: 22 }}>
          <div style={{ fontSize: 14, fontWeight: 500, marginBottom: 10 }}>Recent activity</div>
          <div className="list">
            {log.slice(0, 8).map((e, i) => (
              <div className="sug" key={i} style={{ alignItems: 'flex-start', flexDirection: 'column', gap: 5 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, width: '100%' }}>
                  <span style={{ fontSize: 11, padding: '2px 8px', borderRadius: 999, textTransform: 'uppercase',
                    background: e.mode === 'live' ? 'var(--success-soft)' : 'var(--accent-soft)',
                    color: e.mode === 'live' ? 'var(--success)' : 'var(--accent)' }}>{e.mode}</span>
                  <span style={{ fontSize: 12.5, color: 'var(--text-muted)' }}>{new Date(e.ts).toLocaleString()}</span>
                  <span style={{ fontSize: 12, color: 'var(--text-muted)', marginLeft: 'auto' }}>{e.trigger}</span>
                </div>
                <div style={{ fontSize: 12.5 }}>
                  Kill {e.counts.kill} · Reduce {e.counts.reduce} · Scale {e.counts.push} · Raise tROAS {e.counts.raise_troas} · {e.actionable} action(s){e.sentToTelegram ? ' · sent to Telegram' : ''}
                </div>
                {e.executed && e.executed.length > 0 && (
                  <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                    {e.executed.map((x, j) => (
                      <div key={j}>{x.ok ? '✓' : (x.skipped ? '⏭' : '✗')} {x.action} — {x.name} {x.detail || x.skipped || x.error || ''}</div>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function CustomEditor({ rule, vocab, onChange }) {
  const p = rule.params || { conditions: [], action: { type: 'kill' } };
  const metrics = vocab.metrics || {};
  const ops = vocab.ops || {};
  const actions = vocab.actions || {};
  const setConds = (conditions) => onChange({ ...p, conditions });
  const setCond = (i, patch) => setConds(p.conditions.map((c, j) => (j === i ? { ...c, ...patch } : c)));
  const addCond = () => setConds([...(p.conditions || []), { metric: Object.keys(metrics)[0] || 'today_roi', op: 'gte', value: 0 }]);
  const rmCond = (i) => setConds(p.conditions.filter((_, j) => j !== i));
  const act = actions[p.action?.type] || {};

  return (
    <div style={{ paddingLeft: 50, width: '100%', display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>When ALL of these are true:</div>
      {(p.conditions || []).map((c, i) => (
        <div key={i} style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
          <select value={c.metric} onChange={(e) => setCond(i, { metric: e.target.value })} style={sel}>
            {Object.entries(metrics).map(([k, m]) => <option key={k} value={k}>{m.label}</option>)}
          </select>
          <select value={c.op} onChange={(e) => setCond(i, { op: e.target.value })} style={{ ...sel, width: 60 }}>
            {Object.entries(ops).map(([k, sym]) => <option key={k} value={k}>{sym}</option>)}
          </select>
          <input type="number" step="any" value={c.value} onChange={(e) => setCond(i, { value: Number(e.target.value) })} style={{ ...inp, width: 80 }} />
          <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>{metrics[c.metric]?.unit}</span>
          <button className="btn" style={{ padding: '4px 9px' }} onClick={() => rmCond(i)}>×</button>
        </div>
      ))}
      <button className="btn" style={{ alignSelf: 'flex-start', padding: '5px 10px' }} onClick={addCond}>+ Add condition</button>

      <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 4 }}>Then:</div>
      <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
        <select value={p.action?.type} onChange={(e) => onChange({ ...p, action: { ...p.action, type: e.target.value } })} style={sel}>
          {Object.entries(actions).map(([k, a]) => <option key={k} value={k}>{a.label}</option>)}
        </select>
        {act.needsValue && (
          <>
            <input type="number" step="any" value={p.action?.value ?? ''} onChange={(e) => onChange({ ...p, action: { ...p.action, value: Number(e.target.value) } })} style={{ ...inp, width: 80 }} />
            <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>{act.unit}</span>
          </>
        )}
      </div>
    </div>
  );
}
