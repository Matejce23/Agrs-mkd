import React, { useEffect, useState } from 'react';
import Login from './components/Login.jsx';
import Sidebar from './components/Sidebar.jsx';
import SettingsView from './components/SettingsView.jsx';
import AILaunchView from './components/AILaunchView.jsx';
import PromptLibraryView from './components/PromptLibraryView.jsx';
import RelaunchView from './components/RelaunchView.jsx';
import AutoOpenView from './components/AutoOpenView.jsx';
import TokenUsageView from './components/TokenUsageView.jsx';
import AILaunchHistoryView from './components/AILaunchHistoryView.jsx';
import ExpansionView from './components/ExpansionView.jsx';
import ExpansionHistoryView from './components/ExpansionHistoryView.jsx';
import { getToken, logout, getMe } from './api.js';

export default function App() {
  const [user, setUser] = useState(null);
  const [authed, setAuthed] = useState(!!getToken());
  const [page, setPage] = useState('launch');
  const [theme, setTheme] = useState(localStorage.getItem('skalio.theme') || 'light');

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem('skalio.theme', theme);
  }, [theme]);

  // Repopulate the user (incl. admin flag) after a refresh — the session token survives but `user` doesn't.
  useEffect(() => {
    if (authed && !user) getMe().then(setUser).catch(() => {});
  }, [authed, user]);

  function onAuthed(u) { setUser(u); setAuthed(true); }
  function onLogout() { logout(); setAuthed(false); setUser(null); }

  if (!authed) return <Login onAuthed={onAuthed} />;

  return (
    <div className="app">
      <Sidebar
        page={page} setPage={setPage} user={user}
        theme={theme} toggleTheme={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
        onLogout={onLogout}
      />
      {page === 'launch' && <AILaunchView user={user} />}
      {page === 'launch-history' && <AILaunchHistoryView />}
      {(page === 'relaunch' || page === 'relaunch-history') && <RelaunchView tab={page === 'relaunch-history' ? 'history' : 'list'} />}
      {page === 'ai-expansion' && <ExpansionView user={user} />}
      {page === 'ai-expansion-history' && <ExpansionHistoryView />}
      {page === 'auto-open' && <AutoOpenView />}
      {page === 'prompts' && <PromptLibraryView />}
      {page === 'bot-settings' && <SettingsView />}
      {page === 'token-usage' && <TokenUsageView />}
    </div>
  );
}

function Placeholder({ title, note }) {
  return (
    <div className="main">
      <div className="page-head"><div><h1>{title}</h1></div></div>
      <div className="placeholder">{note}</div>
    </div>
  );
}
