/* ===== Weather Log — app logic ===== */

const LOCATIONS = {
  sc: { key: 'sc', name: 'State College', region: 'Pennsylvania', lat: 40.7934, lon: -77.8600, tz: 'America/New_York' },
  dc: { key: 'dc', name: 'Washington', region: 'District of Columbia', lat: 38.9072, lon: -77.0369, tz: 'America/New_York' },
  ny: { key: 'ny', name: 'New York', region: 'New York', lat: 40.7128, lon: -74.0060, tz: 'America/New_York' },
  austin: { key: 'austin', name: 'Austin', region: 'Texas', lat: 30.2672, lon: -97.7431, tz: 'America/Chicago' },
  hopatcong: { key: 'hopatcong', name: 'Lake Hopatcong', region: 'New Jersey', lat: 40.9601, lon: -74.6501, tz: 'America/New_York' },
  seattle: { key: 'seattle', name: 'Seattle', region: 'Washington', lat: 47.6062, lon: -122.3321, tz: 'America/Los_Angeles' },
};

const state = { active: 'sc', data: {}, charts: {} };

/* ---------- astronomy: moon phase + rise/set (Meeus low-precision formulas) ---------- */
const rad = Math.PI / 180;
const dayMs = 86400000, J1970 = 2440588, J2000 = 2451545;
const toDays = (date) => (date.valueOf() / dayMs - 0.5 + J1970) - J2000;
const e = rad * 23.4397;
const rightAscension = (l, b) => Math.atan2(Math.sin(l) * Math.cos(e) - Math.tan(b) * Math.sin(e), Math.cos(l));
const declination = (l, b) => Math.asin(Math.sin(b) * Math.cos(e) + Math.cos(b) * Math.sin(e) * Math.sin(l));
const solarMeanAnomaly = (d) => rad * (357.5291 + 0.98560028 * d);
const eclipticLongitude = (M) => M + rad * (1.9148 * Math.sin(M) + 0.02 * Math.sin(2 * M) + 0.0003 * Math.sin(3 * M)) + rad * 102.9372 + Math.PI;
function sunCoords(d) { const M = solarMeanAnomaly(d), L = eclipticLongitude(M); return { dec: declination(L, 0), ra: rightAscension(L, 0) }; }
function moonCoords(d) {
  const L = rad * (218.316 + 13.176396 * d);
  const M = rad * (134.963 + 13.064993 * d);
  const F = rad * (93.272 + 13.229350 * d);
  const l = L + rad * 6.289 * Math.sin(M);
  const b = rad * 5.128 * Math.sin(F);
  const dt = 385001 - 20905 * Math.cos(M);
  return { ra: rightAscension(l, b), dec: declination(l, b), dist: dt };
}
function getMoonIllumination(date) {
  const d = toDays(date), s = sunCoords(d), m = moonCoords(d), sdist = 149598000;
  const phi = Math.acos(Math.sin(s.dec) * Math.sin(m.dec) + Math.cos(s.dec) * Math.cos(m.dec) * Math.cos(s.ra - m.ra));
  const inc = Math.atan2(sdist * Math.sin(phi), m.dist - sdist * Math.cos(phi));
  const angle = Math.atan2(Math.cos(s.dec) * Math.sin(s.ra - m.ra), Math.sin(s.dec) * Math.cos(m.dec) - Math.cos(s.dec) * Math.sin(m.dec) * Math.cos(s.ra - m.ra));
  return { fraction: (1 + Math.cos(inc)) / 2, phase: 0.5 + 0.5 * inc * (angle < 0 ? -1 : 1) / Math.PI };
}
function siderealTime(d, lw) { return rad * (280.16 + 360.9856235 * d) - lw; }
function altitude(H, phi, dec) { return Math.asin(Math.sin(phi) * Math.sin(dec) + Math.cos(phi) * Math.cos(dec) * Math.cos(H)); }
function astroRefraction(h) { if (h < 0) h = 0; return 0.0002967 / Math.tan(h + 0.00312536 / (h + 0.08901179)); }
function moonAltitude(date, lat, lng) {
  const lw = rad * -lng, phi = rad * lat, d = toDays(date), c = moonCoords(d);
  const H = siderealTime(d, lw) - c.ra;
  return altitude(H, phi, c.dec) + astroRefraction(altitude(H, phi, c.dec));
}
const hoursLater = (date, h) => new Date(date.getTime() + h * 3600000);
function tzOffsetMs(date, tz) {
  const dtf = new Intl.DateTimeFormat('en-US', { timeZone: tz, hour12: false, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const p = dtf.formatToParts(date).reduce((acc, x) => { acc[x.type] = x.value; return acc; }, {});
  const hh = p.hour === '24' ? 0 : Number(p.hour);
  const asUTC = Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), hh, Number(p.minute), Number(p.second));
  return asUTC - date.getTime();
}
function zonedMidnight(date, tz) {
  const dtf = new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' });
  const p = dtf.formatToParts(date).reduce((acc, x) => { acc[x.type] = x.value; return acc; }, {});
  const guess = new Date(Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), 0, 0, 0));
  return new Date(guess.getTime() - tzOffsetMs(guess, tz));
}
function getMoonTimes(date, lat, lng, tz) {
  const t = zonedMidnight(date, tz);
  const hc = 0.133 * rad;
  let h0 = moonAltitude(t, lat, lng) - hc, rise, set;
  for (let i = 1; i <= 24; i += 2) {
    const h1 = moonAltitude(hoursLater(t, i), lat, lng) - hc;
    const h2 = moonAltitude(hoursLater(t, i + 1), lat, lng) - hc;
    const a = (h0 + h2) / 2 - h1, b = (h2 - h0) / 2;
    const xe = -b / (2 * a), ye = (a * xe + b) * xe + h1;
    const d = b * b - 4 * a * h1;
    let roots = 0, x1, x2;
    if (d >= 0) {
      const dx = Math.sqrt(d) / (Math.abs(a) * 2);
      x1 = xe - dx; x2 = xe + dx;
      if (Math.abs(x1) <= 1) roots++;
      if (Math.abs(x2) <= 1) roots++;
      if (x1 < -1) x1 = x2;
    }
    if (roots === 1) { if (h0 < 0) rise = i + x1; else set = i + x1; }
    else if (roots === 2) { rise = i + (ye < 0 ? x2 : x1); set = i + (ye < 0 ? x1 : x2); }
    if (rise !== undefined && set !== undefined) break;
    h0 = h2;
  }
  const out = {};
  if (rise !== undefined) out.rise = hoursLater(t, rise);
  if (set !== undefined) out.set = hoursLater(t, set);
  return out;
}
function moonPhaseInfo(p) {
  if (p < 0.03 || p > 0.97) return { name: 'New moon' };
  if (p < 0.22) return { name: 'Waxing crescent' };
  if (p < 0.28) return { name: 'First quarter' };
  if (p < 0.47) return { name: 'Waxing gibbous' };
  if (p < 0.53) return { name: 'Full moon' };
  if (p < 0.72) return { name: 'Waning gibbous' };
  if (p < 0.78) return { name: 'Last quarter' };
  return { name: 'Waning crescent' };
}

/* ---------- small formatters ---------- */
const COMPASS = ['N','NNE','NE','ENE','E','ESE','SE','SSE','S','SSW','SW','WSW','W','WNW','NW','NNW'];
const compass = (deg) => COMPASS[Math.round(deg / 22.5) % 16];
// AQI color: smooth ramp through the category colors, with each category's color anchored
// at the middle of its range (Good 0-50, Moderate 51-100, USG 101-150, Unhealthy 151-200,
// Very unhealthy 201-300, Hazardous 301+).
const AQI_STOPS = [
  [0,   [96, 156, 92]],   // green
  [25,  [96, 156, 92]],
  [75,  [220, 196, 63]],  // yellow
  [125, [227, 138, 51]],  // orange
  [175, [193, 60, 45]],   // red
  [250, [128, 58, 138]],  // purple
  [300, [128, 58, 138]],
  [400, [88, 30, 110]],   // deeper purple: hazardous
];
function aqiToColor(v) {
  const t = Math.max(0, Math.min(400, v));
  let lo = AQI_STOPS[0], hi = AQI_STOPS[AQI_STOPS.length - 1];
  for (let i = 0; i < AQI_STOPS.length - 1; i++) {
    if (t >= AQI_STOPS[i][0] && t <= AQI_STOPS[i + 1][0]) { lo = AQI_STOPS[i]; hi = AQI_STOPS[i + 1]; break; }
  }
  const f = (t - lo[0]) / ((hi[0] - lo[0]) || 1);
  const rgb = lo[1].map((c, i) => Math.round(c + (hi[1][i] - c) * f));
  return `rgb(${rgb[0]},${rgb[1]},${rgb[2]})`;
}
function aqiInfo(v) {
  if (v == null) return { label: '\u2014', color: 'var(--muted)' };
  const color = aqiToColor(v);
  if (v <= 50) return { label: 'Good', color };
  if (v <= 100) return { label: 'Moderate', color };
  if (v <= 150) return { label: 'Unhealthy for sensitive groups', color };
  if (v <= 200) return { label: 'Unhealthy', color };
  if (v <= 300) return { label: 'Very unhealthy', color };
  return { label: 'Hazardous', color };
}
// Breakpoints follow common household-barometer convention: below ~29.8 inHg reads as
// unsettled/low, above ~30.2 as fair/high, in between as unremarkable/medium.
function pressureInfo(raw) {
  if (raw == null) return { label: '\u2014', color: 'var(--muted)' };
  // Open-Meteo reports sea-level pressure in hPa (~870-1085); no inHg option exists, so
  // convert here. Anything under 100 is already inHg.
  const inHg = raw > 100 ? raw / 33.8639 : raw;
  if (inHg < 29.50) return { label: 'Very low', color: '#2f62b0' };
  if (inHg < 29.80) return { label: 'Low', color: '#609c5c' };
  if (inHg <= 30.20) return { label: 'Medium', color: '#e38a33' };
  if (inHg <= 30.50) return { label: 'High', color: '#c13c2d' };
  return { label: 'Very high', color: '#803a8a' };
}
// Standard EPA/WHO UV Index categories.
function uvInfo(uv) {
  if (uv == null) return { label: '\u2014', color: 'var(--muted)' };
  if (uv <= 2) return { label: 'Low', color: 'var(--olive)' };
  if (uv <= 5) return { label: 'Moderate', color: '#c9932f' };
  if (uv <= 7) return { label: 'High', color: 'var(--rust)' };
  if (uv <= 10) return { label: 'Very high', color: '#a24fbf' };
  return { label: 'Extreme', color: '#7a1f2b' };
}
function localParts(date, tz) {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hour12: false }).formatToParts(date);
  const map = {}; parts.forEach((p) => { map[p.type] = p.value; });
  if (map.hour === '24') map.hour = '00';
  return map;
}
function localHourKey(date, tz) { const m = localParts(date, tz); return `${m.year}-${m.month}-${m.day}T${m.hour}:00`; }
function localDateKey(date, tz) { const m = localParts(date, tz); return `${m.year}-${m.month}-${m.day}`; }
function fmtHourLabel(iso) {
  const [datePart, timePart] = iso.split('T');
  const [, m, d] = datePart.split('-').map(Number);
  const [hh] = timePart.split(':').map(Number);
  const months = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
  const ampm = hh === 0 ? '12a' : hh < 12 ? `${hh}a` : hh === 12 ? '12p' : `${hh - 12}p`;
  return `${months[m - 1]} ${d} ${ampm}`;
}
// Finds the max and min — and which timestamp each occurred at — in one pass over a
// slice of a series, so a displayed extreme and its "when" always trace to the same
// underlying reading rather than being computed from two different sources.
function extremeWithTime(series, times, startIdx, count) {
  let maxV = null, maxI = null, minV = null, minI = null;
  const end = Math.min(startIdx + count, series.length);
  for (let i = startIdx; i < end; i++) {
    const v = series[i];
    if (v == null) continue;
    if (maxV == null || v > maxV) { maxV = v; maxI = i; }
    if (minV == null || v < minV) { minV = v; minI = i; }
  }
  return {
    high: maxV, highTime: maxI != null ? times[maxI] : null,
    low: minV, lowTime: minI != null ? times[minI] : null,
  };
}
function fmtClock(iso, tz) {
  const d = new Date(iso);
  const opts = { hour: 'numeric', minute: '2-digit' };
  if (tz) opts.timeZone = tz;
  return d.toLocaleTimeString('en-US', opts);
}
const round = (v, n = 0) => (v == null ? null : Math.round(v * 10 ** n) / 10 ** n);
const fmt = (v, suffix = '', digits = 0) => (v == null || Number.isNaN(v) ? '\u2014' : `${round(v, digits)}${suffix}`);

/* ---------- data fetching ---------- */
async function fetchJSON(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Request failed: ${res.status}`);
  return res.json();
}

async function loadLocation(loc) {
  const base = 'https://api.open-meteo.com/v1/forecast';
  const forecastURL = `${base}?latitude=${loc.lat}&longitude=${loc.lon}&timezone=auto`
    + `&temperature_unit=fahrenheit&wind_speed_unit=mph&precipitation_unit=inch&pressure_unit=inHg`
    + `&models=gfs_seamless`
    + `&past_days=2&forecast_days=5`
    + `&hourly=temperature_2m,apparent_temperature,dew_point_2m,relative_humidity_2m,precipitation_probability,precipitation,visibility,uv_index,wind_speed_10m,wind_direction_10m,wind_gusts_10m,pressure_msl,weather_code,is_day`
    + `&current=weather_code,is_day,wind_speed_10m`
    + `&daily=temperature_2m_max,temperature_2m_min,precipitation_sum,uv_index_max,sunrise,sunset`;
  const aqURL = `https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${loc.lat}&longitude=${loc.lon}&timezone=auto&hourly=us_aqi`;

  const [forecast, air] = await Promise.all([
    fetchJSON(forecastURL),
    fetchJSON(aqURL).catch(() => null),
  ]);

  const now = new Date();
  const nowKey = localHourKey(now, loc.tz);
  const todayKey = localDateKey(now, loc.tz);
  let nowIdx = forecast.hourly.time.indexOf(nowKey);
  if (nowIdx === -1) nowIdx = Math.max(0, forecast.hourly.time.findIndex((t) => t >= nowKey));
  const todayIdx = Math.max(0, forecast.daily.time.indexOf(todayKey));

  let aqiNow = null;
  if (air && air.hourly) {
    let idx = air.hourly.time.indexOf(nowKey);
    if (idx === -1) idx = Math.max(0, air.hourly.time.findIndex((t) => t >= nowKey));
    aqiNow = air.hourly.us_aqi ? air.hourly.us_aqi[idx] : null;
  }

  const moonIll = getMoonIllumination(now);
  const moonTimes = getMoonTimes(now, loc.lat, loc.lon, loc.tz);

  const result = { loc, forecast, nowIdx, todayIdx, aqiNow, moonIll, moonTimes, fetchedAt: now };
  return result;
}

// 30-year average high for today's calendar date (+/-2 days, to smooth day-to-day noise),
// from Open-Meteo's historical archive. That is 30 small requests, so it is only fetched
// for the location being viewed, and the average is cached in localStorage per location
// and calendar date (it cannot change within a day).
const NORMAL_YEARS = 30;
async function fetchClimateAverage(loc, now) {
  const y = now.getFullYear(), m = now.getMonth(), d = now.getDate();
  const cacheKey = `wl-normal${NORMAL_YEARS}:${loc.key}:${m + 1}-${d}`;
  try {
    const cached = parseFloat(localStorage.getItem(cacheKey));
    if (isFinite(cached)) return cached;
  } catch (_) { /* storage unavailable */ }
  const isoUTC = (yr, mo, day) => new Date(Date.UTC(yr, mo, day)).toISOString().slice(0, 10);
  const urls = Array.from({ length: NORMAL_YEARS }, (_, n) => {
    const yr = y - 1 - n;
    return `https://archive-api.open-meteo.com/v1/archive?latitude=${loc.lat}&longitude=${loc.lon}&start_date=${isoUTC(yr, m, d - 2)}&end_date=${isoUTC(yr, m, d + 2)}&daily=temperature_2m_max&temperature_unit=fahrenheit&timezone=auto`;
  });
  const results = await Promise.all(urls.map((u) => fetchJSON(u).catch(() => null)));
  const samples = [];
  results.forEach((r) => {
    if (r && r.daily && r.daily.temperature_2m_max) {
      r.daily.temperature_2m_max.forEach((v) => { if (v != null) samples.push(v); });
    }
  });
  // Require most years to have answered, so a rate-limited burst isn't cached as a bad average.
  if (samples.length < NORMAL_YEARS * 5 * 0.8) return null;
  const avg = samples.reduce((a, b) => a + b, 0) / samples.length;
  try { localStorage.setItem(cacheKey, String(avg)); } catch (_) { /* ignore */ }
  return avg;
}

// Called whenever a location is shown; fetches at most once per location per page load.
function ensureNormal(d) {
  if (d.normalDeviation !== undefined || d.normalPending) return;
  d.normalPending = true;
  fetchClimateAverage(d.loc, d.fetchedAt).then((avg) => {
    const todayHigh = d.forecast.daily.temperature_2m_max[d.todayIdx];
    d.normalDeviation = avg != null && todayHigh != null ? { avg, deviation: todayHigh - avg } : null;
  }).catch(() => { d.normalDeviation = null; }).then(() => {
    d.normalPending = false;
    if (state.data[state.active] === d) renderNormalDeviation(d.normalDeviation);
  });
}

/* ---------- rendering ---------- */
// A swing of at least this many degrees is required to confirm a genuine reversal —
// small enough to catch real peaks/troughs, large enough to ignore hour-to-hour wobble
// that isn't a real turning point (a classic "ZigZag" style filter).
const SWING_THRESHOLD = 2.0;
// How far back to search for a confirmed turning point on the "previous" side. The
// forward side has no fixed cutoff — see renderTrendRow — since capping it the same way
// left too little room to confirm a second (subsequent) turning point.
const TREND_LOOKBACK_HOURS = 24;

// Finds the next confirmed turning point walking forward (or backward) from startIdx.
// Tracks a running high and running low simultaneously; a peak is confirmed only once
// the series has fallen back from that running high by `threshold`, and only if that
// running high itself rose away from the running low first (so it's a genuine reversal,
// not a small dip on the way to an even bigger peak later). Same, mirrored, for troughs.
function findTurningPoint(series, times, startIdx, boundExclusive, threshold, backward) {
  const step = backward ? -1 : 1;
  const inRange = (i) => (backward ? i > boundExclusive : i < boundExclusive);
  const first = series[startIdx];
  if (first == null) return null;
  let runMax = first, runMaxIdx = startIdx;
  let runMin = first, runMinIdx = startIdx;
  let i = startIdx + step;
  while (inRange(i) && i >= 0 && i < series.length) {
    const v = series[i];
    if (v != null) {
      // Check confirmation against the CURRENT running extremes before updating them —
      // otherwise, the one point where a peak finally drops back by exactly `threshold`
      // can simultaneously be a new lower low, which would update runMinIdx to that same
      // point first and make the peak look "not later than the min," blocking its own
      // confirmation on a technicality.
      const maxIsLater = backward ? runMaxIdx < runMinIdx : runMaxIdx > runMinIdx;
      const minIsLater = backward ? runMinIdx < runMaxIdx : runMinIdx > runMaxIdx;
      if (maxIsLater && (runMax - v) >= threshold) {
        return { type: 'high', value: runMax, index: runMaxIdx, time: times[runMaxIdx] };
      }
      if (minIsLater && (v - runMin) >= threshold) {
        return { type: 'low', value: runMin, index: runMinIdx, time: times[runMinIdx] };
      }
      if (v > runMax) { runMax = v; runMaxIdx = i; }
      if (v < runMin) { runMin = v; runMinIdx = i; }
    }
    i += step;
  }
  return null;
}
// A plain, unconditional max/min scan between two indices — used only to locate exactly
// where a sandwiched region's actual peak/trough sits (see renderTrendRow), as opposed
// to findTurningPoint's threshold-gated search for a *confirmed* reversal.
function extremeInRange(series, times, startIdx, endIdx, type) {
  const lo = Math.min(startIdx, endIdx), hi = Math.max(startIdx, endIdx);
  let bestV = null, bestI = null;
  for (let i = lo; i <= hi; i++) {
    const v = series[i];
    if (v == null) continue;
    if (bestV == null || (type === 'high' ? v > bestV : v < bestV)) { bestV = v; bestI = i; }
  }
  return bestI != null ? { type, value: bestV, index: bestI, time: times[bestI] } : null;
}
// Walks forward repeatedly to collect up to `count` sequential turning points — e.g. the
// next one and the one after that.
function findNextTurningPoints(series, times, startIdx, boundExclusive, threshold, count) {
  const results = [];
  let idx = startIdx;
  while (results.length < count) {
    const tp = findTurningPoint(series, times, idx, boundExclusive, threshold, false);
    if (!tp) break;
    results.push(tp);
    idx = tp.index;
  }
  return results;
}

// Trend arrows for the status column — drawn with currentColor so they follow the
// column's text color. aria-label keeps the meaning the old "Trending up/down" text had
// for screen readers.
const TREND_ARROW_UP = '<svg class="trend-arrow" viewBox="0 0 24 24" role="img" aria-label="Trending up" fill="none" '
  + 'stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round">'
  + '<path d="M6 18L18 6M8 6h10v10"/></svg>';
const TREND_ARROW_DOWN = '<svg class="trend-arrow" viewBox="0 0 24 24" role="img" aria-label="Trending down" fill="none" '
  + 'stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round">'
  + '<path d="M6 6l12 12M8 18h10V8"/></svg>';

// ids: { prev, prevTime, current, status, target, targetTime, other, otherTime } — the DOM
// ids for one row (temperature or dew point). An object rather than positional args since
// there are now eight of them.
function renderTrendRow(ids, series, times, nowIdx, colorFn) {
  const currentEl = document.getElementById(ids.current);
  const statusEl = document.getElementById(ids.status);
  const targetEl = document.getElementById(ids.target);
  const targetTimeEl = document.getElementById(ids.targetTime);
  const otherEl = document.getElementById(ids.other);
  const otherTimeEl = document.getElementById(ids.otherTime);

  const currentVal = series[nowIdx];
  const prev = findTurningPoint(series, times, nowIdx, Math.max(0, nowIdx - TREND_LOOKBACK_HOURS), SWING_THRESHOLD, true);
  // Bounded only by available data, not by a fixed nowIdx+24h window: that window was
  // shared across BOTH the next and subsequent searches, so however much of it the first
  // (next) turning point used up, the second (subsequent) was left with the remainder —
  // which could be as little as an hour or two depending on where "now" falls in the
  // diurnal cycle, causing "Subsequent Extrema" to come back empty for no real reason.
  const nexts = findNextTurningPoints(series, times, nowIdx, series.length, SWING_THRESHOLD, 2);
  const next = nexts[0] || null;
  const subsequent = nexts[1] || null;

  let dir, target, targetIndex, other, otherIndex;
  if (!next) {
    dir = 'same'; target = currentVal; targetIndex = null; other = null; otherIndex = null;
  } else {
    dir = next.type === 'high' ? 'up' : 'down';
    target = next.value; targetIndex = next.index;
    other = subsequent ? subsequent.value : null;
    otherIndex = subsequent ? subsequent.index : null;
    // If prev and next are the SAME type (both lows, or both highs), a continuous curve
    // alternating high-low-high-low means the actual extreme of the opposite type sits
    // somewhere between them — it's tempting to assume "now" IS that extreme, but it
    // could be anywhere in that stretch, with the real peak/trough still hours away.
    // Locate it explicitly and use its position relative to "now" to decide correctly.
    if (prev && prev.type === next.type) {
      const atType = prev.type === 'low' ? 'high' : 'low';
      const regional = extremeInRange(series, times, prev.index, next.index, atType);
      if (regional && nowIdx < regional.index) {
        dir = atType === 'high' ? 'up' : 'down';
        target = regional.value; targetIndex = regional.index;
        other = next.value; otherIndex = next.index;
      }
      // nowIdx >= regional.index (at it or already past it): the defaults above,
      // heading toward `next`, already cover this correctly.
    }
  }

  currentEl.textContent = fmt(currentVal, '\u00b0');
  currentEl.style.color = currentVal == null ? '' : colorFn(currentVal);
  if (dir === 'up') statusEl.innerHTML = TREND_ARROW_UP;
  else if (dir === 'down') statusEl.innerHTML = TREND_ARROW_DOWN;
  else statusEl.textContent = 'Same';
  targetEl.textContent = fmt(target, '\u00b0');
  targetEl.style.color = target == null ? '' : colorFn(target);
  // Hours-from-now rather than a clock time — the array index gap IS the hour gap,
  // since these are hourly series, so no separate time math is needed.
  targetTimeEl.textContent = targetIndex != null ? `${targetIndex - nowIdx}hrs` : '';
  otherEl.textContent = fmt(other, '\u00b0');
  otherEl.style.color = other == null ? '' : colorFn(other);
  otherTimeEl.textContent = otherIndex != null ? `${otherIndex - nowIdx}hrs` : '';
}

// Index range of the previous calendar day in an hourly series. Open-Meteo returns local
// times (timezone=auto), so the date is just the first 10 characters of each timestamp.
// Yesterday is computed from today's date string (the day nowIdx falls on) by shifting it
// back one day in UTC arithmetic, which avoids any local-timezone drift.
function yesterdayRange(times, nowIdx) {
  const todayStr = times[nowIdx].slice(0, 10);
  const [y, m, d] = todayStr.split('-').map(Number);
  const yesterdayStr = new Date(Date.UTC(y, m - 1, d - 1)).toISOString().slice(0, 10);
  let start = -1, count = 0;
  for (let i = 0; i < times.length; i++) {
    if (times[i].slice(0, 10) === yesterdayStr) {
      if (start === -1) start = i;
      count++;
    }
  }
  return { start, count };
}

function setExtremaPair(highId, lowId, extreme, colorFn, unit = '\u00b0', decimals = 0) {
  const highEl = document.getElementById(highId);
  const lowEl = document.getElementById(lowId);
  highEl.textContent = fmt(extreme.high, unit, decimals);
  highEl.style.color = extreme.high == null ? '' : colorFn(extreme.high);
  lowEl.textContent = fmt(extreme.low, unit, decimals);
  lowEl.style.color = extreme.low == null ? '' : colorFn(extreme.low);
}

function renderNormalDeviation(dev) {
  const el = document.querySelector('[data-tile="normal"]');
  if (!el) return;
  const valEl = el.querySelector('.tile-value');
  if (!dev) { valEl.textContent = '\u2014'; valEl.style.color = ''; return; }
  const sign = dev.deviation > 0 ? '+' : '';
  valEl.textContent = `${sign}${round(dev.deviation, 1)}\u00b0`;
  // 0 sits at the gradient's midpoint (15-100 -> 57.5); -25 / +25 reach its two ends.
  const t = Math.max(-25, Math.min(25, dev.deviation)) / 25;
  valEl.style.color = tempToColor(57.5 + t * 42.5);
}

function setActiveTab(key) {
  state.active = key;
  document.querySelectorAll('.tab').forEach((t) => {
    const on = t.dataset.loc === key;
    t.classList.toggle('is-active', on);
    t.setAttribute('aria-selected', on ? 'true' : 'false');
    if (on && t.scrollIntoView) t.scrollIntoView({ block: 'nearest', inline: 'center', behavior: 'smooth' });
  });
  const d = state.data[key];
  if (d) render(d); else showLoading();
}

function showLoading() {
  document.getElementById('trend-current').textContent = '\u2026';
}

/* ---------- current-conditions icon (Synopsis column) ---------- */
// Icons are drawn in a 60x120 viewBox (twice as tall as wide, to fill the icon column)
// using a handful of small generator functions rather than hand-picked coordinates for
// every ray/star/drop, so the thirteen conditions stay visually consistent. Colors come
// from the app's own CSS vars, except rain/sleet drops, which reuse the same blue as
// the "Precip. %" chart legend swatch — same meaning, same color, in both places.
const RAIN_COLOR = '#4a90c2';

function rayBurst(cx, cy, innerR, baseLen, extraLen, color) {
  return [0, 45, 90, 135, 180, 225, 270, 315].map((deg) => {
    const rad = (deg * Math.PI) / 180;
    // extraLen is scaled by |sin| so vertical rays reach further than horizontal ones —
    // deliberately anisotropic, to fill the tall frame instead of just centering a
    // circular burst that leaves the top/bottom thirds empty.
    const outer = innerR + baseLen + extraLen * Math.abs(Math.sin(rad));
    const x1 = (cx + innerR * Math.cos(rad)).toFixed(1), y1 = (cy + innerR * Math.sin(rad)).toFixed(1);
    const x2 = (cx + outer * Math.cos(rad)).toFixed(1), y2 = (cy + outer * Math.sin(rad)).toFixed(1);
    return `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${color}" stroke-width="2.2" stroke-linecap="round"/>`;
  }).join('');
}
function sunGlyph(cx, cy, r, innerR, baseLen, extraLen, color) {
  return `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${color}" fill-opacity="0.14" stroke="${color}" stroke-width="2.2"/>`
    + rayBurst(cx, cy, innerR, baseLen, extraLen, color);
}
function moonGlyph(cx, cy, rOuter, rInner, color, opacity) {
  return `<path d="M${cx},${cy - rOuter} A${rOuter},${rOuter} 0 1,0 ${cx},${cy + rOuter} `
    + `A${rInner},${rInner} 0 1,1 ${cx},${cy - rOuter} Z" fill="${color}" fill-opacity="${opacity == null ? 0.18 : opacity}" stroke="${color}" stroke-width="2"/>`;
}
function starGlyph(cx, cy, arm, color) {
  return `<line x1="${cx - arm}" y1="${cy}" x2="${cx + arm}" y2="${cy}" stroke="${color}" stroke-width="1.4" stroke-linecap="round"/>`
    + `<line x1="${cx}" y1="${cy - arm}" x2="${cx}" y2="${cy + arm}" stroke="${color}" stroke-width="1.4" stroke-linecap="round"/>`;
}
// A 3-lobe, flat-bottomed cloud silhouette local to a 56x30 box; positioned per-icon via
// translate()+scale() below. stroke-width divides by scale so the drawn line stays a
// consistent ~2.2px regardless of how big or small the cloud is scaled to.
const CLOUD_PATH = 'M8,30 C2,30 0,25 0,20 C0,15 5,11 10,11 C11,11 12,11.2 13,11.6 '
  + 'C14,4 22,0 30,0 C39,0 46,4 48,12 C49,12 50,11.8 51,11.8 C55,12 56,17 56,22 C56,27 52,30 46,30 Z';
function cloudGlyph(x, y, scale, fillColor, fillOpacity, strokeColor) {
  return `<g transform="translate(${x},${y}) scale(${scale})">`
    + `<path d="${CLOUD_PATH}" fill="${fillColor}" fill-opacity="${fillOpacity}" stroke="${strokeColor}" stroke-width="${(2.2 / scale).toFixed(2)}"/></g>`;
}
function raindrop(cx, cy, len, color) {
  const dx = len * 0.32, dy = len * 0.95;
  const x1 = (cx - dx / 2).toFixed(1), y1 = (cy - dy / 2).toFixed(1);
  const x2 = (cx + dx / 2).toFixed(1), y2 = (cy + dy / 2).toFixed(1);
  return `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${color}" stroke-width="2.2" stroke-linecap="round"/>`;
}
function snowflake(cx, cy, r, color) {
  return [0, 60, 120].map((deg) => {
    const rad = (deg * Math.PI) / 180;
    const x1 = (cx - r * Math.cos(rad)).toFixed(1), y1 = (cy - r * Math.sin(rad)).toFixed(1);
    const x2 = (cx + r * Math.cos(rad)).toFixed(1), y2 = (cy + r * Math.sin(rad)).toFixed(1);
    return `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${color}" stroke-width="1.4" stroke-linecap="round"/>`;
  }).join('');
}
function hailDot(cx, cy, r, color) {
  return `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${color}"/>`;
}
function boltGlyph(cx, topY, height, color) {
  const w = height * 0.35;
  const pts = [
    [cx + w * 0.3, topY],
    [cx - w * 0.5, topY + height * 0.55],
    [cx + w * 0.1, topY + height * 0.55],
    [cx - w * 0.3, topY + height],
  ].map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
  return `<polyline points="${pts}" fill="none" stroke="${color}" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>`;
}
function windSwoosh(cx, y, w, color) {
  const x0 = (cx - w / 2).toFixed(1), x1 = (cx + w / 2).toFixed(1);
  return `<path d="M${x0},${y} Q${(cx - w * 0.15).toFixed(1)},${y - 8} ${(cx + w * 0.1).toFixed(1)},${y - 2} `
    + `T${x1},${y + 4}" fill="none" stroke="${color}" stroke-width="2.2" stroke-linecap="round"/>`;
}
function fogRow(cx, y, w, color) {
  const x0 = (cx - w / 2).toFixed(1), x1 = (cx + w / 2).toFixed(1);
  return `<line x1="${x0}" y1="${y}" x2="${x1}" y2="${y}" stroke="${color}" stroke-width="2.2" stroke-linecap="round"/>`;
}
function svgWrap(inner) {
  return `<svg viewBox="0 0 60 120" aria-hidden="true">${inner}</svg>`;
}

const CONDITION_ICONS = {
  // Full-height sunburst — no cloud to compete for space, so the rays themselves fill
  // the frame (see rayBurst's anisotropic scaling).
  clearDay: svgWrap(sunGlyph(30, 60, 12, 14, 6, 30, 'var(--rust)')),

  // Moon roughly centered, stars scattered through the open sky above and below it.
  clearNight: svgWrap(
    moonGlyph(30, 55, 16, 11, 'var(--slate)')
    + starGlyph(12, 15, 4, 'var(--muted)') + starGlyph(46, 18, 4, 'var(--muted)')
    + starGlyph(50, 55, 4, 'var(--muted)') + starGlyph(9, 58, 4, 'var(--muted)')
    + starGlyph(14, 102, 4, 'var(--muted)') + starGlyph(43, 107, 4, 'var(--muted)'),
  ),

  // Cloud drawn last with a solid paper fill so it occludes the lower rays/moon behind
  // it, same trick as the original 4-icon version.
  partlyCloudyDay: svgWrap(
    sunGlyph(30, 30, 10, 12, 5, 12, 'var(--rust)')
    + cloudGlyph(1, 58, 1.03, 'var(--paper)', 1, 'var(--ink-soft)'),
  ),
  partlyCloudyNight: svgWrap(
    moonGlyph(30, 30, 12, 8, 'var(--slate)')
    + starGlyph(10, 15, 3.5, 'var(--muted)') + starGlyph(50, 18, 3.5, 'var(--muted)')
    + cloudGlyph(1, 58, 1.03, 'var(--paper)', 1, 'var(--ink-soft)'),
  ),

  // No sun/moon at all — three overlapping cloud layers of different sizes/depths
  // instead, reading as a thick, unbroken bank of cloud rather than a single puff.
  overcast: svgWrap(
    cloudGlyph(6, 15, 0.8, 'var(--ink-soft)', 0.08, 'var(--ink-soft)')
    + cloudGlyph(0, 50, 1.05, 'var(--ink-soft)', 0.12, 'var(--ink-soft)')
    + cloudGlyph(8, 78, 0.6, 'var(--ink-soft)', 0.1, 'var(--ink-soft)'),
  ),

  // Cloud on top ~third, raindrops filling the remaining space in a 3x4 grid.
  rain: svgWrap(
    cloudGlyph(1, 8, 1.05, 'var(--ink-soft)', 0.1, 'var(--ink-soft)')
    + [[14, 50], [30, 50], [46, 50], [14, 68], [30, 68], [46, 68], [14, 86], [30, 86], [46, 86], [14, 104], [30, 104], [46, 104]]
      .map(([x, y]) => raindrop(x, y, 12, RAIN_COLOR)).join(''),
  ),

  // Denser cloud, a lightning bolt taking up most of the remaining height, with a
  // couple of raindrops for context rather than a full grid (the bolt is the focus).
  thunderstorm: svgWrap(
    cloudGlyph(1, 6, 1.05, 'var(--ink-soft)', 0.16, 'var(--ink-soft)')
    + boltGlyph(30, 42, 55, 'var(--rust)')
    + raindrop(14, 60, 10, RAIN_COLOR) + raindrop(46, 75, 10, RAIN_COLOR),
  ),

  // Same cloud-on-top layout as rain, but a 3x3 grid of snowflakes below.
  snow: svgWrap(
    cloudGlyph(1, 8, 1.05, 'var(--ink-soft)', 0.1, 'var(--ink-soft)')
    + [[15, 52], [30, 52], [45, 52], [15, 74], [30, 74], [45, 74], [15, 96], [30, 96], [45, 96]]
      .map(([x, y]) => snowflake(x, y, 6, 'var(--slate)')).join(''),
  ),

  // Same layout again, but each grid cell alternates rain / hail / snow so the mix
  // reads clearly rather than picking one stand-in symbol.
  sleet: svgWrap(
    cloudGlyph(1, 8, 1.05, 'var(--ink-soft)', 0.1, 'var(--ink-soft)')
    + raindrop(15, 52, 10, RAIN_COLOR) + hailDot(30, 52, 3.2, 'var(--slate)') + snowflake(45, 52, 5, 'var(--slate)')
    + snowflake(15, 76, 5, 'var(--slate)') + raindrop(30, 76, 10, RAIN_COLOR) + hailDot(45, 76, 3.2, 'var(--slate)')
    + hailDot(15, 100, 3.2, 'var(--slate)') + snowflake(30, 100, 5, 'var(--slate)') + raindrop(45, 100, 10, RAIN_COLOR),
  ),

  // Small sun/moon up top (wind is the point here, not the sky), three descending
  // gust-swoosh lines below, each a bit narrower than the last.
  windyDay: svgWrap(
    sunGlyph(30, 26, 9, 11, 4, 10, 'var(--rust)')
    + windSwoosh(30, 65, 50, 'var(--ink-soft)') + windSwoosh(30, 85, 42, 'var(--ink-soft)') + windSwoosh(30, 105, 34, 'var(--ink-soft)'),
  ),
  windyNight: svgWrap(
    moonGlyph(30, 26, 10, 7, 'var(--slate)')
    + windSwoosh(30, 65, 50, 'var(--ink-soft)') + windSwoosh(30, 85, 42, 'var(--ink-soft)') + windSwoosh(30, 105, 34, 'var(--ink-soft)'),
  ),

  // A faded, ray-less sun/moon glimpse (fog obscures it, so no burst) over five
  // varying-width fog bands filling the rest of the frame.
  fogDay: svgWrap(
    '<circle cx="30" cy="20" r="9" fill="var(--rust)" fill-opacity="0.22" stroke="var(--rust)" stroke-width="1.6" stroke-opacity="0.5"/>'
    + fogRow(30, 42, 46, 'var(--muted)') + fogRow(30, 60, 54, 'var(--muted)') + fogRow(30, 78, 40, 'var(--muted)')
    + fogRow(30, 96, 50, 'var(--muted)') + fogRow(30, 112, 36, 'var(--muted)'),
  ),
  fogNight: svgWrap(
    moonGlyph(30, 20, 9, 6, 'var(--slate)', 0.15)
    + fogRow(30, 42, 46, 'var(--muted)') + fogRow(30, 60, 54, 'var(--muted)') + fogRow(30, 78, 40, 'var(--muted)')
    + fogRow(30, 96, 50, 'var(--muted)') + fogRow(30, 112, 36, 'var(--muted)'),
  ),
};

// WMO weather codes (what Open-Meteo's weather_code actually returns) collapsed down
// to the handful of buckets our icon set distinguishes. Freezing drizzle/rain (56/57,
// 66/67) route to "sleet" rather than "rain" since icy precip is the wintry-mix case,
// not the plain-rain one.
const WEATHER_CODE_GROUP = {
  0: 'clear', 1: 'partlyCloudy', 2: 'partlyCloudy', 3: 'overcast',
  45: 'fog', 48: 'fog',
  51: 'rain', 53: 'rain', 55: 'rain',
  56: 'sleet', 57: 'sleet',
  61: 'rain', 63: 'rain', 65: 'rain',
  66: 'sleet', 67: 'sleet',
  71: 'snow', 73: 'snow', 75: 'snow', 77: 'snow',
  80: 'rain', 81: 'rain', 82: 'rain',
  85: 'snow', 86: 'snow',
  95: 'thunderstorm', 96: 'thunderstorm', 99: 'thunderstorm',
};
const WINDY_MPH = 20;

// Picks one of the thirteen icons from the weather code (which distinguishes rain vs.
// snow vs. fog vs. storm directly, unlike a cloud-cover percentage) crossed with
// day/night. Wind speed only comes into play when the sky is otherwise clear or
// partly cloudy — active precipitation, fog, or a storm always wins over "windy",
// since that's the more useful thing to show. Reads the live `current` nowcast (see
// the note in render() about why current/hourly are allowed to disagree); falls back
// to the hourly series at nowIdx if `current` didn't come back.
function pickConditionIcon(current, h, nowIdx) {
  let code, isDay, wind;
  if (current && current.weather_code != null) {
    code = current.weather_code; isDay = current.is_day !== 0; wind = current.wind_speed_10m;
  } else {
    code = h.weather_code ? h.weather_code[nowIdx] : 0;
    isDay = h.is_day ? h.is_day[nowIdx] !== 0 : true;
    wind = h.wind_speed_10m ? h.wind_speed_10m[nowIdx] : null;
  }
  const group = WEATHER_CODE_GROUP[code] || 'clear';
  if (group === 'clear' || group === 'partlyCloudy') {
    if (wind != null && wind >= WINDY_MPH) return isDay ? 'windyDay' : 'windyNight';
    return group === 'clear' ? (isDay ? 'clearDay' : 'clearNight') : (isDay ? 'partlyCloudyDay' : 'partlyCloudyNight');
  }
  if (group === 'fog') return isDay ? 'fogDay' : 'fogNight';
  return group; // overcast, rain, snow, sleet, thunderstorm all map 1:1
}

function renderConditionIcon(current, h, nowIdx) {
  const el = document.getElementById('condition-icon');
  if (!el) return;
  const key = pickConditionIcon(current, h, nowIdx);
  el.innerHTML = CONDITION_ICONS[key] || CONDITION_ICONS.clearDay;
}

function render(d) {
  const { loc, forecast, nowIdx, todayIdx, aqiNow, moonIll, moonTimes } = d;
  document.getElementById('updated').textContent = d.fetchedAt.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });

  const h = forecast.hourly;

  // The condition icons are currently not shown (their column was removed from the
  // Synopsis section). The definitions above are kept intact and this call quietly does
  // nothing without a #condition-icon element — add one back anywhere to bring them back.
  renderConditionIcon(forecast.current, h, nowIdx);

  // "Current temperature" should always match the chart's "now" point, so it comes from
  // the same GFS+HRRR series as the chart. (Displayed inside the Current Conditions +
  // Trend row itself, via renderTrendRow below, which reads it straight from the series.)

  // Trending: direction comes from the last two hours; the actual next-extreme value
  // comes from a real forward window scan — see renderTrendRow.
  renderTrendRow({
    current: 'trend-current', status: 'trend-status',
    target: 'trend-target', targetTime: 'trend-target-time', other: 'trend-other', otherTime: 'trend-other-time',
  }, h.temperature_2m, h.time, nowIdx, tempToColor);
  renderTrendRow({
    current: 'trend-dew-current', status: 'trend-dew-status',
    target: 'trend-dew-target', targetTime: 'trend-dew-target-time', other: 'trend-dew-other', otherTime: 'trend-dew-other-time',
  }, h.dew_point_2m, h.time, nowIdx, dewToColor);

  // Yesterday's Extrema (Synopsis column): the high and low over the previous calendar
  // day, not a rolling 24h window. past_days=2 guarantees that day is in the hourly arrays.
  // If it's missing for any reason, the cells fall back to an em dash.
  const yday = yesterdayRange(h.time, nowIdx);
  const yTemp = yday.start >= 0 ? extremeWithTime(h.temperature_2m, h.time, yday.start, yday.count) : { high: null, low: null };
  const yDew = yday.start >= 0 ? extremeWithTime(h.dew_point_2m, h.time, yday.start, yday.count) : { high: null, low: null };
  setExtremaPair('trend-prev-high', 'trend-prev-low', yTemp, tempToColor);
  setExtremaPair('trend-dew-prev-high', 'trend-dew-prev-low', yDew, dewToColor);

  // Current pressure category, used by the Pressure instrument tile below.
  const pressureVal = h.pressure_msl[nowIdx];
  const pressure = pressureInfo(pressureVal);

  const vis = h.visibility[nowIdx];
  const tiles = {
    feels: fmt(h.apparent_temperature[nowIdx], '\u00b0'),
    humidity: fmt(h.relative_humidity_2m[nowIdx], '%'),
    visibility: vis == null ? '\u2014' : fmt(vis / 1609.34, ' mi', 1),
    sunrise: forecast.daily.sunrise[todayIdx] ? fmtClock(forecast.daily.sunrise[todayIdx]) : '\u2014',
    sunset: forecast.daily.sunset[todayIdx] ? fmtClock(forecast.daily.sunset[todayIdx]) : '\u2014',
    wind: h.wind_speed_10m[nowIdx] == null ? '\u2014' : `${fmt(h.wind_speed_10m[nowIdx])} mph ${compass(h.wind_direction_10m[nowIdx] || 0)}`,
    windGusts: fmt(h.wind_gusts_10m[nowIdx], ' mph'),
  };
  Object.entries(tiles).forEach(([key, val]) => {
    const el = document.querySelector(`[data-tile="${key}"] .tile-value`);
    if (el) el.textContent = val;
  });

  const uvVal = h.uv_index[nowIdx];
  const uv = uvInfo(uvVal);
  const uvEl = document.querySelector('[data-tile="uv"] .tile-value');
  uvEl.textContent = uvVal == null ? '\u2014' : `${fmt(uvVal, '', 1)} (${uv.label})`;
  // UV 0-11 is stretched across the temperature gradient's 15-100°F range.
  uvEl.style.color = uvVal == null ? '' : tempToColor(15 + Math.max(0, Math.min(11, uvVal)) / 11 * 85);
  const feelsEl = document.querySelector('[data-tile="feels"] .tile-value');
  const feelsVal = h.apparent_temperature[nowIdx];
  if (feelsEl) feelsEl.style.color = feelsVal == null ? '' : tempToColor(feelsVal);

  const pressureEl = document.querySelector('[data-tile="pressure"]');
  pressureEl.querySelector('.tile-value').textContent = pressure.label;
  pressureEl.querySelector('.tile-value').style.color = pressure.color;

  const aqi = aqiInfo(aqiNow);
  const aqiEl = document.querySelector('[data-tile="aqi"]');
  aqiEl.querySelector('.tile-value').textContent = aqiNow != null ? Math.round(aqiNow) : '\u2014';
  aqiEl.querySelector('.tile-value').style.color = aqiNow != null ? aqi.color : '';
  aqiEl.querySelector('.tile-sub').textContent = aqi.label;
  aqiEl.querySelector('.tile-sub').style.color = aqi.color;

  const moonPhase = moonPhaseInfo(moonIll.phase);
  document.querySelector('[data-tile="moonphase"] .tile-value').textContent = moonPhase.name;
  document.querySelector('[data-tile="moonphase"] .tile-sub').textContent = `${round(moonIll.fraction * 100)}% lit`;
  document.querySelector('[data-tile="moonrise"] .tile-value').textContent = moonTimes.rise ? fmtClock(moonTimes.rise.toISOString(), loc.tz) : '\u2014';
  document.querySelector('[data-tile="moonset"] .tile-value').textContent = moonTimes.set ? fmtClock(moonTimes.set.toISOString(), loc.tz) : '\u2014';

  if (d.normalDeviation) renderNormalDeviation(d.normalDeviation);
  else if (d.normalDeviation === undefined) ensureNormal(d);
  if (d.normalDeviation === undefined) { const el = document.querySelector('[data-tile="normal"] .tile-value'); el.textContent = '\u2026'; el.style.color = ''; }
  else if (d.normalDeviation === null) renderNormalDeviation(null);


  drawComboChart(d);
}

function baseChartOptions() {
  return {
    responsive: true,
    maintainAspectRatio: false,
    interaction: { mode: 'index', intersect: false },
    scales: {
      x: { ticks: { color: 'rgba(42,37,32,0.6)', maxRotation: 0, autoSkip: true, font: { family: 'Courier Prime', size: 10 } }, grid: { color: 'rgba(42,37,32,0.08)' } },
    },
    plugins: { legend: { display: false } },
  };
}

const nowLinePlugin = {
  id: 'nowLine',
  afterDraw(chart, args, opts) {
    if (opts.index == null) return;
    const x = chart.scales.x.getPixelForValue(opts.index);
    const { top, bottom, left, right } = chart.chartArea;
    if (x < left || x > right) return;
    const ctx = chart.ctx;
    ctx.save();
    ctx.strokeStyle = 'rgba(42,37,32,0.55)';
    ctx.setLineDash([3, 3]);
    ctx.beginPath(); ctx.moveTo(x, top); ctx.lineTo(x, bottom); ctx.stroke();
    ctx.fillStyle = 'rgba(42,37,32,0.65)';
    ctx.font = '10px Courier Prime';
    ctx.fillText('now', x + 4, top + 10);
    ctx.restore();
  },
};
Chart.register(nowLinePlugin);

// Shades nighttime hours (sunset -> next sunrise) behind the data so day/night reads
// at a glance rather than requiring the sunrise/sunset tiles to be cross-referenced.
const dayNightPlugin = {
  id: 'dayNight',
  beforeDatasetsDraw(chart, args, opts) {
    const bands = opts.bands;
    if (!bands || !bands.length) return;
    const xScale = chart.scales.x;
    const { top, bottom, left, right } = chart.chartArea;
    const ctx = chart.ctx;
    ctx.save();
    ctx.fillStyle = opts.color || 'rgba(42,37,32,0.07)';
    bands.forEach(([s, e]) => {
      const x1 = Math.max(xScale.getPixelForValue(s), left);
      const x2 = Math.min(xScale.getPixelForValue(e), right);
      if (x2 > x1) ctx.fillRect(x1, top, x2 - x1, bottom - top);
    });
    ctx.restore();
  },
};
Chart.register(dayNightPlugin);

// Compact (phone) mode puts each day's date label at noon, so the day boundaries that the
// default tick gridlines used to mark are drawn here at midnight instead.
const dayDividerPlugin = {
  id: 'dayDivider',
  beforeDatasetsDraw(chart, args, opts) {
    if (!opts.indices || !opts.indices.length) return;
    const xScale = chart.scales.x;
    const { top, bottom, left, right } = chart.chartArea;
    const ctx = chart.ctx;
    ctx.save();
    ctx.strokeStyle = 'rgba(42,37,32,0.22)';
    ctx.lineWidth = 1;
    opts.indices.forEach((i) => {
      const x = Math.round(xScale.getPixelForValue(i)) + 0.5;
      if (x < left || x > right) return;
      ctx.beginPath(); ctx.moveTo(x, top); ctx.lineTo(x, bottom); ctx.stroke();
    });
    ctx.restore();
  },
};
Chart.register(dayDividerPlugin);

// Phone-width layout: the chart shows a 3-day window (yesterday / today / tomorrow) that
// the reader drags sideways through the full 7 days. Kept in one place so the CSS and JS
// agree on where "compact" starts.
const COMPACT_QUERY = '(max-width: 720px)';
const COMPACT_SPAN_HOURS = 72;
const COMPACT_LEAD_HOURS = 24;
// Date labels closer than this to either edge of the window are skipped so they never overhang.
const LABEL_EDGE_HOURS = 8;

// Matches an ISO local time string (arbitrary minute, e.g. a sunrise/sunset) to a
// fractional position along the hourly index array, so night shading and other
// annotations can land between hour marks rather than snapping to the nearest hour.
function isoToFractionalIndex(iso, hourlyTimes) {
  if (!iso) return null;
  const [datePart, timePart] = iso.split('T');
  const [hh, mm] = timePart.split(':').map(Number);
  const hourKey = `${datePart}T${String(hh).padStart(2, '0')}:00`;
  const idx = hourlyTimes.indexOf(hourKey);
  if (idx === -1) return null;
  return idx + mm / 60;
}

function buildNightBands(forecast) {
  const times = forecast.hourly.time;
  const days = forecast.daily.time;
  const sunrise = forecast.daily.sunrise;
  const sunset = forecast.daily.sunset;
  const bands = [];
  const firstSunrise = isoToFractionalIndex(sunrise[0], times);
  if (firstSunrise != null && firstSunrise > 0) bands.push([0, firstSunrise]);
  for (let i = 0; i < days.length; i++) {
    const sunsetIdx = isoToFractionalIndex(sunset[i], times);
    if (sunsetIdx == null) continue;
    const nextSunriseIdx = i + 1 < days.length ? isoToFractionalIndex(sunrise[i + 1], times) : null;
    bands.push([sunsetIdx, nextSunriseIdx != null ? nextSunriseIdx : times.length - 1]);
  }
  return bands;
}

// One label per calendar day (mm/dd), placed at that day's first hourly slot; every
// other hour gets a blank label so the axis reads as dates only, no time-of-day.
const DOW_ABBR = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
function buildDateOnlyLabels(times) {
  let lastDate = null;
  return times.map((iso) => {
    const datePart = iso.split('T')[0];
    if (datePart === lastDate) return '';
    lastDate = datePart;
    const [y, m, dd] = datePart.split('-');
    // New Date(y, m-1, dd) uses local date components directly, avoiding the UTC-parse
    // pitfall of new Date(datePart) — which can land on the wrong day depending on the
    // browser's timezone offset.
    const dow = DOW_ABBR[new Date(Number(y), Number(m) - 1, Number(dd)).getDay()];
    return `${dow} ${m}/${dd}`;
  });
}

// Maps a Fahrenheit value to a color, blended smoothly through the classified bands
// (dark blue -> light blue -> green -> yellow -> orange -> red -> purple) rather than
// snapping hard at each boundary.
const TEMP_GRADIENT_STOPS = [
  [15, [26, 58, 122]],    // dark blue: extremely cold
  [32, [104, 170, 216]],  // light blue: 32-59°F
  [59, [96, 156, 92]],    // green: 59-68°F
  [68, [220, 196, 63]],   // yellow: 68-77°F
  [77, [227, 138, 51]],   // orange: 77-86°F
  [86, [193, 60, 45]],    // red: 86-100°F
  [100, [128, 58, 138]],  // purple: above 100°F
];
function tempToColor(f, alpha = 1) {
  const stops = TEMP_GRADIENT_STOPS;
  const t = Math.max(stops[0][0], Math.min(stops[stops.length - 1][0], f));
  let lo = stops[0], hi = stops[stops.length - 1];
  for (let i = 0; i < stops.length - 1; i++) {
    if (t >= stops[i][0] && t <= stops[i + 1][0]) { lo = stops[i]; hi = stops[i + 1]; break; }
  }
  const span = hi[0] - lo[0] || 1;
  const frac = (t - lo[0]) / span;
  const rgb = lo[1].map((c, i) => Math.round(c + (hi[1][i] - c) * frac));
  return `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${alpha})`;
}

// Dew point uses the same gradient as temperature, but remapped rather than clamped:
// dew's 40-75°F range is rescaled onto temperature's 15-86°F range, so dew point reaches
// the gradient's dark-red end at 75° (a genuinely oppressive dew point) rather than just
// the narrow blue-to-orange slice temperature itself shows in that same 40-75° window.
function dewToColor(f, alpha = 1) {
  const DEW_MIN = 40, DEW_MAX = 75, TEMP_MIN = 15, TEMP_MAX = 86;
  const clamped = Math.max(DEW_MIN, Math.min(DEW_MAX, f));
  const frac = (clamped - DEW_MIN) / (DEW_MAX - DEW_MIN);
  return tempToColor(TEMP_MIN + frac * (TEMP_MAX - TEMP_MIN), alpha);
}

// Canonical identity color + unit for each series, used by the tooltip and reused
// for axis ticks/legend so "matching" colors is guaranteed rather than duplicated.
const SERIES_STYLE = {
  Temperature: { color: '#b3502f', unit: '\u00b0', decimals: 0, short: 'Temp' },
  'Dew point': { color: '#7a4f96', unit: '\u00b0', decimals: 0, short: 'Dew' },
  'Precip. %': { color: '#4a90c2', unit: '%', decimals: 0, short: 'Precip' },
  'Accum. precip': { color: '#1f4a66', unit: '"', decimals: 1, short: 'Accum' },
};

// Custom HTML tooltip: short label + colored value per row (temperature and dew point
// are colored live off their gradients, matching the hover point on the line), translucent
// panel, offset to the side of the cursor. Date/time moves separately along the x-axis.
function externalTooltipHandler(context) {
  const { chart, tooltip } = context;
  const wrap = chart.canvas.parentNode;
  let el = wrap.querySelector('.fw-tooltip');
  if (!el) {
    el = document.createElement('div');
    el.className = 'fw-tooltip';
    wrap.appendChild(el);
  }
  let tag = wrap.querySelector('.fw-x-tag');
  if (!tag) {
    tag = document.createElement('div');
    tag.className = 'fw-x-tag';
    wrap.appendChild(tag);
  }
  if (tooltip.opacity === 0 || chart.$dragging) { el.style.opacity = 0; tag.style.opacity = 0; return; }

  let html = '';
  tooltip.dataPoints.forEach((dp) => {
    const style = SERIES_STYLE[dp.dataset.label] || { color: '#2a2520', unit: '', decimals: 0, short: dp.dataset.label };
    const raw = dp.raw;
    const val = raw == null ? '\u2014' : `${Number(raw).toFixed(style.decimals)}${style.unit}`;
    let color = style.color;
    if (raw != null) {
      if (dp.dataset.label === 'Temperature') color = tempToColor(raw);
      else if (dp.dataset.label === 'Dew point') color = dewToColor(raw);
    }
    html += `<div class="fw-tt-row"><span class="fw-tt-label">${style.short}</span><span class="fw-tt-val" style="color:${color}">${val}</span></div>`;
  });
  el.innerHTML = html;
  el.style.opacity = 1;
  el.style.left = `${tooltip.caretX}px`;
  el.style.top = `${tooltip.caretY}px`;
  // Phones: open the panel toward the middle of the chart so it never runs off the edge.
  el.classList.toggle('flip', !!chart.$compact && tooltip.caretX > wrap.clientWidth * 0.5);

  const titleLines = tooltip.title || [];
  tag.textContent = titleLines.join(' ');
  tag.style.opacity = 1;
  let tagX = tooltip.caretX;
  if (chart.$compact) {
    const half = tag.offsetWidth / 2;
    tagX = Math.min(Math.max(tagX, half + 2), wrap.clientWidth - half - 2);
  }
  tag.style.left = `${tagX}px`;
  tag.style.top = `${chart.chartArea.bottom}px`;
}

function drawComboChart(d) {
  const { forecast, nowIdx } = d;
  const times = forecast.hourly.time;
  const labels = buildDateOnlyLabels(times);
  const dayTickIndices = [];
  labels.forEach((l, i) => { if (l) dayTickIndices.push(i); });
  const nightBands = buildNightBands(forecast);
  const ctx = document.getElementById('chart-combo').getContext('2d');
  if (state.charts.combo) state.charts.combo.destroy();
  const opts = baseChartOptions();

  const compact = window.matchMedia(COMPACT_QUERY).matches;
  const total = times.length;
  const span = Math.min(COMPACT_SPAN_HOURS, total);
  const maxMin = Math.max(0, total - span);
  // Window starts at the beginning of yesterday, so today sits in the middle.
  const homeMin = Math.min(maxMin, Math.max(0, d.todayIdx * 24 - COMPACT_LEAD_HOURS));
  const win = { min: homeMin, max: homeMin + span };

  // Fade the two days prior to "now" so the eye reads them as history, not forecast.
  const fadeBefore = (liveColor, fadedColor) => ({
    borderColor: liveColor,
    segment: { borderColor: (ctx2) => (ctx2.p1DataIndex <= nowIdx ? fadedColor : liveColor) },
  });

  // Running total of hourly precipitation (inches) across the whole 7-day window, so
  // accumulation reads directly off the chart instead of only the "today" tile.
  let running = 0;
  const cumulative = forecast.hourly.precipitation.map((v) => {
    running += v || 0;
    return Math.round(running * 10) / 10;
  });

  const temps = forecast.hourly.temperature_2m;
  const dews = forecast.hourly.dew_point_2m;
  // Axes are pinned to the full 7-day range in compact mode. Left to auto-fit, Chart.js
  // would rescale the y-axes to whatever is in view and the plot would jump while panning.
  const finite = (arr) => arr.filter((v) => v != null && isFinite(v));
  const tAll = finite(temps).concat(finite(dews));
  const compactY = compact && tAll.length ? {
    min: Math.floor((Math.min(...tAll) - 2) / 10) * 10,
    max: Math.ceil((Math.max(...tAll) + 2) / 10) * 10,
  } : null;
  // Accumulated precip axis: fixed 0-8" until the week's total passes 8", then it grows.
  const accumMax = Math.max(8, Math.ceil(Math.max(0, ...finite(cumulative))));
  // Compact mode: date label sits at noon (centre of its day); midnight gets a divider.
  // Desktop: one extra tick at the right edge labelled with the day after the last day shown.
  const lastDay = times[total - 1].split('T')[0].split('-').map(Number);
  const nextDay = new Date(Date.UTC(lastDay[0], lastDay[1] - 1, lastDay[2] + 1));
  const eighthLabel = `${DOW_ABBR[nextDay.getUTCDay()]} ${String(nextDay.getUTCMonth() + 1).padStart(2, '0')}/${String(nextDay.getUTCDate()).padStart(2, '0')}`;
  const noonTicks = dayTickIndices.map((i) => i + 12).filter((i) => i < total);
  const tickFont = compact ? 11 : 10;
  const tooltipOrder = { Temperature: 0, 'Dew point': 1, 'Precip. %': 2, 'Accum. precip': 3 };

  state.charts.combo = new Chart(ctx, {
    type: 'line',
    data: {
      labels,
      datasets: [
        // Precip drawn first so temperature/dew point layer on top of it.
        {
          label: 'Precip. %', data: forecast.hourly.precipitation_probability, yAxisID: 'y1',
          borderColor: 'rgba(74,144,194,0.65)', backgroundColor: 'rgba(74,144,194,0.20)',
          borderWidth: 1, tension: 0.25, fill: 'origin', spanGaps: false,
          pointStyle: 'circle', pointRadius: 0, pointHoverRadius: 3.5,
          pointHoverBackgroundColor: '#f2ecdc', pointHoverBorderColor: '#2a2520', pointHoverBorderWidth: 1.5,
        },
        {
          label: 'Temperature', data: temps, yAxisID: 'y',
          borderWidth: 3, tension: 0.3, fill: false,
          pointStyle: 'circle', pointRadius: 0, pointHoverRadius: 4,
          pointHoverBackgroundColor: '#f2ecdc', pointHoverBorderColor: '#2a2520', pointHoverBorderWidth: 1.5,
          borderColor: '#b3502f',
          segment: {
            borderColor: (ctx2) => {
              const v = temps[ctx2.p1DataIndex];
              const alpha = ctx2.p1DataIndex <= nowIdx ? 0.4 : 1;
              return v == null ? `rgba(179,80,47,${alpha})` : tempToColor(v, alpha);
            },
          },
        },
        {
          label: 'Dew point', data: dews, yAxisID: 'y',
          borderWidth: 1.5, borderDash: [3, 3], tension: 0.3, fill: false,
          pointStyle: 'circle', pointRadius: 0, pointHoverRadius: 4,
          pointHoverBackgroundColor: '#f2ecdc', pointHoverBorderColor: '#2a2520', pointHoverBorderWidth: 1.5,
          borderColor: '#7a4f96',
          segment: {
            borderColor: (ctx2) => {
              const v = dews[ctx2.p1DataIndex];
              const alpha = ctx2.p1DataIndex <= nowIdx ? 0.4 : 1;
              return v == null ? `rgba(122,79,150,${alpha})` : dewToColor(v, alpha);
            },
          },
        },
        {
          label: 'Accum. precip', data: cumulative, yAxisID: 'y2',
          borderWidth: 1.25, borderDash: [1, 2], borderCapStyle: 'round', tension: 0, fill: false,
          pointStyle: 'circle', pointRadius: 0, pointHoverRadius: 3.5,
          pointHoverBackgroundColor: '#f2ecdc', pointHoverBorderColor: '#2a2520', pointHoverBorderWidth: 1.5,
          ...fadeBefore('#1f4a66', 'rgba(31,74,102,0.4)'),
        },
      ],
    },
    options: {
      ...opts,
      scales: {
        ...opts.scales,
        x: {
          ...opts.scales.x,
          ...(compact ? { min: win.min, max: win.max } : {}),
          // Force the tick set to exactly the day-boundary indices — autoSkip picks
          // ticks by stride across ~170 hourly points and was landing on the blank
          // ones, silently hiding every date label.
          afterBuildTicks: (scale) => {
            scale.ticks = compact
              ? noonTicks.filter((i) => i - win.min >= LABEL_EDGE_HOURS && win.max - i >= LABEL_EDGE_HOURS).map((i) => ({ value: i }))
              : dayTickIndices.concat([total - 1]).map((i) => ({ value: i }));
          },
          ticks: {
            ...opts.scales.x.ticks, autoSkip: false,
            font: { family: 'Courier Prime', size: tickFont },
            // Day name stacked above the date (an array renders as multiple lines).
            callback: (value) => {
              const l = compact ? labels[value - 12] : (value === total - 1 ? eighthLabel : labels[value]);
              return l ? l.split(' ') : '';
            },
          },
          grid: compact ? { display: false } : opts.scales.x.grid,
          afterFit: compact ? (scale) => { scale.paddingLeft = 0; scale.paddingRight = 0; } : undefined,
        },
        y: {
          position: 'left',
          ...(compactY || {}),
          ticks: { display: !compact, padding: compact ? 0 : 3, stepSize: compact ? 10 : 5, color: 'rgba(42,37,32,0.6)', font: { family: 'Courier Prime', size: tickFont }, callback: (v) => `${v}\u00b0` },
          ...(compact ? { border: { display: false } } : {}),
          grid: {
            ...(compact ? { drawTicks: false, tickLength: 0 } : {}),
            color: (c) => (Math.abs(c.tick.value % 10) < 0.01 ? 'rgba(42,37,32,0.22)' : 'rgba(42,37,32,0.08)'),
            lineWidth: (c) => (Math.abs(c.tick.value % 10) < 0.01 ? 1.5 : 0.6),
          },
        },
        y1: {
          position: 'right', min: 0, max: 100,
          ticks: { color: '#4a90c2', font: { family: 'Courier Prime', size: tickFont }, callback: (v) => `${v}%`, ...(compact ? { stepSize: 50, display: false } : {}) },
          grid: { display: false },
          // Nudges the boundary with y2 a little further right for breathing room.
          afterFit: (scale) => { if (!compact) scale.width += 8; },
        },
        y2: {
          position: 'right', min: 0, max: accumMax,
          ticks: { color: '#1f4a66', font: { family: 'Courier Prime', size: compact ? 10 : 9 }, callback: (v) => `${v.toFixed(1)}"`, ...(compact ? { maxTicksLimit: 3, display: false } : (accumMax <= 8 ? { stepSize: 2 } : {})) },
          grid: { display: false },
        },
      },
      plugins: {
        ...opts.plugins,
        nowLine: { index: nowIdx },
        dayNight: { bands: nightBands },
        dayDivider: { indices: compact ? dayTickIndices : [] },
        tooltip: {
          enabled: false,
          external: externalTooltipHandler,
          itemSort: (a, b) => (tooltipOrder[a.dataset.label] ?? 99) - (tooltipOrder[b.dataset.label] ?? 99),
          callbacks: { title: (items) => (items.length ? fmtHourLabel(times[items[0].dataIndex]) : '') },
        },
      },
    },
  });
  state.charts.combo.$compact = compact;
  setupChartPan(state.charts.combo, { compact, win, total, span, homeMin, maxMin });
}

// Drag-to-pan for the compact chart. The window is moved by rewriting scales.x.min/max
// rather than scrolling a wide canvas, so the y-axes stay pinned on screen while the data
// slides underneath. `touch-action: pan-y` hands vertical swipes back to the page.
function setupChartPan(chart, { compact, win, total, span, homeMin, maxMin }) {
  const canvas = chart.canvas;
  const panEl = document.getElementById('chart-pan');
  const thumb = document.getElementById('chart-pan-thumb');
  const recenter = document.getElementById('chart-recenter');
  const hint = panEl && panEl.querySelector('.chart-pan-hint');
  // The canvas element is reused across redraws, so drop the previous chart's listeners.
  if (canvas.$panAbort) canvas.$panAbort.abort();
  canvas.$panAbort = null;
  if (recenter) recenter.onclick = null;
  if (!compact) {
    canvas.style.touchAction = '';
    canvas.removeAttribute('tabindex');
    canvas.removeAttribute('role');
    canvas.removeAttribute('aria-label');
    return;
  }

  const ac = new AbortController();
  canvas.$panAbort = ac;
  const sig = { signal: ac.signal };
  canvas.style.touchAction = 'pan-y';
  canvas.tabIndex = 0;
  canvas.setAttribute('role', 'img');
  canvas.setAttribute('aria-label', 'Hourly temperature, dew point, precipitation chance and accumulated precipitation. Three days shown; use the left and right arrow keys or drag to scroll through the week.');
  if (hint) hint.textContent = `Drag to scroll \u00b7 ${Math.round(span / 24)} of ${Math.round(total / 24)} days`;

  const clamp = (v) => Math.min(maxMin, Math.max(0, Math.round(v)));
  function setMin(m) {
    const next = clamp(m);
    if (next === win.min) return;
    win.min = next; win.max = next + span;
    chart.options.scales.x.min = win.min;
    chart.options.scales.x.max = win.max;
    chart.update('none');
    syncIndicator();
  }
  function syncIndicator() {
    if (thumb) {
      thumb.style.width = `${(span / total) * 100}%`;
      thumb.style.left = `${(win.min / total) * 100}%`;
    }
    if (recenter) recenter.hidden = win.min === homeMin;
  }
  function clearTooltip() {
    chart.setActiveElements([]);
    if (chart.tooltip) chart.tooltip.setActiveElements([], { x: 0, y: 0 });
  }
  syncIndicator();
  if (recenter) recenter.onclick = () => setMin(homeMin);

  let drag = null;
  canvas.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    drag = { id: e.pointerId, x: e.clientX, min: win.min, moved: false };
  }, sig);
  canvas.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const dx = e.clientX - drag.x;
    if (!drag.moved) {
      if (Math.abs(dx) < 6) return;       // below this it's still a tap, not a drag
      drag.moved = true;
      chart.$dragging = true;
      try { canvas.setPointerCapture(e.pointerId); } catch (_) { /* pointer already gone */ }
      clearTooltip();
    }
    const area = chart.chartArea;
    const hoursPerPx = span / (area.right - area.left);
    setMin(drag.min - dx * hoursPerPx);
  }, sig);
  const endDrag = (e) => {
    if (!drag || (e && e.pointerId !== drag.id)) return;
    const wasMoved = drag.moved;
    drag = null;
    if (wasMoved) {
      chart.$dragging = false;
      clearTooltip();
      chart.update('none');
    }
  };
  canvas.addEventListener('pointerup', endDrag, sig);
  canvas.addEventListener('pointercancel', endDrag, sig);
  canvas.addEventListener('lostpointercapture', endDrag, sig);

  canvas.addEventListener('keydown', (e) => {
    const step = e.shiftKey ? 24 : 6;
    if (e.key === 'ArrowLeft') { setMin(win.min - step); e.preventDefault(); }
    else if (e.key === 'ArrowRight') { setMin(win.min + step); e.preventDefault(); }
    else if (e.key === 'Home') { setMin(homeMin); e.preventDefault(); }
  }, sig);
  // Trackpads / tilt wheels: horizontal scroll pans, vertical scroll still scrolls the page.
  canvas.addEventListener('wheel', (e) => {
    if (Math.abs(e.deltaX) <= Math.abs(e.deltaY)) return;
    setMin(win.min + e.deltaX / 12);
    e.preventDefault();
  }, { passive: false, signal: ac.signal });
}

/* ---------- init ---------- */
function init() {
  document.querySelectorAll('.tab').forEach((tab) => {
    tab.addEventListener('click', () => setActiveTab(tab.dataset.loc));
  });
  Object.values(LOCATIONS).forEach((loc) => {
    loadLocation(loc).then((d) => {
      state.data[loc.key] = d;
      if (state.active === loc.key) render(d);
    }).catch((err) => {
      console.error(err);
      if (state.active === loc.key) document.getElementById('trend-current').textContent = 'err';
    });
  });
}
document.addEventListener('DOMContentLoaded', init);
// Rotating a phone (or resizing a desktop window) across the breakpoint switches between
// the 3-day pannable chart and the full 7-day chart.
window.matchMedia(COMPACT_QUERY).addEventListener('change', () => {
  const d = state.data[state.active];
  if (d) drawComboChart(d);
});
