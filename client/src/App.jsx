import React, { useEffect, useState } from 'react';
import Login from './components/Login.jsx';
import Sidebar from './components/Sidebar.jsx';
import SuggestionsView from './components/SuggestionsView.jsx';
import RulesView from './components/RulesView.jsx';
import SettingsView from './components/SettingsView.jsx';
import AILaunchView from './components/AILaunchView.jsx';
import { getToken, logout } from './api.js';

export default function App() {
  const [user, setUser] = useState(null);
  const [authed, setAuthed] = useState(!!getToken());
  const [page, setPage] = useState('suggestions');
  const [theme, setTheme] = useState(localStorage.getItem('skalio.theme') || 'light');

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem('skalio.theme', theme);
  }, [theme]);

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
      {page === 'suggestions' && <SuggestionsView />}
      {(page === 'bot-rules' || page === 'bot') && <RulesView />}
      {page === 'bot-settings' && <SettingsView />}
      {page === 'launch' && <AILaunchView />}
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
