import React from 'react';

const NAV = [
  { id: 'launch', label: 'AI launch', ico: '🚀', defaultChild: 'launch', children: [{ id: 'launch', label: 'Launch' }, { id: 'launch-history', label: 'History' }] },
  { id: 'relaunch', label: 'AI Relaunch', ico: '🔁', defaultChild: 'relaunch', children: [{ id: 'relaunch', label: 'Relaunch' }, { id: 'relaunch-history', label: 'History' }] },
  { id: 'auto-open', label: 'Auto Open Articles', ico: '🌐' },
  { id: 'prompts', label: 'Prompt Library', ico: '🖼️' },
  { id: 'bot-settings', label: 'Settings', ico: '⚙️' },
];

export default function Sidebar({ page, setPage, user, theme, toggleTheme, onLogout }) {
  // Admin-only items (mat) appended at the bottom.
  const nav = user?.isAdmin ? [...NAV, { id: 'token-usage', label: 'Token Monitor', ico: '📊' }] : NAV;
  return (
    <aside className="sidebar">
      <div className="brand"><span className="logo">S</span> Skalio</div>

      {nav.map((n) => {
        if (!n.children) {
          return (
            <button key={n.id} className={`nav-item ${page === n.id ? 'active' : ''}`} onClick={() => setPage(n.id)}>
              <span className="ico" aria-hidden>{n.ico}</span> {n.label}
            </button>
          );
        }
        const groupActive = n.children.some((c) => c.id === page);
        return (
          <div key={n.id}>
            <button className={`nav-item ${groupActive ? 'active' : ''}`} onClick={() => setPage(n.defaultChild)}>
              <span className="ico" aria-hidden>{n.ico}</span> {n.label}
            </button>
            {n.children.map((c) => (
              <button key={c.id} className={`nav-item nav-sub ${page === c.id ? 'active' : ''}`} onClick={() => setPage(c.id)}>
                {c.label}
              </button>
            ))}
          </div>
        );
      })}

      <div className="sidebar-foot">
        <div className="toggle-row">
          <span>{theme === 'dark' ? 'Dark mode' : 'Light mode'}</span>
          <button className={`switch ${theme === 'dark' ? 'on' : ''}`} onClick={toggleTheme} aria-label="Toggle theme"><span className="knob" /></button>
        </div>
        <div className="userline">
          <span className="avatar">{(user?.displayName || '?')[0].toUpperCase()}</span>
          <span style={{ flex: 1 }}>{user?.displayName}</span>
          <button className="nav-item" style={{ width: 'auto', padding: '4px 8px' }} onClick={onLogout}>Sign out</button>
        </div>
      </div>
    </aside>
  );
}
