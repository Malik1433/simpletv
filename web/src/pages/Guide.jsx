export function Guide() {
  const origin = window.location.origin;
  const [editUrl, setEditUrl] = useState('');
  const [editErr, setEditErr] = useState('');

  const openEditor = (e) => {
    e.preventDefault();
    setEditErr('');
    const raw = editUrl.trim();
    const match = raw.match(/\b(c_[A-Za-z0-9_-]+)\b/);
    if (!match) {
      setEditErr('Paste your DebridCore Install URL (containing /c_...) or install token.');
      return;
    }
    window.location.assign(`/${match[1]}/configure`);
  };

  return (
    <div className="card prose">
      <h1>Install guide</h1>
      <ol>
        <li>If subscriptions are enabled on this server, open <a href="#account">Account</a> to sign in and choose a plan on <a href="#pricing">Pricing</a> (or redeem an invite code).</li>
        <li>Open <a href="#configure">Configure</a>, choose your debrid provider, and paste its API key.</li>
        <li>Pick a <b>Quick setup</b> preset or fine-tune <b>Advanced settings</b>, then click <b>Create install link</b>.</li>
        <li>Click <b>Install in Stremio</b> — or click <b>Copy Install URL</b> and paste it in Stremio under <b>Addons → Add addon</b>.</li>
        <li>On Nuvio / Omni / Vidi paste the same URL. For Chillio use <b>Copy Chillio URL</b>.</li>
        <li>To change settings later without reinstalling, set an <b>Edit password</b> and paste your Install URL below.</li>
      </ol>

      <form className="field" onSubmit={openEditor} style={{ marginTop: '1.25rem', paddingTop: '1rem', borderTopWidth: '1px' }}>
        <label className="label" htmlFor="guide_edit_url">Edit an existing install</label>
        <div className="row row-stack-sm">
          <input
            id="guide_edit_url"
            className="input"
            aria-invalid={Boolean(editErr)}
            aria-describedby={editErr ? 'guide_edit_err' : undefined}
            placeholder="Paste your Install URL (/c_...)"
            value={editUrl}
            onChange={(e) => { setEditUrl(e.target.value); setEditErr(''); }}
          />
          <button type="submit" className="btn btn-blue" style={{ width: 'auto' }}>Open editor</button>
        </div>
        {editErr && <p id="guide_edit_err" className="err" role="alert">{editErr}</p>}
      </form>

      <details className="adv-group" style={{ marginTop: '1rem' }}>
        <summary>Self-hosting notes</summary>
        <div className="adv-group-body">
          <p style={{ margin: 0 }}>This addon is running at <code>{origin}</code>. Stremio requires HTTPS for remote addons, so deploy behind a TLS proxy (Nginx, Caddy, Render, Railway, or Fly.io).</p>
        </div>
      </details>
    </div>
  );
}

