import React, { useEffect, useRef, useState } from 'react';
import { getTokenUsage } from '../api.js';

const POLL_MS = 3000;

const STATUS = {
  healthy: { color: 'var(--success)', soft: 'var(--success-soft)', label: 'Healthy' },
  busy: { color: 'var(--warning)', soft: 'var(--warning-soft)', label: 'Busy' },
  burned: { color: 'var(--danger)', soft: 'var(--danger-soft)', label: 'Burned out' },
  idle: { color: 'var(--text-muted)', soft: 'var(--surface)', label: 'Idle' },
};
const sOf = (s) => STATUS[s] || STATUS.idle;

const ago = (ts) => {
  if (!ts) return 'never';
  const s = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  return `${Math.floor(s / 3600)}h ago`;
};

function Badge({ status }) {
  const c = sOf(status);
  return (
    <span style={{ fontSize: 11, fontWeight: 700, color: c.color, background: c.soft, padding: '2px 8px', borderRadius: 999, whiteSpace: 'nowrap' }}>
      {c.label}
    </span>
  );
}

// Horizontal usage bar (used portion colored by status).
function Bar({ b, name }) {
  if (!b) return null;
  const c = sOf(b.status);
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12 }}>
        <span style={{ color: 'var(--text-muted)' }}>{name}</span>
        <span style={{ color: 'var(--text)', fontVariantNumeric: 'tabular-nums' }}>
          {b.available}/{b.capacity} free · {b.usedPct}% used
        </span>
      </div>
      <div style={{ height: 8, background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 6, overflow: 'hidden' }}>
        <div style={{ width: `${b.usedPct}%`, height: '100%', background: c.color, transition: 'width .4s' }} />
      </div>
      <div style={{ display: 'flex', gap: 12, fontSize: 11, color: 'var(--text-muted)', fontVariantNumeric: 'tabular-nums' }}>
        <span>sent <b style={{ color: 'var(--text)' }}>{b.granted}</b></span>
        <span>429s <b style={{ color: b.throttled ? 'var(--danger)' : 'var(--text)' }}>{b.throttled}</b></span>
        {b.waited ? <span>waited <b style={{ color: 'var(--warning)' }}>{b.waited}</b></span> : null}
        <span style={{ marginLeft: 'auto' }}>{ago(b.lastAt)}</span>
      </div>
    </div>
  );
}

// Donut gauge for the pool used %.
function Gauge({ pct, label, sub }) {
  const r = 52, C = 2 * Math.PI * r;
  const color = pct >= 90 ? 'var(--danger)' : pct >= 60 ? 'var(--warning)' : 'var(--success)';
  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6 }}>
      <svg width="130" height="130" viewBox="0 0 130 130">
        <circle cx="65" cy="65" r={r} fill="none" stroke="var(--surface)" strokeWidth="12" />
        <circle cx="65" cy="65" r={r} fill="none" stroke={color} strokeWidth="12" strokeLinecap="round"
          strokeDasharray={C} strokeDashoffset={C * (1 - pct / 100)} transform="rotate(-90 65 65)"
          style={{ transition: 'stroke-dashoffset .5s, stroke .5s' }} />
        <text x="65" y="61" textAnchor="middle" fontSize="26" fontWeight="800" fill="var(--text)">{pct}%</text>
        <text x="65" y="80" textAnchor="middle" fontSize="11" fill="var(--text-muted)">used</text>
      </svg>
      <div style={{ textAlign: 'center' }}>
        <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--text)' }}>{label}</div>
        {sub && <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>{sub}</div>}
      </div>
    </div>
  );
}

// Sparkline of pool used % over the recent history window.
function Sparkline({ history }) {
  if (!history || history.length < 2) return <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>Collecting samples…</div>;
  const W = 520, H = 70, n = history.length;
  const pts = history.map((h, i) => {
    const x = (i / (n - 1)) * W;
    const y = H - (Math.max(0, Math.min(100, h.usedPct)) / 100) * (H - 6) - 3;
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  }).join(' ');
  const peak = Math.max(...history.map((h) => h.usedPct));
  return (
    <div>
      <svg width="100%" height={H} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" style={{ display: 'block' }}>
        <polyline points={`0,${H} ${pts} ${W},${H}`} fill="var(--accent-soft)" stroke="none" opacity="0.5" />
        <polyline points={pts} fill="none" stroke="var(--accent)" strokeWidth="2" />
      </svg>
      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, color: 'var(--text-muted)', marginTop: 2 }}>
        <span>~{Math.round((n * POLL_MS) / 1000)}s window</span>
        <span>peak {peak}% pool used</span>
      </div>
    </div>
  );
}

function Stat({ label, value, danger }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 86 }}>
      <b style={{ fontSize: 22, color: danger ? 'var(--danger)' : 'var(--text)', fontVariantNumeric: 'tabular-nums' }}>{value}</b>
      <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>{label}</span>
    </div>
  );
}

const CARD = { background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 'var(--radius)', padding: 16 };

export default function TokenUsageView() {
  const [data, setData] = useState(null);
  const [err, setErr] = useState('');
  const [paused, setPaused] = useState(false);
  const timer = useRef(null);

  useEffect(() => {
    let alive = true;
    const tick = async () => {
      try { const d = await getTokenUsage(); if (alive) { setData(d); setErr(''); } }
      catch (e) { if (alive) setErr(e.message); }
    };
    tick();
    if (!paused) timer.current = setInterval(tick, POLL_MS);
    return () => { alive = false; clearInterval(timer.current); };
  }, [paused]);

  const pool = data?.pool;
  const buyers = data?.buyers || [];

  return (
    <div className="main">
      <div className="page-head">
        <div>
          <h1>Token Monitor</h1>
          <p style={{ color: 'var(--text-muted)', fontSize: 13, margin: '4px 0 0' }}>
            Live rate-limit usage across every buyer + the shared pool. Read straight from server memory — no API calls.
          </p>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, color: 'var(--text-muted)' }}>
            <span style={{ width: 8, height: 8, borderRadius: 999, background: paused ? 'var(--text-muted)' : 'var(--success)', boxShadow: paused ? 'none' : '0 0 0 3px var(--success-soft)' }} />
            {paused ? 'Paused' : `Live · ${POLL_MS / 1000}s`}
          </span>
          <button className="nav-item" style={{ width: 'auto', padding: '6px 12px' }} onClick={() => setPaused((p) => !p)}>
            {paused ? 'Resume' : 'Pause'}
          </button>
        </div>
      </div>

      {err && <div style={{ ...CARD, color: 'var(--danger)', marginBottom: 16 }}>⚠ {err}</div>}
      {!data && !err && <div style={{ ...CARD }}>Loading…</div>}

      {data && (
        <>
          {/* Pool health */}
          <div style={{ ...CARD, marginBottom: 16, display: 'grid', gridTemplateColumns: '150px 1fr', gap: 20, alignItems: 'center' }}>
            <Gauge
              pct={pool.usedPct}
              label="Public read pool"
              sub={`${pool.available}/${pool.capacity} reads/min free`}
            />
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 18 }}>
                <Stat label="pool tokens" value={pool.tokens} />
                <Stat label="reads sent" value={data.totals.granted} />
                <Stat label="429s total" value={data.totals.throttled} danger={data.totals.throttled > 0} />
                <Stat label="burned tokens" value={pool.burnedTokens} danger={pool.burnedTokens > 0} />
                <Stat label="busy tokens" value={pool.busyTokens} />
                <Stat label="old-api tokens" value={data.totals.oldPoolTokens} />
              </div>
              {data.outbound && (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 18, padding: '10px 12px', background: 'var(--bg)', border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)' }}>
                  <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-muted)', alignSelf: 'center' }}>OUTBOUND SOCKETS</span>
                  <Stat label="in flight now" value={data.outbound.inFlight} danger={data.outbound.readCap ? data.outbound.inFlight >= data.outbound.readCap : data.outbound.inFlight > 80} />
                  <Stat label={`cap (gated)`} value={`${data.outbound.readActive ?? 0}/${data.outbound.readCap ?? '—'}`} danger={data.outbound.readCap && data.outbound.readActive >= data.outbound.readCap} />
                  {data.outbound.readQueued ? <Stat label="queued" value={data.outbound.readQueued} danger /> : null}
                  <Stat label="peak" value={data.outbound.peak} danger={data.outbound.peak > 120} />
                  <Stat label="total" value={data.outbound.total} />
                  <Stat label="timed out" value={data.outbound.timedOut} danger={data.outbound.timedOut > 0} />
                  <Stat label="errors" value={data.outbound.errors} />
                </div>
              )}
              {data.pickerNext && (
                <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                  Next token the pool would pick: <b style={{ color: 'var(--text)' }}>{data.pickerNext.buyer}</b> ({data.pickerNext.available} reads free)
                </div>
              )}
              <Sparkline history={data.history} />
            </div>
          </div>

          {/* Per-buyer grid */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(330px, 1fr))', gap: 14 }}>
            {buyers.map((b) => {
              const worst = b.public?.read?.status === 'burned' || b.public?.launch?.status === 'burned' ? 'burned'
                : (b.public?.read?.status || 'idle');
              return (
                <div key={b.username} style={{ ...CARD, borderColor: worst === 'burned' ? 'var(--danger)' : 'var(--border)' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 12 }}>
                    <span style={{ width: 30, height: 30, borderRadius: 8, background: 'var(--accent-soft)', color: 'var(--accent)', display: 'grid', placeItems: 'center', fontWeight: 800, fontSize: 14 }}>
                      {(b.displayName || b.username || '?')[0].toUpperCase()}
                    </span>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontWeight: 700, fontSize: 14, color: 'var(--text)' }}>{b.displayName || b.username}</div>
                      <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>{b.buyerCode ? `buyer: ${b.buyerCode}` : b.username}</div>
                    </div>
                    {b.public ? <Badge status={b.public.read.status} /> : <Badge status="idle" />}
                  </div>

                  {b.public ? (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                      <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                        skl_live <code style={{ color: 'var(--text)' }}>{b.public.token}</code>
                        {b.public.inPool && <span style={{ marginLeft: 6, color: 'var(--accent)' }}>● in pool</span>}
                      </div>
                      <Bar b={b.public.read} name="Reads (preview · presets)" />
                      <Bar b={b.public.launch} name="Launches (ai-campaigns)" />
                      {b.public.write?.granted ? <Bar b={b.public.write} name="Writes" /> : null}
                    </div>
                  ) : (
                    <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>No skl_live token.</div>
                  )}

                  {b.old && (
                    <div style={{ marginTop: 12, paddingTop: 12, borderTop: '1px dashed var(--border)' }}>
                      <div style={{ fontSize: 11, color: 'var(--text-muted)', marginBottom: 6 }}>
                        old-api <code style={{ color: 'var(--text)' }}>{b.old.token}</code> · channels + article search
                      </div>
                      <Bar b={b.old.read} name="Old-API reads" />
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 14 }}>
            Limits: public reads {data.limits.publicRead}/min · old reads {data.limits.read}/min · launches {data.limits.ai}/min · writes {data.limits.write}/min.
            Reflects this app's usage of each token (not external usage). Resets on restart. Sampled {new Date(data.sampledAt).toLocaleTimeString()}.
          </div>
        </>
      )}
    </div>
  );
}
