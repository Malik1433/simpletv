import { useState } from 'react';

const FAQ_ITEMS = [
  {
    q: 'What does ⚡ / ⏳ mean?',
    a: '⚡ = cached on your debrid (instant). ⏳ = not cached. No icon = the provider does not offer a cache-check API (Real-Debrid, AllDebrid, Debrid-Link), so playback is attempted and may need to download first.',
  },
  {
    q: 'Cached streams only',
    a: 'Hides streams the provider reports as not cached. Only TorBox and Premiumize can report this reliably.',
  },
  {
    q: 'Where do streams come from?',
    a: 'Public torrent indexes and Torrentio (YTS, EZTV, The Pirate Bay, Knaben, SolidTorrents, Torrents-CSV, Zilean).',
  },
  {
    q: 'How do subscriptions & API keys work?',
    a: 'Your DebridCore subscription activates your dc_live_... API key. If your subscription expires, Stremio shows a renewal link in place of streams until you renew.',
  },
  {
    q: 'What if I forget my account password?',
    a: 'Account passwords are stored hashed and cannot be emailed automatically. Contact the server administrator to reset your account access or create a new account.',
  },
  {
    q: 'How do Quick setup presets work?',
    a: 'Presets apply curated language, resolution, quality, and size rules in one click. You can still fine-tune anything under Advanced settings or undo a preset if you had custom changes.',
  },
  {
    q: 'How does backup debrid failover work?',
    a: 'In Advanced settings → Backup debrid accounts, you can add up to two secondary providers. If a torrent is cached on a backup account when your primary misses, DebridCore uses the backup.',
  },
  {
    q: 'What if I forget my edit password?',
    a: 'Edit passwords are one-way hashed and cannot be recovered. Open Configure to create a fresh install link with your settings, then remove the old addon in Stremio.',
  },
  {
    q: 'Where are my settings and debrid key?',
    a: 'Stored encrypted on this server. Your install link grants access to your addon — keep it private. Set an edit password to update settings later; delete the install to remove them.',
  },
  {
    q: 'A stream says “not cached yet”',
    a: 'The torrent was added to your debrid account. Wait for it to finish there, then play again.',
  },
];

export function Faq() {
  const [query, setQuery] = useState('');
  const q = query.trim().toLowerCase();
  const items = FAQ_ITEMS.filter((item) => !q || item.q.toLowerCase().includes(q) || item.a.toLowerCase().includes(q));
  return (
    <div className="card prose">
      <h1>FAQ</h1>
      <div className="field" style={{ marginBottom: '1rem' }}>
        <input
          type="search"
          className="input"
          aria-label="Search FAQ"
          placeholder="Search questions (e.g., cache, API key, Chillio)…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </div>
      {items.length === 0 ? (
        <div className="row" style={{ flexWrap: 'wrap', gap: '0.75rem' }}>
          <p className="hint" style={{ margin: 0 }}>No matching questions.</p>
          <button type="button" className="btn btn-ghost" onClick={() => setQuery('')}>Clear search</button>
        </div>
      ) : (
        <div className="adv-groups">
          {items.map((item) => (
            <details key={item.q} className="adv-group" open={Boolean(q) || undefined}>
              <summary>{item.q}</summary>
              <div className="adv-group-body">
                <p style={{ margin: 0 }}>{item.a}</p>
              </div>
            </details>
          ))}
        </div>
      )}
    </div>
  );
}

