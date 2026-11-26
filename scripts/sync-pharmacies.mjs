import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const API_URL = 'https://api.minfarm.by/department-v2/';
const OUT_PATH = join(root, 'src/data/pharmacies.js');

function cleanString(value) {
  return typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '';
}

function formatAddress(addr) {
  const ru = addr?.ru || {};
  const parts = [cleanString(ru.city), cleanString(ru.street), cleanString(ru.housenumber)].filter(Boolean);
  return parts.join(', ');
}

function mainPhone(phones) {
  if (!Array.isArray(phones)) return '';
  const preferred = phones.find(p => p?.is_main && cleanString(p.phone)) || phones.find(p => cleanString(p?.phone));
  return cleanString(preferred?.phone);
}

function shortDistrictName(district) {
  return cleanString(district)
    .replace(/\s*район$/i, '')
    .replace(/^г\.\s*/i, 'г. ');
}

export function transformDepartments(raw) {
  const list = Array.isArray(raw) ? raw : [];
  const pharmacies = [];
  const districtMap = new Map();

  for (const item of list) {
    if (item?.closed) continue;
    const m = item?.main || {};
    const lat = Number.parseFloat(m.lat);
    const lon = Number.parseFloat(m.lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;

    const district = cleanString(m.district) || 'Минская область';
    const type = cleanString(m.type) || 'Аптека';
    const isCenter = type === 'ЦРА' || type === 'ЦМА' || type === 'ЦГА';
    const city = cleanString(item?.address?.ru?.city);

    const record = {
      id: cleanString(m.sync_code) || String(m.code ?? item._id),
      code: Number(m.code) || 0,
      type,
      isCenter,
      name: cleanString(m.name),
      district,
      districtShort: shortDistrictName(district),
      city,
      address: formatAddress(item.address),
      postal: m.postalcode ? String(m.postalcode) : '',
      phone: mainPhone(item.phones),
      head: cleanString(item.headName),
      img: cleanString(item.img),
      lat: Number(lat.toFixed(6)),
      lon: Number(lon.toFixed(6)),
      production: Boolean(item.production),
      roundTheClock: Boolean(item.round_the_clock),
      temporaryClosed: Boolean(item.temporary_closed),
      minsk: Boolean(item.minsk),
    };
    pharmacies.push(record);

    let bucket = districtMap.get(district);
    if (!bucket) {
      bucket = {
        id: district,
        name: district,
        shortName: shortDistrictName(district),
        count: 0,
        productionCount: 0,
        centerCount: 0,
        sumLat: 0,
        sumLon: 0,
        minLat: lat,
        maxLat: lat,
        minLon: lon,
        maxLon: lon,
        cities: new Set(),
        centerLat: null,
        centerLon: null,
      };
      districtMap.set(district, bucket);
    }
    bucket.count += 1;
    if (record.production) bucket.productionCount += 1;
    if (record.isCenter) {
      bucket.centerCount += 1;
      if (bucket.centerLat === null) {
        bucket.centerLat = lat;
        bucket.centerLon = lon;
      }
    }
    bucket.sumLat += lat;
    bucket.sumLon += lon;
    bucket.minLat = Math.min(bucket.minLat, lat);
    bucket.maxLat = Math.max(bucket.maxLat, lat);
    bucket.minLon = Math.min(bucket.minLon, lon);
    bucket.maxLon = Math.max(bucket.maxLon, lon);
    if (city) bucket.cities.add(city);
  }

  pharmacies.sort((a, b) => a.district.localeCompare(b.district, 'ru') || a.code - b.code);

  const districts = [...districtMap.values()]
    .map(b => ({
      id: b.id,
      name: b.name,
      shortName: b.shortName,
      count: b.count,
      productionCount: b.productionCount,
      centerCount: b.centerCount,
      lat: Number((b.centerLat ?? (b.sumLat / b.count)).toFixed(6)),
      lon: Number((b.centerLon ?? (b.sumLon / b.count)).toFixed(6)),
      bounds: {
        minLat: Number(b.minLat.toFixed(6)),
        maxLat: Number(b.maxLat.toFixed(6)),
        minLon: Number(b.minLon.toFixed(6)),
        maxLon: Number(b.maxLon.toFixed(6)),
      },
      cities: [...b.cities].slice(0, 6),
    }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'ru'));

  const bounds = {
    minLat: Number(Math.min(...pharmacies.map(p => p.lat)).toFixed(6)),
    maxLat: Number(Math.max(...pharmacies.map(p => p.lat)).toFixed(6)),
    minLon: Number(Math.min(...pharmacies.map(p => p.lon)).toFixed(6)),
    maxLon: Number(Math.max(...pharmacies.map(p => p.lon)).toFixed(6)),
  };

  return {
    generatedAt: new Date().toISOString().slice(0, 10),
    stats: {
      total: pharmacies.length,
      districts: districts.length,
      production: pharmacies.filter(p => p.production).length,
      centers: pharmacies.filter(p => p.isCenter).length,
      roundTheClock: pharmacies.filter(p => p.roundTheClock).length,
    },
    bounds,
    districts,
    pharmacies,
  };
}

async function run() {
  const fromFileArg = process.argv.find(a => a.startsWith('--from='));
  let raw;
  if (fromFileArg) {
    const filePath = fromFileArg.slice('--from='.length);
    raw = JSON.parse(await readFile(filePath, 'utf8'));
  } else {
    const response = await fetch(API_URL, { signal: AbortSignal.timeout(30_000) });
    if (!response.ok) throw new Error('HTTP ' + response.status);
    raw = await response.json();
  }

  const dataset = transformDepartments(raw);
  const content =
    '// Auto-generated snapshot from https://api.minfarm.by/department-v2/ (without schedules)\n' +
    `// Generated: ${dataset.generatedAt} · ${dataset.stats.total} pharmacies in ${dataset.stats.districts} districts\n` +
    'export const PHARMACY_DATA = ' + JSON.stringify(dataset) + ';\n';

  await mkdir(dirname(OUT_PATH), { recursive: true });
  await writeFile(OUT_PATH, content, 'utf8');
  console.log(`Saved ${dataset.stats.total} pharmacies across ${dataset.stats.districts} districts to ${OUT_PATH}`);
}

run();
