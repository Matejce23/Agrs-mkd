import React, { useEffect, useState } from 'react';
import { getLaunchHistory } from '../api.js';

const CARD = { background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 'var(--radius)', padding: 16, marginBottom: 12 };
const FEED_LABEL = { mine: 'Mine', tarzo: 'Tarzo', predicto: 'Predicto' };

function fmtDate(iso) {
  try { return new Date(iso).toLocaleString(); } catch { return iso || ''; }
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

      {history && history.map((h, i) => {
        const feeds = Array.isArray(h.feeds) ? h.feeds : [];
        const notes = h.notesByFeed && typeof h.notesByFeed === 'object' ? h.notesByFeed : {};
        return (
          <div key={i} style={CARD}>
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

            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 10 }}>
              {feeds.map((f) => (
                <span key={f} style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--accent)', background: 'var(--accent-soft)', padding: '2px 9px', borderRadius: 999 }}>
                  {FEED_LABEL[f] || f}
                </span>
              ))}
              {h.source === 'csv' && <span style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--text-muted)', background: 'var(--bg)', border: '1px solid var(--border)', padding: '2px 9px', borderRadius: 999 }}>CSV</span>}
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
          </div>
        );
      })}
    </div>
  );
}
