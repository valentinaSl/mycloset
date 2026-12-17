// Live weather via Open-Meteo (free, no API key required)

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

export async function fetchWeather(lat = 32.0171, lon = 34.7454, city = 'Бат-Ям') {
  const url =
    `https://api.open-meteo.com/v1/forecast?latitude=${encodeURIComponent(lat)}&longitude=${encodeURIComponent(lon)}` +
    `&current=temperature_2m,apparent_temperature,weather_code,wind_speed_10m,precipitation` +
    `&hourly=temperature_2m,precipitation_probability,weather_code,wind_speed_10m` +
    `&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max` +
    `&timezone=auto&forecast_days=1`;

  const res = await fetch(url);
  if (!res.ok) throw new Error('Не удалось загрузить погоду');
  const data = await res.json();

  const cur = data.current || {};
  const hourly = data.hourly || {};
  const daily = data.daily || {};

  const temps = hourly.temperature_2m || [];
  const rains = hourly.precipitation_probability || [];
  const winds = hourly.wind_speed_10m || [];

  const avgSlice = (arr, from, to) => {
    const slice = arr.slice(from, to).filter((v) => typeof v === 'number');
    if (!slice.length) return null;
    return Math.round(slice.reduce((a, b) => a + b, 0) / slice.length);
  };

  const morningTemp = avgSlice(temps, 8, 12);
  const dayTemp = avgSlice(temps, 12, 17);
  const eveningTemp = avgSlice(temps, 18, 23);
  const maxRainProb = Math.max(
    ...(rains.slice(7, 23).filter((v) => typeof v === 'number')),
    daily.precipitation_probability_max?.[0] || 0
  );
  const maxWind = Math.round(Math.max(...(winds.slice(7, 23).filter((v) => typeof v === 'number')), cur.wind_speed_10m || 0));

  const wmo = decodeWmo(cur.weather_code);
  const nowTemp = Math.round(cur.temperature_2m ?? dayTemp ?? 20);
  const feelsLike = Math.round(cur.apparent_temperature ?? nowTemp);
  const minTemp = Math.round(daily.temperature_2m_min?.[0] ?? Math.min(morningTemp ?? nowTemp, eveningTemp ?? nowTemp));
  const maxTemp = Math.round(daily.temperature_2m_max?.[0] ?? Math.max(dayTemp ?? nowTemp, nowTemp));

  const tips = [];
  if (maxRainProb >= 35) tips.push(`дождь ${maxRainProb}%`);
  if (maxWind >= 22) tips.push(`ветер ${maxWind} км/ч`);
  if (dayTemp !== null && eveningTemp !== null && dayTemp - eveningTemp >= 5) {
    tips.push('вечером заметно свежее — бери слой');
  }

  return {
    city,
    lat,
    lon,
    nowTemp,
    feelsLike,
    minTemp,
    maxTemp,
    morningTemp: morningTemp ?? nowTemp,
    dayTemp: dayTemp ?? maxTemp,
    eveningTemp: eveningTemp ?? minTemp,
    rainProb: Math.round(maxRainProb),
    windSpeed: maxWind,
    icon: wmo.icon,
    label: wmo.label,
    summary: `${city}: сейчас ${nowTemp}°C (${wmo.label.toLowerCase()}), днём до ${maxTemp}°C, вечером около ${eveningTemp ?? minTemp}°C${maxRainProb >= 30 ? `, риск дождя ${maxRainProb}%` : ''}${maxWind >= 20 ? `, ветер ${maxWind} км/ч` : ''}`,
    advice: tips.join(' · ') || 'Ровная приятная погода'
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
