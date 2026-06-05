import React, { useEffect, useState } from 'react';
import { getSettings, putSettings, telegramConnect, telegramTest, telegramDisconnect } from '../api.js';

const card = { background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 12, padding: '18px 20px', marginBottom: 16 };
const inp = { padding: '9px 11px', border: '1px solid var(--border)', borderRadius: 8, background: 'var(--bg)', color: 'var(--text)', fontSize: 14, width: '100%' };
const fieldLbl = { fontSize: 13, color: 'var(--text-muted)', marginBottom: 6, display: 'block' };
const two = (n) => String(n).padStart(2, '0');

export default function SettingsView() {
  const [s, setS] = useState(null);
  const [dirty, setDirty] = useState(false);
  const [msg, setMsg] = useState('');
  const [tg, setTg] = useState('');
  const [uname, setUname] = useState('');

  async function load() { const d = await getSettings(); setS(d); setUname(d.telegram?.username || ''); setDirty(false); }
  useEffect(() => { load(); }, []);

  const setMinutes = (minutes) => { setS({ ...s, schedule: { ...s.schedule, minutes } }); setDirty(true); };
  async function save() { const saved = await putSettings(s); setS({ ...s, schedule: saved.schedule }); setDirty(false); flash('Saved'); }
  const flash = (t) => { setMsg(t); setTimeout(() => setMsg(''), 1600); };

  function openBot() { if (s.telegram.link) window.open(s.telegram.link, '_blank'); }
  async function connect() {
    setTg('Connecting…');
    try { const r = await telegramConnect(uname); setS({ ...s, telegram: { ...s.telegram, connected: true, chatId: r.chatId } }); setTg('✓ Connected'); }
    catch (e) { setTg(`✗ ${e.message}`); }
  }
  async function test() { setTg('Sending…'); try { await telegramTest(); setTg('✓ Sent — check Telegram'); } catch (e) { setTg(`✗ ${e.message}`); } }
  async function disconnect() { await telegramDisconnect(); setS({ ...s, telegram: { ...s.telegram, connected: false, chatId: '' } }); setTg(''); }

  if (!s) return <div className="main"><div className="loading">Loading settings…</div></div>;
  const t = s.telegram || {};
  const mins = s.schedule?.minutes || [];

  return (
    <div className="main">
      <div className="page-head">
        <div>
          <h1>Settings</h1>
          <p>Telegram alerts and when the bot checks campaigns. These don't change any rule — only when and how you're notified.</p>
        </div>
        {dirty && <button className="btn primary" onClick={save}>Save changes</button>}
      </div>

      {msg && <div style={{ color: 'var(--success)', fontSize: 13, marginBottom: 12 }}>{msg}</div>}

      <div style={card}>
        <div style={{ fontWeight: 500, marginBottom: 4 }}>Telegram updates</div>
        {!t.botConfigured ? (
          <div style={{ fontSize: 13, color: 'var(--danger)' }}>No team bot is configured on the server yet.</div>
        ) : t.connected ? (
          <>
            <div style={{ fontSize: 13, color: 'var(--success)', marginBottom: 14 }}>✓ Connected — updates go to your Telegram (chat {t.chatId}).</div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
              <button className="btn" onClick={test}>Send test message</button>
              <button className="btn" onClick={disconnect}>Disconnect</button>
              <span style={{ fontSize: 13, color: tg.startsWith('✗') ? 'var(--danger)' : 'var(--text-muted)' }}>{tg}</span>
            </div>
          </>
        ) : (
          <>
            <div style={{ fontSize: 12.5, color: 'var(--text-muted)', marginBottom: 14, lineHeight: 1.5 }}>
              Connect your Telegram to the team bot to receive your campaign updates.
            </div>
            <div style={{ marginBottom: 14, maxWidth: 320 }}>
              <label style={fieldLbl}>Your Telegram @username</label>
              <input style={inp} value={uname} placeholder="@yourname" onChange={(e) => setUname(e.target.value)} />
            </div>
            <ol style={{ margin: '0 0 14px', paddingLeft: 18, fontSize: 13, color: 'var(--text)', lineHeight: 1.9 }}>
              <li>Open the bot and send <strong>/start</strong> (or press Start).</li>
              <li>Enter your @username above, then click <strong>Finish connecting</strong>.</li>
            </ol>
            <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
              <button className="btn primary" onClick={openBot}>Open bot</button>
              <button className="btn" onClick={connect}>Finish connecting</button>
              <span style={{ fontSize: 13, color: tg.startsWith('✗') ? 'var(--danger)' : 'var(--text-muted)' }}>{tg}</span>
            </div>
            <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 10, opacity: 0.85 }}>
              Tip: if you don't have a @username set in Telegram, use the “Open bot” button (it carries a hidden code) and press Start there.
            </div>
          </>
        )}
      </div>

      <div style={card}>
        <div style={{ fontWeight: 500, marginBottom: 4 }}>Check schedule</div>
        <div style={{ fontSize: 12.5, color: 'var(--text-muted)', marginBottom: 16, lineHeight: 1.5 }}>
          The bot checks every campaign once an hour, at these minutes past the hour ({s.schedule?.timezone || 'Europe/Skopje'}).
          Default is :14 — so 09:14, 10:14, 11:14… Add more to check more often. This only sets <em>when</em> it runs; it always follows your current rules.
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center' }}>
          {mins.map((m, i) => (
            <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 4, border: '1px solid var(--border)', borderRadius: 8, padding: '4px 6px 4px 10px' }}>
              <span style={{ fontSize: 13, color: 'var(--text-muted)' }}>:</span>
              <input type="number" min="0" max="59" value={m}
                onChange={(e) => setMinutes(mins.map((x, j) => (j === i ? clamp(e.target.value) : x)))}
                style={{ width: 52, padding: '6px 6px', border: '1px solid var(--border)', borderRadius: 6, background: 'var(--bg)', color: 'var(--text)' }} />
              <button className="btn" style={{ padding: '4px 9px' }} onClick={() => setMinutes(mins.filter((_, j) => j !== i))}>×</button>
            </div>
          ))}
          <button className="btn" onClick={() => setMinutes([...mins, 44])}>+ Add a time</button>
        </div>

        <div style={{ fontSize: 12.5, color: 'var(--text-muted)', marginTop: 14 }}>Runs at: {previewTimes(mins)}</div>
        <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 8, opacity: 0.8 }}>The schedule is saved now and takes effect when the auto-execution loop ships (Phase 2).</div>
      </div>
    </div>
  );
}

function clamp(v) { const n = Math.round(Number(v) || 0); return Math.max(0, Math.min(59, n)); }
function previewTimes(mins) {
  if (!mins.length) return '—';
  const sorted = [...new Set(mins.map(clamp))].sort((a, b) => a - b);
  const sample = sorted.map((m) => `09:${two(m)}`).concat(sorted.map((m) => `10:${two(m)}`));
  return sample.slice(0, 4).join(', ') + ' …';
}
