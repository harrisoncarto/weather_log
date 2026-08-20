/* ===== Weather Log — app logic ===== */

const LOCATIONS = {
  sc: { key: 'sc', name: 'State College', region: 'Pennsylvania', lat: 40.7934, lon: -77.8600, tz: 'America/New_York' },
  dc: { key: 'dc', name: 'Washington', region: 'District of Columbia', lat: 38.9072, lon: -77.0369, tz: 'America/New_York' },
  ny: { key: 'ny', name: 'New York', region: 'New York', lat: 40.7128, lon: -74.0060, tz: 'America/New_York' },
  austin: { key: 'austin', name: 'Austin', region: 'Texas', lat: 30.2672, lon: -97.7431, tz: 'America/Chicago' },
  hopatcong: { key: 'hopatcong', name: 'Lake Hopatcong', region: 'New Jersey', lat: 40.9601, lon: -74.6501, tz: 'America/New_York' },
  philly: { key: 'philly', name: 'Philadelphia', region: 'Pennsylvania', lat: 39.9526, lon: -75.1652, tz: 'America/New_York' },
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
function aqiInfo(v) {
  if (v == null) return { label: '\u2014', color: 'var(--muted)' };
  if (v <= 50) return { label: 'Good', color: 'var(--olive)' };
  if (v <= 100) return { label: 'Moderate', color: '#c9932f' };
  if (v <= 150) return { label: 'Unhealthy for sensitive groups', color: '#e08a3c' };
  if (v <= 200) return { label: 'Unhealthy', color: 'var(--rust)' };
  if (v <= 300) return { label: 'Very unhealthy', color: '#a24fbf' };
  return { label: 'Hazardous', color: '#7a1f2b' };
}
// Breakpoints follow common household-barometer convention: below ~29.8 inHg reads as
// unsettled/low, above ~30.2 as fair/high, in between as unremarkable/medium.
function pressureInfo(inHg) {
  if (inHg == null) return { label: '\u2014', color: 'var(--muted)' };
  if (inHg < 29.80) return { label: 'Low', color: 'var(--slate)' };
  if (inHg > 30.20) return { label: 'High', color: 'var(--olive)' };
  return { label: 'Medium', color: 'var(--ink-soft)' };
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
  loadClimateNormal(loc, now, todayIdx, forecast).then((dev) => {
    result.normalDeviation = dev;
    if (state.active === loc.key) renderNormalDeviation(dev);
  });
  return result;
}

async function loadClimateNormal(loc, now, todayIdx, forecast) {
  try {
    const y = now.getFullYear();
    const m = now.getMonth(), d = now.getDate();
    const isoUTC = (yr, mo, day) => new Date(Date.UTC(yr, mo, day)).toISOString().slice(0, 10);
    const years = [1, 2, 3, 4, 5].map((n) => y - n);
    const urls = years.map((yr) => {
      const start = isoUTC(yr, m, d - 2);
      const end = isoUTC(yr, m, d + 2);
      return `https://archive-api.open-meteo.com/v1/archive?latitude=${loc.lat}&longitude=${loc.lon}&start_date=${start}&end_date=${end}&daily=temperature_2m_max&temperature_unit=fahrenheit&timezone=auto`;
    });
    const results = await Promise.all(urls.map((u) => fetchJSON(u).catch(() => null)));
    const samples = [];
    results.forEach((r) => {
      if (r && r.daily && r.daily.temperature_2m_max) {
        r.daily.temperature_2m_max.forEach((v) => { if (v != null) samples.push(v); });
      }
    });
    if (!samples.length) return null;
    const avg = samples.reduce((a, b) => a + b, 0) / samples.length;
    const todayHigh = forecast.daily.temperature_2m_max[todayIdx];
    if (todayHigh == null) return null;
    return { avg, deviation: todayHigh - avg };
  } catch (err) {
    return null;
  }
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

function renderTrendRow(currentId, statusId, targetId, targetTimeId, otherId, otherTimeId, series, times, nowIdx, colorFn) {
  const currentEl = document.getElementById(currentId);
  const statusEl = document.getElementById(statusId);
  const targetEl = document.getElementById(targetId);
  const targetTimeEl = document.getElementById(targetTimeId);
  const otherEl = document.getElementById(otherId);
  const otherTimeEl = document.getElementById(otherTimeId);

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
  statusEl.textContent = dir === 'up' ? 'Trending up' : dir === 'down' ? 'Trending down' : 'Same';
  targetEl.textContent = fmt(target, '\u00b0');
  targetEl.style.color = target == null ? '' : colorFn(target);
  // Hours-from-now rather than a clock time — the array index gap IS the hour gap,
  // since these are hourly series, so no separate time math is needed.
  targetTimeEl.textContent = targetIndex != null ? `${targetIndex - nowIdx}hrs` : '';
  otherEl.textContent = fmt(other, '\u00b0');
  otherEl.style.color = other == null ? '' : colorFn(other);
  otherTimeEl.textContent = otherIndex != null ? `${otherIndex - nowIdx}hrs` : '';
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
  if (!dev) { el.querySelector('.tile-value').textContent = '\u2014'; return; }
  const sign = dev.deviation > 0 ? '+' : '';
  el.querySelector('.tile-value').textContent = `${sign}${round(dev.deviation, 1)}\u00b0`;
}

function setActiveTab(key) {
  state.active = key;
  document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('is-active', t.dataset.loc === key));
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

  renderConditionIcon(forecast.current, h, nowIdx);

  // "Current temperature" should always match the chart's "now" point, so it comes from
  // the same GFS+HRRR series as the chart. (Displayed inside the Current Conditions +
  // Trend row itself, via renderTrendRow below, which reads it straight from the series.)

  // Trending: direction comes from the last two hours; the actual next-extreme value
  // comes from a real forward window scan — see renderTrendRow.
  renderTrendRow('trend-current', 'trend-status', 'trend-target', 'trend-target-time', 'trend-other', 'trend-other-time',
    h.temperature_2m, h.time, nowIdx, tempToColor);
  renderTrendRow('trend-dew-current', 'trend-dew-status', 'trend-dew-target', 'trend-dew-target-time', 'trend-dew-other', 'trend-dew-other-time',
    h.dew_point_2m, h.time, nowIdx, dewToColor);

  // Previous Extrema: the mirror image of the Trend row, looking backward instead of
  // forward — the actual high/low over the last 24h, and over the 24h before that
  // (24-48h ago), pulled straight from the past_days=2 history already in the hourly
  // arrays rather than anything forecast.
  const temp24hAgo = extremeWithTime(h.temperature_2m, h.time, Math.max(0, nowIdx - 24), 24);
  const temp48hAgo = extremeWithTime(h.temperature_2m, h.time, Math.max(0, nowIdx - 48), 24);
  const dew24hAgo = extremeWithTime(h.dew_point_2m, h.time, Math.max(0, nowIdx - 24), 24);
  const dew48hAgo = extremeWithTime(h.dew_point_2m, h.time, Math.max(0, nowIdx - 48), 24);
  setExtremaPair('prev-temp-24h-high', 'prev-temp-24h-low', temp24hAgo, tempToColor);
  setExtremaPair('prev-temp-48h-high', 'prev-temp-48h-low', temp48hAgo, tempToColor);
  setExtremaPair('prev-dew-24h-high', 'prev-dew-24h-low', dew24hAgo, dewToColor);
  setExtremaPair('prev-dew-48h-high', 'prev-dew-48h-low', dew48hAgo, dewToColor);

  // 48h trailing precipitation total, alongside the Previous Extrema rows rather than
  // in Instruments — actual measured/modeled hourly precipitation, summed, not forecast.
  const precip48hWindow = h.precipitation.slice(Math.max(0, nowIdx - 48), nowIdx);
  const precip48h = precip48hWindow.reduce((sum, v) => sum + (v || 0), 0);
  document.getElementById('prev-precip-48h').textContent = fmt(precip48h, ' in', 2);

  // Current pressure category, reused here (Dew row's fourth column) exactly as
  // computed for the Instruments tile below, so the two can't ever disagree.
  const pressureVal = h.pressure_msl[nowIdx];
  const pressure = pressureInfo(pressureVal);
  document.getElementById('prev-pressure-cat').textContent = pressure.label;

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

  const pressureEl = document.querySelector('[data-tile="pressure"]');
  pressureEl.querySelector('.tile-value').textContent = pressure.label;

  const aqi = aqiInfo(aqiNow);
  const aqiEl = document.querySelector('[data-tile="aqi"]');
  aqiEl.querySelector('.tile-value').textContent = aqiNow != null ? Math.round(aqiNow) : '\u2014';
  aqiEl.querySelector('.tile-sub').textContent = aqi.label;
  aqiEl.querySelector('.tile-sub').style.color = aqi.color;

  const moonPhase = moonPhaseInfo(moonIll.phase);
  document.querySelector('[data-tile="moonphase"] .tile-value').textContent = moonPhase.name;
  document.querySelector('[data-tile="moonphase"] .tile-sub').textContent = `${round(moonIll.fraction * 100)}% lit`;
  document.querySelector('[data-tile="moonrise"] .tile-value').textContent = moonTimes.rise ? fmtClock(moonTimes.rise.toISOString(), loc.tz) : '\u2014';
  document.querySelector('[data-tile="moonset"] .tile-value').textContent = moonTimes.set ? fmtClock(moonTimes.set.toISOString(), loc.tz) : '\u2014';

  if (d.normalDeviation) renderNormalDeviation(d.normalDeviation);
  else { const el = document.querySelector('[data-tile="normal"]'); el.querySelector('.tile-value').textContent = '\u2026'; }

  document.getElementById('tb-station').textContent = `${loc.name.toUpperCase()}, ${loc.region === 'District of Columbia' ? 'DC' : loc.region.toUpperCase()}`;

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
    const { top, bottom } = chart.chartArea;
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
function buildDateOnlyLabels(times) {
  let lastDate = null;
  return times.map((iso) => {
    const datePart = iso.split('T')[0];
    if (datePart === lastDate) return '';
    lastDate = datePart;
    const [, m, dd] = datePart.split('-');
    return `${m}/${dd}`;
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
  'Precip. %': { color: '#4a90c2', unit: '%', decimals: 0, short: 'PoP' },
  'Accum. precip': { color: '#1f4a66', unit: '"', decimals: 1, short: 'Accum.' },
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
  if (tooltip.opacity === 0) { el.style.opacity = 0; tag.style.opacity = 0; return; }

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

  const titleLines = tooltip.title || [];
  tag.textContent = titleLines.join(' ');
  tag.style.opacity = 1;
  tag.style.left = `${tooltip.caretX}px`;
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
          // Force the tick set to exactly the day-boundary indices — autoSkip picks
          // ticks by stride across ~170 hourly points and was landing on the blank
          // ones, silently hiding every date label.
          afterBuildTicks: (scale) => { scale.ticks = dayTickIndices.map((i) => ({ value: i })); },
          ticks: { ...opts.scales.x.ticks, autoSkip: false, callback: (value) => labels[value] || '' },
        },
        y: {
          position: 'left',
          ticks: { stepSize: 5, color: 'rgba(42,37,32,0.6)', font: { family: 'Courier Prime', size: 10 }, callback: (v) => `${v}\u00b0` },
          grid: {
            color: (c) => (Math.abs(c.tick.value % 10) < 0.01 ? 'rgba(42,37,32,0.22)' : 'rgba(42,37,32,0.08)'),
            lineWidth: (c) => (Math.abs(c.tick.value % 10) < 0.01 ? 1.5 : 0.6),
          },
        },
        y1: {
          position: 'right', min: 0, max: 100,
          ticks: { color: '#4a90c2', font: { family: 'Courier Prime', size: 10 }, callback: (v) => `${v}%` },
          grid: { display: false },
          // Nudges the boundary with y2 a little further right for breathing room.
          afterFit: (scale) => { scale.width += 8; },
        },
        y2: {
          position: 'right', min: 0,
          ticks: { color: '#1f4a66', font: { family: 'Courier Prime', size: 9 }, callback: (v) => `${v.toFixed(1)}"` },
          grid: { display: false },
        },
      },
      plugins: {
        ...opts.plugins,
        nowLine: { index: nowIdx },
        dayNight: { bands: nightBands },
        tooltip: {
          enabled: false,
          external: externalTooltipHandler,
          itemSort: (a, b) => (tooltipOrder[a.dataset.label] ?? 99) - (tooltipOrder[b.dataset.label] ?? 99),
          callbacks: { title: (items) => (items.length ? fmtHourLabel(times[items[0].dataIndex]) : '') },
        },
      },
    },
  });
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
