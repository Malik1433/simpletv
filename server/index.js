import express from 'express';
import cors from 'cors';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { decodeConfig, isUsable } from './config.js';
import { getStreams } from './addon.js';
import { getProvider, NotReadyError } from './debrid.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_DIST = path.resolve(__dirname, '../web/dist');
const PORT = Number(process.env.PORT) || 7000;

const pkg = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../package.json'), 'utf8'));

function manifest(configured) {
  return {
    id: 'community.simpletv',
    version: pkg.version,
    name: 'SimpleTV',
    description: 'Movies & series from public torrent indexes, streamed through your debrid service (Real-Debrid, AllDebrid, Premiumize, TorBox, Debrid-Link).',
    logo: `${process.env.PUBLIC_URL || ''}/logo.svg`,
    resources: ['stream'],
    types: ['movie', 'series'],
    idPrefixes: ['tt'],
    catalogs: [],
    behaviorHints: { configurable: true, configurationRequired: !configured },
  };
}

const app = express();
app.use(cors());
app.set('trust proxy', true);

const baseUrl = (req) => process.env.PUBLIC_URL || `${req.protocol}://${req.get('host')}`;

app.get('/health', (_req, res) => res.json({ ok: true }));

app.get('/manifest.json', (req, res) => {
  const m = manifest(false);
  m.logo = `${baseUrl(req)}/logo.svg`;
  res.json(m);
});

app.get('/:config/manifest.json', (req, res) => {
  const cfg = decodeConfig(req.params.config);
  const m = manifest(isUsable(cfg));
  m.logo = `${baseUrl(req)}/logo.svg`;
  res.json(m);
});

const resolveCache = new Map(); // cacheKey -> { url, exp }
const resolveInFlight = new Map();
const RESOLVE_TTL = 10 * 60_000;

function getClientIp(req) {
  const raw = String(req.headers['cf-connecting-ip'] || req.headers['x-real-ip'] || req.ip || '').split(',')[0].trim();
  return raw.replace(/^::ffff:/, '');
}

app.get('/:config/stream/:type/:id.json', async (req, res) => {
  const cfg = decodeConfig(req.params.config);
  if (!isUsable(cfg)) return res.json({ streams: [] });
  const { type } = req.params;
  const id = decodeURIComponent(req.params.id);
  if (!['movie', 'series'].includes(type) || !/^tt\d+/.test(id)) return res.json({ streams: [] });
  try {
    const streams = await getStreams({ type, id, cfg, baseUrl: baseUrl(req) });
    res.set('cache-control', 'private, max-age=300');
    res.json({ streams });
  } catch (err) {
    console.error('[stream]', err);
    res.json({ streams: [] });
  }
});

async function resolveHandler(req, res) {
  const cfg = decodeConfig(req.params.config);
  const { hash, season, episode } = req.params;
  if (!isUsable(cfg) || !/^[a-f0-9]{40}$/i.test(hash)) return res.status(400).send('Bad request');
  const h = hash.toLowerCase();
  const clientIp = getClientIp(req);
  const cacheKey = `${cfg.provider}:${cfg.providerKey.slice(0, 6)}:${cfg.providerKey.slice(-4)}:${h}:${season || ''}:${episode || ''}:${clientIp}`;
  const sendRedirect = (url) => {
    res.set('cache-control', 'private, max-age=300');
    res.status(302).set('location', url).end();
  };
  const hit = resolveCache.get(cacheKey);
  if (hit && hit.exp > Date.now()) return sendRedirect(hit.url);

  try {
    let p = resolveInFlight.get(cacheKey);
    if (!p) {
      const provider = getProvider(cfg.provider, cfg.providerKey);
      p = provider
        .resolve(h, season ? { season, episode, clientIp } : { clientIp })
        .then((url) => {
          if (!url) throw new NotReadyError();
          if (resolveCache.size >= 5000) resolveCache.delete(resolveCache.keys().next().value);
          resolveCache.set(cacheKey, { url, exp: Date.now() + RESOLVE_TTL });
          return url;
        })
        .finally(() => resolveInFlight.delete(cacheKey));
      resolveInFlight.set(cacheKey, p);
    }
    const url = await p;
    sendRedirect(url);
  } catch (err) {
    if (err.code === 'NOT_READY') return res.status(503).type('text').send(err.message);
    console.error('[resolve]', err.message, err.data || '');
    res.status(err.status || 502).type('text').send(`Debrid error: ${err.message}`);
  }
}
app.get('/resolve/:config/:hash', resolveHandler);
app.get('/resolve/:config/:hash/:season/:episode', resolveHandler);

// Configure UI (React build). /configure and /:config/configure both open it;
// the client reads an existing config from the URL to pre-fill the form.
if (fs.existsSync(WEB_DIST)) {
  app.use(express.static(WEB_DIST, { index: false }));
  const sendIndex = (_req, res) => res.sendFile(path.join(WEB_DIST, 'index.html'));
  app.get('/', sendIndex);
  app.get('/configure', sendIndex);
  app.get('/:config/configure', sendIndex);
} else {
  app.get('/', (_req, res) => res.type('text').send('Run `npm run build` to build the configure UI.'));
}

// Listen only when run directly (`node server/index.js`), so tests can import the app.
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  app.listen(PORT, () => console.log(`SimpleTV addon listening on http://localhost:${PORT}`));
}

export { app };
