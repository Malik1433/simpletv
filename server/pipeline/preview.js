// Live preview for the configure page: render the user's templates against
// two made-up streams. No keys, no network.
import { enrich } from './enrich.js';
import { formatStream } from './format.js';

const GB = 1024 ** 3;
const SAMPLES = [
  { infoHash: 'a'.repeat(40), title: 'Pushpa.2.The.Rule.2024.2160p.WEB-DL.DV.HDR10+.HEVC.DDP5.1.Hindi.ORG-GRP.mkv', size: 14.2 * GB, seeders: 0, source: 'TorBox', cached: true },
  { infoHash: 'b'.repeat(40), title: 'Dune.Part.Two.2024.1080p.BluRay.x264.Dual.Audio.Hindi.English.AAC.5.1-XYZ.mkv', size: 3.1 * GB, seeders: 87, source: 'TPB', cached: false },
];

export function renderPreview({ nameTemplate = '', titleTemplate = '', provider = 'TB' } = {}) {
  const cachedMap = new Map(SAMPLES.map((s) => [s.infoHash, s.cached]));
  const streams = enrich(SAMPLES.map(({ cached: _c, ...s }) => s), { cachedMap, originCountry: 'India' });
  return streams.map((t) => {
    const s = formatStream(t, { baseUrl: '', encodedConfig: 'preview', providerShort: provider, nameTemplate: String(nameTemplate).slice(0, 300), titleTemplate: String(titleTemplate).slice(0, 600) });
    return { name: s.name, title: s.title };
  });
}
