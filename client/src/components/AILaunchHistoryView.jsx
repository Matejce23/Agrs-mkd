import React, { useEffect, useState } from 'react';
import { getLaunchHistory, getLaunchPerf } from '../api.js';

const CARD = { background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 'var(--radius)', padding: 16, marginBottom: 12 };
const FEED_LABEL = { mine: 'Mine', tarzo: 'Tarzo', predicto: 'Predicto', visymo: 'Visymo', other: 'Other' };

function fmtDate(iso) {
  try { return new Date(iso).toLocaleString(); } catch { return iso || ''; }
}
const money = (n) => `$${(Number(n) || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const roiPct = (b) => (b && b.cost > 0 ? `${Math.round((b.profit / b.cost) * 100)}%` : '—');
const roiColor = (b) => (!b || b.cost <= 0 ? 'var(--text-muted)' : b.profit >= 0 ? 'var(--success)' : 'var(--danger)');

// One cost/rev/profit/ROI strip.
function Metrics({ b, compact }) {
  const fs = compact ? 12 : 13;
  const Cell = ({ label, val, color }) => (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 1, minWidth: compact ? 70 : 90 }}>
      <span style={{ fontSize: 10.5, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: 0.3 }}>{label}</span>
      <span style={{ fontSize: fs, fontWeight: 700, color: color || 'var(--text)', fontVariantNumeric: 'tabular-nums' }}>{val}</span>
    </div>
  );
  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: compact ? 14 : 20 }}>
      <Cell label="Cost" val={money(b?.cost)} />
      <Cell label="Revenue" val={money(b?.revenue)} />
      <Cell label="Profit" val={money(b?.profit)} color={(b?.profit || 0) >= 0 ? 'var(--success)' : 'var(--danger)'} />
      <Cell label="ROI" val={roiPct(b)} color={roiColor(b)} />
    </div>
  );
}

export default function AILaunchHistoryView() {
  const [history, setHistory] = useState(null);
  const [err, setErr] = useState('');

  useEffect(() => {
    let alive = true;
    getLaunchHistory()
      .then((d) => { if (alive) setHistory(d.history || []); })
      .catch((e) => { if (alive) setErr(e.message); });
    return () => { alive = false; };
  }, []);

  return (
    <div className="main">
      <div className="page-head">
        <div>
          <h1>Launch History</h1>
          <p style={{ color: 'var(--text-muted)', fontSize: 13, margin: '4px 0 0' }}>
            Every launch you've fired — your launch note, the feeds, the per-feed campaign notes, and how many went out.
          </p>
        </div>
      </div>

      {err && <div style={{ ...CARD, color: 'var(--danger)' }}>⚠ {err}</div>}
      {!history && !err && <div style={CARD}>Loading…</div>}
      {history && history.length === 0 && (
        <div style={{ ...CARD, color: 'var(--text-muted)' }}>No launches yet. Fire a launch and it'll show up here.</div>
      )}

      {history && history.map((h, i) => <HistoryRow key={h.id || i} entry={h} />)}
    </div>
  );
}

function HistoryRow({ entry: h }) {
  const feeds = Array.isArray(h.feeds) ? h.feeds : [];
  const notes = h.notesByFeed && typeof h.notesByFeed === 'object' ? h.notesByFeed : {};
  const [perf, setPerf] = useState(h.perf || null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [openDays, setOpenDays] = useState(false);
  const canTrack = Array.isArray(h.launchTags) && h.launchTags.length > 0;

  async function getData() {
    setBusy(true); setErr('');
    try { const r = await getLaunchPerf(h.id); setPerf(r.perf); }
    catch (e) { setErr(e.message); }
    finally { setBusy(false); }
  }

  const perFeedKeys = perf ? Object.keys(perf.perFeed || {}) : [];

  return (
    <div style={CARD}>
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12, marginBottom: 10 }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 15, fontWeight: 700, color: 'var(--text)', whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
            {h.launchNote ? h.launchNote : <span style={{ color: 'var(--text-muted)', fontWeight: 500, fontStyle: 'italic' }}>No launch note</span>}
          </div>
        </div>
        <div style={{ textAlign: 'right', flexShrink: 0 }}>
          <div style={{ fontSize: 13, fontWeight: 800, color: 'var(--text)', fontVariantNumeric: 'tabular-nums' }}>{h.launched ?? 0}/{h.total ?? 0} launched</div>
          <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>{fmtDate(h.date)}{h.launches > 1 ? ` · ${h.launches} launches merged` : ''}</div>
        </div>
      </div>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 10, alignItems: 'center' }}>
        {feeds.map((f) => (
          <span key={f} style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--accent)', background: 'var(--accent-soft)', padding: '2px 9px', borderRadius: 999 }}>{FEED_LABEL[f] || f}</span>
        ))}
        {h.source === 'csv' && <span style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--text-muted)', background: 'var(--bg)', border: '1px solid var(--border)', padding: '2px 9px', borderRadius: 999 }}>CSV</span>}
        <button className="btn" disabled={busy || !canTrack} onClick={getData}
          title={canTrack ? 'Pull live cost/revenue/profit/ROI for this launch (reads slowly)' : 'Launched before performance tracking — no data available'}
          style={{ marginLeft: 'auto', padding: '5px 12px', fontSize: 12.5 }}>
          {busy ? 'Fetching…' : (perf ? 'Refresh data' : 'Get Data')}
        </button>
      </div>

      {feeds.some((f) => notes[f]) && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))', gap: 8 }}>
          {feeds.filter((f) => notes[f]).map((f) => (
            <div key={f} style={{ background: 'var(--bg)', border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)', padding: '8px 10px' }}>
              <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--text-muted)', marginBottom: 2 }}>{FEED_LABEL[f] || f} note</div>
              <div style={{ fontSize: 12.5, color: 'var(--text)', whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>{notes[f]}</div>
            </div>
          ))}
        </div>
      )}

      {err && <div style={{ fontSize: 12.5, color: 'var(--danger)', marginTop: 10 }}>⚠ {err}</div>}

      {perf && (
        <div style={{ marginTop: 12, borderTop: '1px solid var(--border)', paddingTop: 12 }}>
          {perf.found === 0 ? (
            <div style={{ fontSize: 12.5, color: 'var(--text-muted)' }}>No campaigns found yet for this launch (they may still be creating, or haven't spent). Try again later.</div>
          ) : (
            <>
              <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: 0.4, marginBottom: 8 }}>Full Launch Performance</div>
              <Metrics b={perf.total} />

              {perFeedKeys.length > 0 && (
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(240px, 1fr))', gap: 10, marginTop: 12 }}>
                  {perFeedKeys.map((f) => (
                    <div key={f} style={{ background: 'var(--bg)', border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)', padding: '10px 12px' }}>
                      <div style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--accent)', marginBottom: 6 }}>{FEED_LABEL[f] || f}</div>
                      <Metrics b={perf.perFeed[f]} compact />
                    </div>
                  ))}
                </div>
              )}

              {Array.isArray(perf.perDay) && perf.perDay.length > 0 && (
                <div style={{ marginTop: 12 }}>
                  <button onClick={() => setOpenDays((v) => !v)} style={{ border: 'none', background: 'none', cursor: 'pointer', color: 'var(--accent)', fontSize: 12.5, fontWeight: 600, padding: 0 }}>
                    {openDays ? '▾' : '▸'} By day ({perf.perDay.length} day{perf.perDay.length === 1 ? '' : 's'})
                  </button>
                  {openDays && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 8 }}>
                      {perf.perDay.map((d) => (
                        <div key={d.date} style={{ background: 'var(--bg)', border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)', padding: '10px 12px' }}>
                          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, marginBottom: 8 }}>
                            <span style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--text)' }}>{d.date}</span>
                          </div>
                          <Metrics b={d.total} compact />
                          {Object.keys(d.feeds || {}).length > 0 && (
                            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))', gap: 8, marginTop: 8 }}>
                              {Object.keys(d.feeds).map((f) => (
                                <div key={f} style={{ borderLeft: '2px solid var(--border)', paddingLeft: 10 }}>
                                  <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--text-muted)', marginBottom: 4 }}>{FEED_LABEL[f] || f}</div>
                                  <Metrics b={d.feeds[f]} compact />
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
              <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 10 }}>
                {perf.found} campaign{perf.found === 1 ? '' : 's'} · {perf.start} → {perf.end}{perf.fetchedAt ? ` · pulled ${fmtDate(perf.fetchedAt)}` : ''}
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
