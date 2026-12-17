// Live weather via Open-Meteo (free, no API key required) — Today + Tomorrow + Time Slots

const WMO_MAP = {
  0: { icon: '☀️', label: 'Ясно' },
  1: { icon: '🌤️', label: 'Почти ясно' },
  2: { icon: '⛅', label: 'Переменная облачность' },
  3: { icon: '☁️', label: 'Облачно' },
  45: { icon: '🌫️', label: 'Туман' },
  48: { icon: '🌫️', label: 'Туман' },
  51: { icon: '🌦️', label: 'Лёгкая морось' },
  53: { icon: '🌦️', label: 'Морось' },
  55: { icon: '🌧️', label: 'Морось' },
  61: { icon: '🌦️', label: 'Небольшой дождь' },
  63: { icon: '🌧️', label: 'Дождь' },
  65: { icon: '🌧️', label: 'Сильный дождь' },
  80: { icon: '🌦️', label: 'Ливень местами' },
  81: { icon: '🌧️', label: 'Ливень' },
  82: { icon: '⛈️', label: 'Сильный ливень' },
  95: { icon: '⛈️', label: 'Гроза' }
};

export function decodeWmo(code) {
  return WMO_MAP[code] || { icon: '🌤️', label: 'Комфортная погода' };
}

function avgNums(arr) {
  const nums = arr.filter((v) => typeof v === 'number' && !Number.isNaN(v));
  if (!nums.length) return null;
  return Math.round(nums.reduce((a, b) => a + b, 0) / nums.length);
}

function maxNums(arr, fallback = 0) {
  const nums = arr.filter((v) => typeof v === 'number' && !Number.isNaN(v));
  if (!nums.length) return fallback;
  return Math.round(Math.max(...nums));
}

function worstWmo(codes, fallback = 1) {
  const nums = codes.filter((v) => typeof v === 'number');
  if (!nums.length) return fallback;
  return Math.max(...nums);
}

function formatShortDate(isoDate) {
  if (!isoDate) return '';
  try {
    const d = new Date(isoDate + 'T12:00:00');
    return d.toLocaleDateString('ru-RU', { weekday: 'short', day: 'numeric', month: 'short' });
  } catch {
    return isoDate;
  }
}

function buildDayForecast(dayIdx, dayKey, dayTitle, data, city) {
  const cur = dayIdx === 0 ? (data.current || {}) : {};
  const hourly = data.hourly || {};
  const daily = data.daily || {};

  const off = dayIdx * 24;
  const sliceH = (arr, hFrom, hTo) => (arr || []).slice(off + hFrom, off + hTo);

  const temps = hourly.temperature_2m || [];
  const feels = hourly.apparent_temperature || [];
  const rains = hourly.precipitation_probability || [];
  const winds = hourly.wind_speed_10m || [];
  const codes = hourly.weather_code || [];

  const makeSlot = (hFrom, hTo, label) => {
    const t = avgNums(sliceH(temps, hFrom, hTo));
    const fl = avgNums(sliceH(feels, hFrom, hTo));
    const r = maxNums(sliceH(rains, hFrom, hTo), 0);
    const w = maxNums(sliceH(winds, hFrom, hTo), 0);
    const code = worstWmo(sliceH(codes, hFrom, hTo), daily.weather_code?.[dayIdx] ?? 1);
    const wmo = decodeWmo(code);
    return {
      label,
      temp: t ?? 20,
      feelsLike: fl ?? t ?? 20,
      rainProb: r,
      windSpeed: w,
      code,
      icon: r >= 55 && code < 51 ? '🌧️' : wmo.icon,
      desc: r >= 65 && code < 51 ? 'Вероятен дождь' : wmo.label
    };
  };

  const morning = makeSlot(8, 12, 'утром');
  const day = makeSlot(12, 17, 'днём');
  const evening = makeSlot(17, 23, 'вечером');

  const maxRainProb = Math.max(
    morning.rainProb,
    day.rainProb,
    evening.rainProb,
    Math.round(daily.precipitation_probability_max?.[dayIdx] || 0)
  );
  const maxWind = Math.max(
    morning.windSpeed,
    day.windSpeed,
    evening.windSpeed,
    Math.round(daily.wind_speed_10m_max?.[dayIdx] || cur.wind_speed_10m || 0)
  );

  const minTemp = Math.round(daily.temperature_2m_min?.[dayIdx] ?? Math.min(morning.temp, day.temp, evening.temp));
  const maxTemp = Math.round(daily.temperature_2m_max?.[dayIdx] ?? Math.max(morning.temp, day.temp, evening.temp));
  const nowTemp = dayIdx === 0 && typeof cur.temperature_2m === 'number' ? Math.round(cur.temperature_2m) : day.temp;
  const feelsLike = dayIdx === 0 && typeof cur.apparent_temperature === 'number' ? Math.round(cur.apparent_temperature) : day.feelsLike;

  const mainCode = dayIdx === 0 && typeof cur.weather_code === 'number'
    ? cur.weather_code
    : (daily.weather_code?.[dayIdx] ?? day.code);
  const mainWmo = decodeWmo(mainCode);

  const tips = [];
  if (maxRainProb >= 40) tips.push(`дождь до ${maxRainProb}%`);
  if (maxWind >= 22) tips.push(`ветер ${maxWind} км/ч`);
  if (day.temp - evening.temp >= 4) tips.push('вечером прохладнее — бери слой');
  if (minTemp <= 15 && !tips.some((t) => t.includes('слой'))) tips.push('прохладно — нужна куртка или полупальто');

  const dateStr = formatShortDate(daily.time?.[dayIdx]);

  return {
    dayKey,
    dayTitle,
    dateStr,
    city,
    nowTemp,
    feelsLike,
    minTemp,
    maxTemp,
    morningTemp: morning.temp,
    dayTemp: day.temp,
    eveningTemp: evening.temp,
    morningRain: morning.rainProb,
    dayRain: day.rainProb,
    eveningRain: evening.rainProb,
    rainProb: maxRainProb,
    windSpeed: maxWind,
    icon: maxRainProb >= 60 && dayIdx === 1 && mainCode < 51 ? '🌧️' : mainWmo.icon,
    label: mainWmo.label,
    slots: {
      all: {
        label: 'весь день',
        temp: day.temp,
        eveningTemp: evening.temp,
        minTemp,
        maxTemp,
        feelsLike,
        rainProb: maxRainProb,
        windSpeed: maxWind,
        icon: maxRainProb >= 60 && dayIdx === 1 ? '🌧️' : mainWmo.icon,
        desc: mainWmo.label
      },
      morning,
      day,
      evening
    },
    advice: tips.join(' · ') || 'Ровная приятная погода',
    summary: `${dayTitle} (${city}): днём ${day.temp}°C, вечером ${evening.temp}°C${maxRainProb >= 35 ? `, дождь ${maxRainProb}%` : ''}${maxWind >= 20 ? `, ветер ${maxWind} км/ч` : ''}`
  };
}

export function getWeatherSlice(weather, dayKey = 'today', timeSlot = 'all') {
  if (!weather) {
    return {
      dayKey,
      timeSlot,
      dayTitle: dayKey === 'tomorrow' ? 'Завтра' : 'Сегодня',
      slotLabel: timeSlot === 'all' ? 'весь день' : timeSlot,
      temp: 20,
      dayTemp: 20,
      eveningTemp: 18,
      effTemp: 20,
      rainProb: 0,
      windSpeed: 10,
      icon: '🌤️',
      desc: 'Комфортная погода',
      shortText: 'Комфортная погода'
    };
  }
  const d = weather.days?.[dayKey] || weather.days?.today || weather;
  const s = d.slots?.[timeSlot] || d.slots?.all;
  if (!s) {
    return {
      dayKey,
      timeSlot,
      dayTitle: d.dayTitle || 'Сегодня',
      slotLabel: 'весь день',
      temp: d.dayTemp ?? 20,
      dayTemp: d.dayTemp ?? 20,
      eveningTemp: d.eveningTemp ?? 18,
      effTemp: d.dayTemp ?? 20,
      rainProb: d.rainProb ?? 0,
      windSpeed: d.windSpeed ?? 10,
      icon: d.icon || '🌤️',
      desc: d.label || 'Погода',
      shortText: `${d.dayTemp ?? 20}°`
    };
  }

  const isWholeDay = timeSlot === 'all';
  const temp = isWholeDay ? d.dayTemp : s.temp;
  const eveningTemp = isWholeDay ? d.eveningTemp : s.temp;
  const feels = s.feelsLike ?? temp;
  const windSpeed = s.windSpeed ?? d.windSpeed ?? 0;
  // For dressing: respect cooler evening, current cold temp on today, and wind-chill feelsLike!
  let effTemp = isWholeDay ? Math.min(d.dayTemp, d.eveningTemp + 1, dayKey === 'today' ? d.nowTemp + 1 : 99) : s.temp;
  if (windSpeed >= 18 && feels < effTemp) {
    effTemp = Math.round((effTemp + feels) / 2);
  }
  const rainProb = s.rainProb ?? 0;
  const whenText = isWholeDay ? d.dayTitle : `${d.dayTitle} ${s.label}`;

  return {
    dayKey,
    timeSlot,
    dayTitle: d.dayTitle,
    dateStr: d.dateStr,
    slotLabel: s.label,
    temp,
    dayTemp: d.dayTemp,
    eveningTemp,
    effTemp,
    feelsLike: s.feelsLike ?? temp,
    rainProb,
    windSpeed,
    icon: s.icon || d.icon,
    desc: s.desc || d.label,
    shortText: isWholeDay
      ? `${d.dayTitle}: днём ${d.dayTemp}°, вечером ${d.eveningTemp}°${rainProb >= 35 ? ` · 💧${rainProb}%` : ''}`
      : `${whenText}: ${temp}°${rainProb >= 30 ? ` · 💧дождь ${rainProb}%` : ''}${windSpeed >= 22 ? ` · ветер ${windSpeed} км/ч` : ''}`
  };
}

export async function fetchWeather(lat = 32.0171, lon = 34.7454, city = 'Бат-Ям') {
  const url =
    `https://api.open-meteo.com/v1/forecast?latitude=${encodeURIComponent(lat)}&longitude=${encodeURIComponent(lon)}` +
    `&current=temperature_2m,apparent_temperature,weather_code,wind_speed_10m,precipitation` +
    `&hourly=temperature_2m,apparent_temperature,precipitation_probability,precipitation,weather_code,wind_speed_10m` +
    `&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max,weather_code,wind_speed_10m_max` +
    `&timezone=auto&forecast_days=2`;

  const res = await fetch(url);
  if (!res.ok) throw new Error('Не удалось загрузить погоду');
  const data = await res.json();

  const today = buildDayForecast(0, 'today', 'Сегодня', data, city);
  const tomorrow = buildDayForecast(1, 'tomorrow', 'Завтра', data, city);

  return {
    city,
    lat,
    lon,
    ...today,
    days: { today, tomorrow }
  };
}

export async function searchCity(query) {
  const q = String(query || '').trim();
  if (!q) return null;
  const url = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(q)}&count=1&language=ru&format=json`;
  const res = await fetch(url);
  if (!res.ok) return null;
  const data = await res.json();
  const hit = data?.results?.[0];
  if (!hit) return null;
  return {
    city: hit.name,
    lat: hit.latitude,
    lon: hit.longitude
  };
}

export function getBrowserLocation() {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) {
      reject(new Error('Геолокация не поддерживается'));
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => resolve({ lat: pos.coords.latitude, lon: pos.coords.longitude }),
      (err) => reject(err),
      { enableHighAccuracy: false, timeout: 8000, maximumAge: 600000 }
    );
  });
}
