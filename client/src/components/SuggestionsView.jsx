import React, { useEffect, useState } from 'react';
import { getSuggestions } from '../api.js';

const ACTION_LABEL = {
  push: 'Scale',
  raise_troas: 'Raise Target ROAS',
  reduce: 'Reduce budget',
  kill: 'Kill',
  monitor: 'Hold',
};
const ACTION_SEVERITY = {
  push: 'success', raise_troas: 'warning', reduce: 'warning', kill: 'danger', monitor: 'none',
};

function proposedText(s) {
  const p = s.proposed || {};
  const parts = [];
  if (p.budget !== undefined) parts.push(`$${p.budget}`);
  if (p.targetRoas !== undefined) parts.push(`${Math.round(p.targetRoas * 100)}%`);
  if (p.status) parts.push('pause');
  return parts.length ? `→ ${parts.join(' / ')}` : '';
}

export default function SuggestionsView() {
  const [data, setData] = useState(null);
  const [err, setErr] = useState('');
  const [loading, setLoading] = useState(true);

  async function load() {
    setLoading(true); setErr('');
    try { setData(await getSuggestions()); }
    catch (e) { setErr(e.message); }
    finally { setLoading(false); }
  }
  useEffect(() => { load(); }, []);

  const counts = data?.counts || {};
  const actionable = (data?.suggestions || []).filter((s) => s.action !== 'monitor');

  return (
    <div className="main">
      <div className="page-head">
        <div>
          <h1>Suggestions</h1>
          <p>{data ? `${data.suggestions.length} active campaigns · generated ${new Date(data.generatedAt).toLocaleTimeString()}` : 'Loading…'}</p>
        </div>
        <button className="btn" onClick={load}>↻ Refresh</button>
      </div>

      <div className="cards">
        <Stat lbl="Scale" val={counts.push || 0} />
        <Stat lbl="Raise Target ROAS" val={counts.raise_troas || 0} />
        <Stat lbl="Reduce" val={counts.reduce || 0} />
        <Stat lbl="Kill" val={counts.kill || 0} />
      </div>

      {loading && <div className="loading">Reading campaigns from Skalio…</div>}
      {err && <div className="err" style={{ padding: 16 }}>Couldn’t load suggestions: {err}</div>}

      {!loading && !err && (
        <div className="list">
          {actionable.length === 0 && <div className="empty">No actions right now — every active campaign is stable.</div>}
          {actionable.map((s) => (
            <div className="sug" key={s.campaignId}>
              <div className="sug-main">
                <div className="sug-name">{s.name}</div>
                <div className="sug-reason">{s.reason}</div>
              </div>
              <span className={`pill ${ACTION_SEVERITY[s.action]}`}>
                {ACTION_LABEL[s.action]} {proposedText(s)}
              </span>
              {s.timing && s.action === 'push' && !s.timing.eveningWindow && (
                <span className="pill none" title="Bot would wait for the evening window">after 5pm</span>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function Stat({ lbl, val }) {
  return <div className="stat"><div className="lbl">{lbl}</div><div className="val">{val}</div></div>;
}
