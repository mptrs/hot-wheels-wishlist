// Fetches the yearly Hot Wheels lists from the Hot Wheels Wiki (Fandom)
// and writes data/catalog-<year>.json. No dependencies:
//   node scripts/update-catalog.mjs [year ...]
// A year whose list looks broken (vandalised page, changed layout) is not written; the old file stays.
import { readFile, writeFile, mkdir, rename } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const API = 'https://hotwheels.fandom.com/api.php';
const UA = { 'User-Agent': 'hot-wheels-wishlist catalog updater' };
const IMAGE_HOST = 'https://static.wikia.nocookie.net/';

const TAGS = {
  NM: 'New model', TH: 'Treasure Hunt', STH: 'Super Treasure Hunt',
  WM: 'Walmart exclusive', TG: 'Target exclusive', KR: 'Kroger exclusive',
  DG: 'Dollar General exclusive', DT: 'Dollar Tree exclusive', NIM: 'Not in mainline packaging'
};

const linkLabels = s => s.replace(/\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, '$1');
const plain = s => linkLabels(s)
  .replace(/<[^>]+>/g, '')
  .replace(/\{\{[^}]*\}\}/g, '')
  .replace(/'{2,}/g, '') // wiki bold and italics; a single ' belongs to the name ('16 Lamborghini)
  .replace(/&nbsp;/g, ' ')
  .replace(/&amp;/g, '&')
  .replace(/\s+/g, ' ')
  .trim();

// Rows without a toy number yet (announced cars) are left out: the toy number is what the lists refer to.
export function parseCars(wikitext) {
  const text = wikitext.replace(/<!--[\s\S]*?-->/g, '');
  // Older pages write the table start as '{|class=' without a space.
  const start = text.search(/\{\|\s*class="sortable wikitable"/);
  if (start < 0) throw new Error('no car table found');
  const end = text.indexOf('\n|}', start);
  const rows = text.slice(start, end < 0 ? undefined : end).split(/\n\|-[^\n]*(?=\n)/).slice(1);

  const cars = [];
  const seen = new Set();
  let skipped = 0;
  for (const row of rows) {
    // A cell starts with '|' and may run on over the next lines.
    const cells = [];
    for (const line of row.split('\n')) {
      if (line.startsWith('|')) cells.push(line.slice(1));
      else if (cells.length) cells[cells.length - 1] += '\n' + line;
    }
    if (cells.length < 6) continue;
    const [toy, num, nameCell, seriesCell, sn, photoCell] = cells;
    const id = plain(toy);
    if (!/^[A-Z0-9]+$/i.test(id) || seen.has(id)) { skipped++; continue; }
    seen.add(id);
    const series = seriesCell.replace(/^\s*bgcolor="[^"]*"\s*\|/, '');
    const tags = [...series.matchAll(/\{\{(\w+)/g)].map(m => m[1]).filter(t => TAGS[t]);
    const type = tags.includes('STH') || /Super Treasure Hunt/i.test(series) ? 'STH'
      : tags.includes('TH') || /Treasure Hunt/i.test(series) ? 'TH' : '';
    const file = photoCell.match(/\[\[(?:File|Image):([^|\]]+)/i)?.[1].trim();
    cars.push({
      id,
      num: plain(num),
      name: plain(nameCell),
      series: plain(linkLabels(series).split(/<br\s*\/?\s*>/i)[0]),
      sn: plain(sn),
      type,
      tags: tags.filter(t => t !== 'TH' && t !== 'STH').map(t => TAGS[t]),
      file: file && !/Image Not Available/i.test(file) ? file : null,
      wiki: nameCell.match(/\[\[([^\]|]+)/)?.[1].trim() || null
    });
  }
  return { cars, skipped };
}

// Reasons not to trust a freshly fetched list, compared with the one we have.
export function problems(cars, old = []) {
  const out = [];
  if (!cars.length) return ['no cars'];
  const bad = cars.filter(c => !/^\d{3}$/.test(c.num) || !c.name).length;
  if (bad > cars.length * 0.02) out.push(`${bad} cars without a proper number or name`);
  if (cars.length < old.length * 0.9) out.push(`only ${cars.length} cars, was ${old.length}`);
  const chase = list => list.filter(c => c.type).length;
  if (chase(cars) < chase(old) * 0.7) out.push(`only ${chase(cars)} TH/STH, was ${chase(old)}`);
  return out;
}

async function getJSON(params) {
  const url = API + '?' + new URLSearchParams({ format: 'json', ...params });
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(url, { headers: UA, signal: AbortSignal.timeout(20000) });
      if (!res.ok) throw new Error(`${res.status} for ${url}`);
      const data = await res.json();
      if (data.error) throw new Error(`wiki: ${data.error.info}`);
      return data;
    } catch (e) {
      if (attempt >= 4) throw e;
      await new Promise(r => setTimeout(r, 1000 * 2 ** attempt));
    }
  }
}

// Resolve photo files to direct thumbnail URLs, 50 at a time.
async function thumbnails(files) {
  const thumbs = {};
  for (let i = 0; i < files.length; i += 50) {
    const data = await getJSON({
      action: 'query', prop: 'imageinfo', iiprop: 'url', iiurlwidth: '320',
      titles: files.slice(i, i + 50).map(f => 'File:' + f).join('|')
    });
    const found = {};
    for (const p of Object.values(data.query.pages)) {
      const info = p.imageinfo?.[0];
      const url = info?.thumburl || info?.url;
      if (url?.startsWith(IMAGE_HOST)) thumbs[p.title.replace(/^File:/, '')] = found[p.title] = url;
    }
    // Several spellings can lead to the same file.
    for (const n of data.query.normalized || []) {
      if (found[n.to]) thumbs[n.from.replace(/^File:/, '')] = found[n.to];
    }
  }
  return thumbs;
}

async function update(year) {
  const page = `List_of_${year}_Hot_Wheels`;
  const path = `data/catalog-${year}.json`;
  const { cars, skipped } = parseCars((await getJSON({ action: 'parse', page, prop: 'wikitext' })).parse.wikitext['*']);
  let old = [];
  try { old = JSON.parse(await readFile(path, 'utf8')).cars; }
  catch (e) { if (e.code !== 'ENOENT') throw e; }
  const wrong = problems(cars, old);
  if (wrong.length) throw new Error(wrong.join('; '));

  const thumbs = await thumbnails([...new Set(cars.map(c => c.file).filter(Boolean))]);
  for (const c of cars) {
    c.image = (c.file && (thumbs[c.file] || thumbs[c.file.replace(/_/g, ' ')])) || null;
    delete c.file;
  }

  await mkdir('data', { recursive: true });
  // Via a temporary file, so a crash halfway never leaves a broken catalog.
  await writeFile(path + '.tmp', JSON.stringify({
    year, source: `https://hotwheels.fandom.com/wiki/${page}`, fetchedAt: new Date().toISOString(), cars
  }, null, 1) + '\n');
  await rename(path + '.tmp', path);

  const n = f => cars.filter(f).length;
  console.log(`${path}: ${cars.length} cars (${n(c => c.type === 'TH')} TH, ${n(c => c.type === 'STH')} STH), ${n(c => c.image)} with photo${skipped ? `, ${skipped} without toy number skipped` : ''}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const years = process.argv.slice(2);
  if (!years.length) years.push('2026');
  for (const y of years) {
    try {
      if (!/^20\d\d$/.test(y)) throw new Error('not a year');
      await update(Number(y));
    } catch (e) {
      console.error(`${y}: not updated: ${e.message}`);
      process.exitCode = 1; // the other years still go ahead
    }
  }
}
