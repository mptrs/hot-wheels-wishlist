// Fetches the yearly Hot Wheels list from the Hot Wheels Wiki (Fandom)
// and writes data/catalog-<year>.json. No dependencies: node scripts/update-catalog.mjs [year]
import { writeFile, mkdir } from 'node:fs/promises';

const year = process.argv[2] || '2026';
const API = 'https://hotwheels.fandom.com/api.php';
const page = `List_of_${year}_Hot_Wheels`;
const UA = { 'User-Agent': 'hot-wheels-wishlist catalog updater' };

const TAGS = {
  NM: 'New model', TH: 'Treasure Hunt', STH: 'Super Treasure Hunt',
  WM: 'Walmart exclusive', TG: 'Target exclusive', KR: 'Kroger exclusive',
  DG: 'Dollar General exclusive', DT: 'Dollar Tree exclusive', NIM: 'Not in mainline packaging'
};

const stripLinks = s => s
  .replace(/\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, '$1')
  .replace(/<[^>]+>/g, '')
  .replace(/\{\{[^}]*\}\}/g, '')
  .replace(/\s+/g, ' ')
  .trim();

async function getJSON(params) {
  const url = API + '?' + new URLSearchParams({ format: 'json', ...params });
  const res = await fetch(url, { headers: UA });
  if (!res.ok) throw new Error(`${res.status} for ${url}`);
  return res.json();
}

const wikitext = (await getJSON({ action: 'parse', page, prop: 'wikitext' })).parse.wikitext['*'];
// Older pages write the table start as '{|class=' without a space.
const start = wikitext.search(/\{\|\s*class="sortable wikitable"/);
if (start < 0) throw new Error(`No car table found on ${page}`);
const table = wikitext.slice(start, wikitext.indexOf('\n|}', start));
const rows = table.split(/\n\|-\s*\n/).slice(2); // skip table header + column header

const cars = [];
for (const row of rows) {
  const cells = row.split('\n').filter(l => l.startsWith('|')).map(l => l.slice(1));
  if (cells.length < 6) continue;
  const [toy, num, nameCell, seriesCell, sn, photoCell] = cells;
  const seriesBody = seriesCell.replace(/^\s*bgcolor="[^"]*"\s*\|/, '');
  const tags = [...seriesBody.matchAll(/\{\{(\w+)/g)].map(m => m[1]).filter(t => TAGS[t]);
  const type = tags.includes('STH') || /Super Treasure Hunt/i.test(seriesBody) ? 'STH'
    : tags.includes('TH') || /Treasure Hunt/i.test(seriesBody) ? 'TH' : '';
  const file = (photoCell.match(/\[\[File:([^|\]]+)/) || [])[1]?.trim();
  cars.push({
    id: toy.trim(),
    num: num.trim(),
    name: stripLinks(nameCell),
    series: stripLinks(seriesBody.split('<br>')[0]),
    sn: sn.trim(),
    type,
    tags: tags.filter(t => t !== 'TH' && t !== 'STH').map(t => TAGS[t]),
    file: file && !/Image Not Available/i.test(file) ? file : null,
    wiki: (nameCell.match(/\[\[([^\]|]+)/) || [])[1]?.trim() || null
  });
}

// Resolve photo files to direct thumbnail URLs, 50 at a time.
const files = [...new Set(cars.map(c => c.file).filter(Boolean))];
const thumbs = {};
for (let i = 0; i < files.length; i += 50) {
  const batch = files.slice(i, i + 50);
  const data = await getJSON({
    action: 'query', prop: 'imageinfo', iiprop: 'url', iiurlwidth: '320',
    titles: batch.map(f => 'File:' + f).join('|')
  });
  const norm = Object.fromEntries((data.query.normalized || []).map(n => [n.to, n.from]));
  for (const p of Object.values(data.query.pages)) {
    const info = p.imageinfo?.[0];
    if (!info) continue;
    const original = (norm[p.title] || p.title).replace(/^File:/, '');
    thumbs[original] = info.thumburl || info.url;
    thumbs[p.title.replace(/^File:/, '')] = info.thumburl || info.url;
  }
}

for (const c of cars) {
  c.image = c.file ? (thumbs[c.file] || thumbs[c.file.replace(/_/g, ' ')] || null) : null;
  delete c.file;
}

await mkdir('data', { recursive: true });
await writeFile(`data/catalog-${year}.json`, JSON.stringify({
  year: Number(year),
  source: `https://hotwheels.fandom.com/wiki/${page}`,
  fetchedAt: new Date().toISOString(),
  cars
}, null, 1) + '\n');

const th = cars.filter(c => c.type === 'TH').length, sth = cars.filter(c => c.type === 'STH').length;
console.log(`${cars.length} cars (${th} TH, ${sth} STH), ${cars.filter(c => c.image).length} with photo -> data/catalog-${year}.json`);
