import {
  getCurrentUser,
  onAuthChange,
  signInEmail,
  signUpEmail,
  signOut,
  fetchItems,
  createItem,
  updateItem,
  deleteItem,
  clearAllLaundry,
  markItemsWorn,
  uploadItemImage,
  resolveImageUrls,
  fetchOutfits,
  saveOutfit,
  deleteOutfit,
  fetchProfile,
  upsertProfile
} from './api.js';
import { fetchWeather, getWeatherSlice, searchCity, getBrowserLocation } from './weather.js';
import { compressPhoto, softPolishOriginal } from './studio.js';

// Register PWA Service Worker with auto-refresh when a new version activates
if ('serviceWorker' in navigator) {
  let swRefreshing = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (swRefreshing) return;
    swRefreshing = true;
    window.location.reload();
  });
  window.addEventListener('load', () => {
    navigator.serviceWorker
      .register('./sw.js')
      .then((reg) => {
        reg.update().catch(() => {});
      })
      .catch(() => {});
  });
}

const CAT_LABELS = {
  top: 'Верх',
  bottom: 'Низ',
  dress: 'Платье',
  outerwear: 'Верхняя',
  shoes: 'Обувь',
  bag: 'Сумка',
  accessory: 'Детали'
};

const WARMTH_LABELS = {
  1: '☀️ Жара (26°+)',
  2: '🌤️ Тепло (20–26°)',
  3: '🍃 Прохладно (14–20°)',
  4: '🧥 Холодно (8–14°)',
  5: '❄️ Мороз (<8°)'
};

const WARMTH_SHORT = {
  1: '☀️ Жара',
  2: '🌤️ Тепло',
  3: '🍃 Прохладно',
  4: '🧥 Холодно',
  5: '❄️ Мороз'
};

function getWearCounterBadge(it) {
  const maxW = Number(it.max_wears ?? 2);
  if (maxW <= 0 || it.in_laundry) return '';
  const cur = Number(it.wears_since_wash || 0);
  const left = Math.max(0, maxW - cur);
  return `<span class="wear-pill ${left <= 1 ? 'due' : ''}" title="Надето после стирки: ${cur} из ${maxW}">${cur}/${maxW} 🫧</span>`;
}

const state = {
  user: null,
  isDemo: false,
  profile: null,
  items: [],
  imageUrls: {}, // image_path -> signed or object URL
  outfits: [],
  outfitHistory: [],
  outfitIndex: -1,
  swapTried: {},
  stylistNote: '',
  weather: null,
  selectedDay: 'today',
  selectedSlot: 'all',
  hasAiKey: false,
  aiChecked: false,

  activeTab: 'today',
  occasion: 'универ',
  moodColor: '',
  glassesMode: 'auto', // 'auto' (mandatory for uni) | 'on' (always with optical glasses) | 'off' (without optical glasses)
  anchorItemId: null,
  closetCat: 'all',
  closetSub: 'all',
  closetQuery: '',
  ideasMode: 'capsule_gaps',
  ideasFilter: 'all',
  ideasSummary: '',
  ideasResults: [],

  // Active add-item flow draft
  draft: null
};

const $ = (id) => document.getElementById(id);

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

let toastTimer = null;
function showToast(msg, ms = 2600) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), ms);
}

function getItemImg(item) {
  return item?.polished_image_data || state.imageUrls[item?.image_path] || '';
}

function getItemImg2(item) {
  return item?.polished_image_data_2 || (item?.image_path_2 ? state.imageUrls[item.image_path_2] : '') || '';
}

function hasSecondPhoto(item) {
  return Boolean(item?.polished_image_data_2 || item?.image_path_2);
}

function formatDaysAgo(iso) {
  if (!iso) return 'недавно';
  const diffMs = Date.now() - new Date(iso).getTime();
  const days = Math.floor(diffMs / 86400000);
  if (days <= 0) return 'сегодня';
  if (days === 1) return 'вчера';
  return `${days} дн. назад`;
}

// -------- Modals --------

function openModal(id) {
  $(id)?.classList.remove('hidden');
}

function closeModal(id) {
  $(id)?.classList.add('hidden');
}

document.querySelectorAll('[data-close-modal]').forEach((btn) => {
  btn.addEventListener('click', () => closeModal(btn.dataset.closeModal));
});

document.querySelectorAll('.sheet-backdrop').forEach((bd) => {
  bd.addEventListener('click', (e) => {
    if (e.target === bd) bd.classList.add('hidden');
  });
});

// -------- Auth UI --------

let authMode = 'login';

$('auth-mode-tabs').addEventListener('click', (e) => {
  const btn = e.target.closest('[data-auth-mode]');
  if (!btn) return;
  authMode = btn.dataset.authMode;
  document.querySelectorAll('[data-auth-mode]').forEach((b) =>
    b.classList.toggle('active', b.dataset.authMode === authMode)
  );
  $('auth-submit-btn').textContent = authMode === 'login' ? 'Войти в шкаф' : 'Создать аккаунт';
  $('auth-error').classList.add('hidden');
  $('auth-info').classList.add('hidden');
});

$('auth-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const email = $('auth-email').value.trim();
  const password = $('auth-password').value;
  const errEl = $('auth-error');
  const infoEl = $('auth-info');
  const submitBtn = $('auth-submit-btn');

  errEl.classList.add('hidden');
  infoEl.classList.add('hidden');
  submitBtn.disabled = true;

  try {
    if (authMode === 'login') {
      await signInEmail(email, password);
    } else {
      const res = await signUpEmail(email, password);
      if (res?.user && !res?.session) {
        infoEl.textContent = 'Аккаунт создан! Проверь почту и перейди по ссылке подтверждения, затем войди.';
        infoEl.classList.remove('hidden');
      }
    }
  } catch (err) {
    const msg = String(err?.message || 'Ошибка входа');
    if (msg.includes('Invalid login credentials')) {
      errEl.textContent = 'Неверная почта или пароль';
    } else if (msg.includes('User already registered')) {
      errEl.textContent = 'Эта почта уже зарегистрирована — переключись на «Войти»';
    } else if (msg.includes('Email not confirmed')) {
      errEl.textContent = 'Подтверди почту по ссылке из письма, потом заходи';
    } else {
      errEl.textContent = msg;
    }
    errEl.classList.remove('hidden');
  } finally {
    submitBtn.disabled = false;
  }
});

// -------- Boot & Data Load --------

async function loadAllData() {
  if (!state.user) return;
  try {
    const [profile, items, outfits] = await Promise.all([
      fetchProfile(state.user.id),
      fetchItems(),
      fetchOutfits()
    ]);

    state.profile = profile;
    state.items = items;
    state.outfits = outfits;

    // Resolve signed URLs for closet photos (front + optional back) that don't yet have polished_image_data
    const paths = [];
    for (const i of items) {
      if (!i.polished_image_data && i.image_path) paths.push(i.image_path);
      if (!i.polished_image_data_2 && i.image_path_2) paths.push(i.image_path_2);
    }
    if (paths.length) {
      const urls = await resolveImageUrls(paths);
      Object.assign(state.imageUrls, urls);
    }

    renderAll();
    loadWeather();
  } catch (err) {
    console.error(err);
    showToast('Не удалось загрузить шкаф: ' + (err.message || 'ошибка сети'), 4000);
  }
}

function renderWeatherCard() {
  const w = state.weather;
  if (!w) return;
  const d = w.days?.[state.selectedDay] || w.days?.today || w;
  const slice = getWeatherSlice(w, state.selectedDay, state.selectedSlot);

  $('weather-city').textContent = w.city;
  $('weather-date-lbl').textContent = `${d.dayTitle}${d.dateStr ? ` · ${d.dateStr}` : ''}`;
  $('weather-desc').textContent =
    state.selectedSlot === 'all'
      ? `${slice.desc} · ощущается как ${slice.feelsLike}°${slice.rainProb >= 30 ? ` · дождь до ${slice.rainProb}%` : ''}`
      : `${slice.slotLabel}: ${slice.desc.toLowerCase()}${slice.rainProb >= 25 ? ` · дождь ${slice.rainProb}%` : ''}`;
  $('weather-icon').textContent = slice.icon;
  $('weather-temp').textContent = `${state.selectedSlot === 'all' ? d.nowTemp : slice.temp}°`;

  const fmtSlot = (t, r) => (r >= 30 ? `${t}° 💧${r}%` : `${t}°`);
  $('wt-all').textContent = fmtSlot(`${d.minTemp}–${d.maxTemp}`, d.rainProb);
  $('wt-morning').textContent = fmtSlot(d.morningTemp, d.morningRain);
  $('wt-day').textContent = fmtSlot(d.dayTemp, d.dayRain);
  $('wt-evening').textContent = fmtSlot(d.eveningTemp, d.eveningRain);
  $('weather-advice').textContent = `✨ ${d.advice}`;

  document.querySelectorAll('#day-switch [data-day]').forEach((b) =>
    b.classList.toggle('active', b.dataset.day === state.selectedDay)
  );
  document.querySelectorAll('#weather-slots [data-slot]').forEach((b) =>
    b.classList.toggle('active', b.dataset.slot === state.selectedSlot)
  );

  const heading = $('stylist-heading');
  if (heading) {
    const dayWord = state.selectedDay === 'tomorrow' ? 'завтра' : 'сегодня';
    const slotSuffix =
      state.selectedSlot === 'morning'
        ? ' утром'
        : state.selectedSlot === 'day'
        ? ' днём'
        : state.selectedSlot === 'evening'
        ? ' вечером'
        : '';
    heading.textContent = `Что надеть ${dayWord}${slotSuffix}`;
  }
}

async function loadWeather() {
  const lat = state.profile?.lat ?? 32.0171;
  const lon = state.profile?.lon ?? 34.7454;
  const city = state.profile?.city || 'Бат-Ям';
  $('weather-city').textContent = city;
  try {
    const w = await fetchWeather(lat, lon, city);
    state.weather = w;
    renderWeatherCard();
  } catch {
    $('weather-desc').textContent = 'Не удалось обновить погоду';
  }
}

$('day-switch')?.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-day]');
  if (!btn) return;
  state.selectedDay = btn.dataset.day;
  renderWeatherCard();
  if (state.outfitHistory.length) generateNextOutfit(true);
});

$('weather-slots')?.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-slot]');
  if (!btn) return;
  state.selectedSlot = btn.dataset.slot;
  renderWeatherCard();
  if (state.outfitHistory.length) generateNextOutfit(true);
});

function renderAiStatus() {
  const pill = $('ai-status-pill');
  const text = $('ai-status-text');
  if (!pill || !text) return;
  const qCount = state.items.filter((i) => i.needs_polish).length;
  if (qCount > 0) {
    pill.className = 'status-pill warn';
    text.textContent = `🪄 В очереди: ${qCount}`;
  } else {
    pill.className = 'status-pill ready';
    text.textContent = '✨ Шкаф готов';
  }
}

function renderAll() {
  renderAiStatus();
  renderCounts();
  renderTodayMeta();
  renderOutfits();
  renderSavedOutfits();
  renderCloset();
  renderLaundry();
  renderIdeas();
  renderWishlist();
}

function renderCounts() {
  const cleanCount = state.items.filter((i) => !i.in_laundry).length;
  const laundryCount = state.items.filter((i) => i.in_laundry).length;

  $('clean-count-badge').textContent =
    laundryCount > 0 ? `${cleanCount} чистых · ${laundryCount} в стирке` : `${cleanCount} чистых`;
  $('closet-total-badge').textContent = `${state.items.length} вещей`;
  $('laundry-count-pill').textContent = String(laundryCount);

  const navBadge = $('nav-laundry-badge');
  if (laundryCount > 0) {
    navBadge.textContent = String(laundryCount);
    navBadge.classList.remove('hidden');
  } else {
    navBadge.classList.add('hidden');
  }
}

// -------- Navigation Tabs --------

function switchTab(tab) {
  state.activeTab = tab;
  document.querySelectorAll('.tab-panel').forEach((p) => p.classList.toggle('active', p.id === `tab-${tab}`));
  document.querySelectorAll('.nav-item').forEach((n) => n.classList.toggle('active', n.dataset.tab === tab));
  const titles = { today: 'на сегодня', closet: 'мой шкаф', laundry: 'стирка', ideas: 'идеи и поиск' };
  $('topbar-subtitle').textContent = titles[tab] || 'мой шкаф';
  window.scrollTo(0, 0);
}

document.querySelectorAll('.nav-item').forEach((btn) => {
  btn.addEventListener('click', () => switchTab(btn.dataset.tab));
});

// -------- TAB 1: TODAY OUTFITS --------

$('occasion-chips').addEventListener('click', (e) => {
  const btn = e.target.closest('[data-occasion]');
  if (!btn) return;
  state.occasion = btn.dataset.occasion;
  document.querySelectorAll('[data-occasion]').forEach((b) =>
    b.classList.toggle('active', b.dataset.occasion === state.occasion)
  );
  if (state.outfitHistory.length) generateNextOutfit(true);
});

$('mood-color-chips')?.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-mood-color]');
  if (!btn) return;
  const col = btn.dataset.moodColor || '';
  state.moodColor = state.moodColor === col ? '' : col;
  document.querySelectorAll('#mood-color-chips [data-mood-color]').forEach((b) =>
    b.classList.toggle('active', (b.dataset.moodColor || '') === state.moodColor)
  );
  const lbl = $('mood-color-active-lbl');
  if (lbl) lbl.textContent = state.moodColor ? `(${state.moodColor})` : '(любой)';
  if (state.outfitHistory.length) generateNextOutfit(true);
});

$('glasses-mode-switch')?.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-glasses]');
  if (!btn) return;
  state.glassesMode = btn.dataset.glasses || 'auto';
  document.querySelectorAll('#glasses-mode-switch [data-glasses]').forEach((b) =>
    b.classList.toggle('active', b.dataset.glasses === state.glassesMode)
  );
  if (state.glassesMode === 'on' && !state.items.some((i) => !i.in_laundry && isOpticalGlasses(i))) {
    showToast('Добавь фото очков для зрения в шкаф — буду сразу ставить их в образ 👓', 3000);
  }
  if (state.outfitHistory.length) generateNextOutfit(true);
});

function renderTodayMeta() {
  const slot = $('anchor-preview-slot');
  const lbl = $('anchor-label');
  const clr = $('clear-anchor-btn');
  const anchor = state.items.find((i) => i.id === state.anchorItemId && !i.in_laundry);

  if (anchor) {
    const img = getItemImg(anchor);
    slot.innerHTML = img ? `<img src="${esc(img)}" alt="" />` : '✨';
    lbl.textContent = `Основа: ${anchor.name}`;
    clr.classList.remove('hidden');
  } else {
    state.anchorItemId = null;
    slot.textContent = '＋';
    lbl.textContent = 'Начать с конкретной вещи (необязательно)';
    clr.classList.add('hidden');
  }
}

$('pick-anchor-btn').addEventListener('click', () => {
  const clean = state.items.filter((i) => !i.in_laundry);
  const grid = $('anchor-picker-grid');
  if (!clean.length) {
    showToast('Сначала добавь пару вещей в шкаф 📷');
    return;
  }
  grid.innerHTML = clean
    .map(
      (it) => `
      <button type="button" class="mini-item-tile" data-pick-anchor="${esc(it.id)}">
        <img src="${esc(getItemImg(it))}" alt="${esc(it.name)}" loading="lazy" />
        <span>${esc(it.name)}</span>
      </button>`
    )
    .join('');
  openModal('anchor-modal');
});

$('anchor-picker-grid').addEventListener('click', (e) => {
  const tile = e.target.closest('[data-pick-anchor]');
  if (!tile) return;
  state.anchorItemId = tile.dataset.pickAnchor;
  renderTodayMeta();
  closeModal('anchor-modal');
});

$('clear-anchor-btn').addEventListener('click', () => {
  state.anchorItemId = null;
  renderTodayMeta();
});

// ============================================================================
// SMART STYLIST ENGINE v2 (100% local, zero paid APIs)
// - Hard wish/constraint parser ("без сумки", "не хочу каблуки", colors, styles)
// - Real weather awareness (Today/Tomorrow + Morning/Day/Evening + Rain/Cold)
// - Anti-absurd layering (NEVER 2 sweaters or 2 zip-ups or cardigan over hoodie)
// - Bag volume awareness (only iPad+water totes/shoppers for uni!)
// - 1 outfit at a time + "Другой образ" + single-item ↻ swap inside the outfit
// ============================================================================

const NEUTRAL_COLOR_HINTS = [
  'бел', 'молоч', 'крем', 'беж', 'чёрн', 'черн', 'сер', 'графит',
  'деним', 'голуб', 'синий', 'тёмно-син', 'темно-син', 'коричн', 'шоколад', 'хаки', 'песоч', 'слонов', 'айвори', 'экрю', 'кофей'
];

const COLOR_DICTIONARY = [
  { key: 'чёрный', stems: ['чёрн', 'черн'] },
  { key: 'белый', stems: ['бел'] },
  { key: 'молочный', stems: ['молоч', 'крем', 'бел', 'айвори'] },
  { key: 'бежевый', stems: ['беж', 'песоч', 'кэмел', 'кофей'] },
  { key: 'коричневый', stems: ['коричн', 'шоколад', 'какао'] },
  { key: 'серый', stems: ['сер', 'графит'] },
  { key: 'бордовый', stems: ['бордов', 'винн'] },
  { key: 'красный', stems: ['красн'] },
  { key: 'розовый', stems: ['розов', 'пудров'] },
  { key: 'тёмно-синий', stems: ['тёмно-син', 'темно-син'] },
  { key: 'синий', stems: ['син', 'деним'] },
  { key: 'голубой', stems: ['голуб'] },
  { key: 'зелёный', stems: ['зелён', 'зелен', 'оливк', 'фисташ', 'изумруд', 'хаки'] },
  { key: 'сиреневый', stems: ['сиренев', 'лилов', 'фиолет'] },
  { key: 'персиковый', stems: ['персик'] }
];

function itemHaystack(item) {
  return [
    item?.name,
    item?.subcategory,
    ...(item?.colors || []),
    ...(item?.styles || []),
    ...(item?.seasons || []),
    item?.fit,
    item?.notes
  ]
    .join(' ')
    .toLowerCase();
}

function isNeutralItem(item) {
  const cols = (item?.colors || []).map((c) => c.toLowerCase());
  if (!cols.length) return true;
  return cols.some((c) => NEUTRAL_COLOR_HINTS.some((n) => c.includes(n)));
}

function isShorts(it) {
  const s = `${it?.subcategory || ''} ${it?.name || ''}`.toLowerCase();
  return /шорт/.test(s);
}
function isSkirt(it) {
  const s = `${it?.subcategory || ''} ${it?.name || ''}`.toLowerCase();
  return /юбк/.test(s);
}
function isJeans(it) {
  const s = `${it?.subcategory || ''} ${it?.name || ''}`.toLowerCase();
  return /джинс/.test(s);
}
function isLeggings(it) {
  const s = `${it?.subcategory || ''} ${it?.name || ''}`.toLowerCase();
  return /легинс|лосин/.test(s);
}
function isPants(it) {
  const s = `${it?.subcategory || ''} ${it?.name || ''}`.toLowerCase();
  return /брюк|штан/.test(s);
}
function isHeels(it) {
  const s = `${it?.subcategory || ''} ${it?.name || ''} ${it?.notes || ''}`.toLowerCase();
  return /каблук|туфл|слингбэк|шпильк|ботильон/.test(s);
}
function isRainBoots(it) {
  const s = `${it?.subcategory || ''} ${it?.name || ''}`.toLowerCase();
  return /резинов|сапог/.test(s);
}
function isSneakerOrKeds(it) {
  const s = `${it?.subcategory || ''} ${it?.name || ''}`.toLowerCase();
  return /кроссов|кед|converse|new balance|adidas/.test(s);
}
function isCanvasOrMeshShoe(it) {
  const s = `${it?.subcategory || ''} ${it?.name || ''} ${it?.notes || ''}`.toLowerCase();
  return /кед|converse|сетчат|adidas/.test(s);
}
function isHeavyTop(it) {
  const sub = (it?.subcategory || '').toLowerCase();
  const nm = (it?.name || '').toLowerCase();
  return it?.category === 'top' && (/свитер|свитшот|худи/.test(sub) || /свитер|свитшот|худи/.test(nm));
}
function isTrueCoatOrJacket(it) {
  const sub = (it?.subcategory || '').toLowerCase();
  const nm = (it?.name || '').toLowerCase();
  return (
    it?.category === 'outerwear' &&
    (/куртк|полупальт|пальт|тренч|бомбер|пуховик|кожанк|дублёнк/.test(sub) ||
      /куртк|полупальт|пальт|тренч|бомбер|пуховик/.test(nm))
  );
}
function isBlazer(it) {
  const sub = (it?.subcategory || '').toLowerCase();
  const nm = (it?.name || '').toLowerCase();
  return it?.category === 'outerwear' && (/пиджак|жакет/.test(sub) || /пиджак|жакет/.test(nm));
}
function isCardigan(it) {
  const sub = (it?.subcategory || '').toLowerCase();
  const nm = (it?.name || '').toLowerCase();
  return /кардиган/.test(sub) || /кардиган/.test(nm);
}
function isZipUp(it) {
  const sub = (it?.subcategory || '').toLowerCase();
  const nm = (it?.name || '').toLowerCase();
  return /зип|худи/.test(sub) || /зипк|молнии/.test(nm);
}
function isMidLayer(it) {
  return it?.category === 'outerwear' && !isTrueCoatOrJacket(it);
}
function isColdOnlyAccessory(it) {
  const s = `${it?.subcategory || ''} ${it?.name || ''}`.toLowerCase();
  return /шарф|шапк|бини|перчат|варежк/.test(s);
}
function isOpticalGlasses(it) {
  if (!it || it.category !== 'accessory') return false;
  const s = `${it?.subcategory || ''} ${it?.name || ''} ${it?.notes || ''}`.toLowerCase();
  if (/солнц|солнеч|тёмн[а-яё]*\s+очк|темн[а-яё]*\s+очк/.test(s)) return false;
  return /очки?\s+для\s+зрен|для\s+зрен|оптическ|диоптр|прозрачн[а-яё]*\s+очк|очки\s+в\s+универ|зрение/.test(s);
}
function isSunGlasses(it) {
  if (!it || it.category !== 'accessory') return false;
  const s = `${it?.subcategory || ''} ${it?.name || ''} ${it?.notes || ''}`.toLowerCase();
  return /очк/.test(s) && !isOpticalGlasses(it);
}
function isSunAccessory(it) {
  const s = `${it?.subcategory || ''} ${it?.name || ''}`.toLowerCase();
  return isSunGlasses(it) || /кепк|бейсболк|панам/.test(s);
}
function isPerfume(it) {
  const s = `${it?.subcategory || ''} ${it?.name || ''} ${it?.notes || ''}`.toLowerCase();
  return it?.category === 'accessory' && /парфюм|духи|духов|аромат|мист|туалетн[а-яё]*\s+вод/.test(s);
}
const PERFUME_FAMILIES = [
  { key: 'sweet', label: 'сладкий', re: /(?:^|[^а-яa-z])сладк|ванил|карамел|гурман|шоколад|пралин|мёд|мед(?:ов)?|кокос|зефир|сахар|тонка|десерт|тёпл|тепл|приторн/ },
  { key: 'fresh', label: 'свежий', re: /несладк|не\s+сладк|свеж|цитрус|лимон|бергамот|мандарин|апельсин|грейпфрут|зелён|зелен|чай|акват|морск|озон|дожд|трав|мят|прохлад/ },
  { key: 'floral', label: 'цветочный', re: /цветоч|роз[аыуе]|пион|жасмин|сирен|лаванд|орхиде|флёрдоранж|флердоранж|магнол|лилия|гарден|нежн|романтич/ },
  { key: 'fruity', label: 'фруктовый', re: /фрукт|ягод|вишн|персик|груш|яблок|малин|смородин|инжир|манго|слив|гранат|клубник|ежевик|абрикос/ },
  { key: 'woody', label: 'древесный', re: /древес|дерев|сандал|кедр|ветивер|уд(?:ов)?|мох|мхов|кожан|кожа|замш|табак|дым|пачул|хво[йя]|унисекс|строг|дерзк/ },
  { key: 'spicy', label: 'пряный', re: /прян|восточ|амбр|кориц|кардамон|перец|перц|шафран|ладан|смол|тяжёл|тяжел|шлейф|секси|вечер|насыщен|глубок/ },
  { key: 'powdery', label: 'пудровый', re: /пудр|мускус|чист[а-яё]*\s+кож|кремов|хлопк|мыльн|кашемир|уютн|мягк|ирис|телесн|после\s+душ|чист[а-яё]*\s+аромат/ },
  { key: 'morphing', label: 'меняющийся', re: /меня[а-яё]*\s+запах|меняет|меняющ|раскрыва|переход|трансформ|хамелеон|сначала\b.*\bпотом/ }
];
function getPerfumeProfile(it) {
  const hay = itemHaystack(it);
  const explicitNonSweet = /несладк|не\s+сладк/.test(hay);
  const fams = new Set();
  for (const f of PERFUME_FAMILIES) {
    if (f.key === 'sweet' && explicitNonSweet) continue;
    if (f.re.test(hay)) fams.add(f.key);
  }
  if (explicitNonSweet) fams.add('fresh');
  return fams;
}
function isStyleDetailAccessory(it) {
  return it?.category === 'accessory' && !isColdOnlyAccessory(it) && !isPerfume(it) && !isOpticalGlasses(it);
}
function getAccessorySubSlot(it) {
  if (!it || it.category !== 'accessory') return 'other';
  if (isPerfume(it)) return 'perfume';
  if (isOpticalGlasses(it)) return 'optical_glasses';
  if (isColdOnlyAccessory(it)) return 'cold';
  const s = `${it?.subcategory || ''} ${it?.name || ''} ${it?.notes || ''}`.toLowerCase();
  if (/резинк|крабик|заколк|ободок|бант|лент|шпильк/.test(s)) return 'hair';
  if (/серьг|сереж|серёж|гвоздик|хуп|кафф/.test(s)) return 'earrings';
  if (/цепочк|колье|подвеск|чокер|кулон|ожерел/.test(s)) return 'neck';
  if (/браслет|часы|часик/.test(s)) return 'wrist';
  if (/кольц|колечк/.test(s)) return 'rings';
  if (/ремен|ремн|пояс/.test(s)) return 'belt';
  if (/очк/.test(s)) return 'sunglasses';
  if (/кепк|бейсболк|панам|берет/.test(s)) return 'headwear';
  if (/носк|гольф|колгот/.test(s)) return 'socks';
  if (/блеск|помад|бальзам|тинт/.test(s)) return 'beauty';
  return 'other';
}
function getOutfitVibeProfile(pieces, occasion) {
  const hay = pieces.map((p) => itemHaystack(p)).join(' ');
  const styles = new Set(pieces.flatMap((p) => (p.styles || []).map((x) => String(x).toLowerCase())));
  const hasDress = pieces.some((p) => p.category === 'dress');
  const hasHeels = pieces.some((p) => p.category === 'shoes' && isHeels(p));
  const hasBlazer = pieces.some(isBlazer);
  const hasSport =
    occasion === 'спорт' ||
    pieces.some((p) => isLeggings(p) || /спорт/.test((p.subcategory || '').toLowerCase()));
  const hasEdgy = /кожанк|кожан|бомбер|ботильон|цеп|гранж|рок|y2k/.test(hay);
  const hasRomantic =
    hasDress ||
    hasHeels ||
    occasion === 'свидание' ||
    occasion === 'выход' ||
    styles.has('романтичный') ||
    styles.has('нарядный') ||
    /сатин|кружев|шифон|шелк|шёлк|корсет/.test(hay);
  const hasBusiness = occasion === 'деловая' || hasBlazer || /рубашк|костюмн|палаццо/.test(hay);
  const hasCozy = /свитер|кардиган|шарф|полупальт|зипк|свитшот|джинс/.test(hay);
  const metal = /золот/.test(hay) ? 'gold' : /серебр/.test(hay) ? 'silver' : null;
  const accentColors = new Set(
    pieces
      .filter((p) => p.category !== 'accessory')
      .flatMap((p) => p.colors || [])
      .map((x) => String(x).toLowerCase().trim())
      .filter((col) => col && !NEUTRAL_COLOR_HINTS.some((n) => col.includes(n)))
  );
  return { hay, styles, hasDress, hasHeels, hasBlazer, hasSport, hasEdgy, hasRomantic, hasBusiness, hasCozy, metal, accentColors };
}
function accessoryFitsOutfitContext(acc, pieces, occasion, slice) {
  if (!acc || acc.category !== 'accessory' || isPerfume(acc) || isOpticalGlasses(acc)) return true;
  const hay = itemHaystack(acc);
  const slot = getAccessorySubSlot(acc);
  const v = getOutfitVibeProfile(pieces, occasion);

  // Never sunglasses at night or in rain (optical glasses are exempt above!)
  if (slot === 'sunglasses' && ((slice?.rainProb ?? 0) >= 35 || state.selectedSlot === 'evening')) return false;
  // Never belt on sport leggings / sport occasion / dresses without waist loops
  if (slot === 'belt' && (v.hasSport || v.hasDress || pieces.some(isLeggings))) return false;
  // Never baseball cap / sporty socks on date, going out, business, dress, or heels
  if ((slot === 'headwear' && /кепк|бейсболк|панам/.test(hay)) || (slot === 'socks' && /спорт|полос/.test(hay))) {
    if (v.hasDress || v.hasHeels || occasion === 'свидание' || occasion === 'выход' || occasion === 'деловая') return false;
  }
  // Never formal/glam evening jewelry or velvet bows on sport
  if (v.hasSport && /вечерн|нарядн|жемчуг|страз|бант|бархат|висяч|колье|чокер|каблук/.test(hay)) return false;
  // Never overly sporty hair ties / gym gear on date, going out, business, or dress
  if ((v.hasDress || v.hasHeels || occasion === 'свидание' || occasion === 'выход' || occasion === 'деловая') && /спорт|трениров|зал|резин[а-яё]*\s+спорт/.test(hay)) return false;
  return true;
}
function isWaterResistantBag(it) {
  const s = `${it?.name || ''} ${it?.subcategory || ''} ${it?.notes || ''}`.toLowerCase();
  return /кожан|водоотталк|hedgren|рюкзак/.test(s) && !/хлопк|тканев/.test(s);
}

// Bag volume: 'large' (fits iPad + water for uni), 'medium' (mini-backpack), 'small' (phone/keys/wallet)
function getBagVolume(it) {
  if (!it || it.category !== 'bag') return 'small';
  const sub = (it.subcategory || '').toLowerCase();
  const nm = (it.name || '').toLowerCase();
  if (/мини|багет|полумесяц|клатч/.test(sub) || /мини-сумк|багет|полумесяц|клатч/.test(nm)) {
    return 'small';
  }
  if (/мини-рюкзак/.test(nm)) return 'medium';
  if (/шоппер|сумка-тоут|тоут|рюкзак/.test(sub) || /шоппер|тоут|рюкзак/.test(nm)) {
    return 'large';
  }
  return 'medium';
}

function isLayerConflict(existingPieces, candidate) {
  if (!candidate) return true;
  for (const ex of existingPieces) {
    if (!ex || ex.id === candidate.id) continue;
    // Never two items of same primary slot (outerwear allows mid + coat; accessories allow scarf + perfume + optical glasses + distinct detail sub-slots!)
    if (ex.category === candidate.category && candidate.category !== 'outerwear') {
      if (candidate.category === 'accessory') {
        if (isPerfume(ex) && isPerfume(candidate)) return true;
        if (isOpticalGlasses(ex) && isOpticalGlasses(candidate)) return true;
        if (isColdOnlyAccessory(ex) && isColdOnlyAccessory(candidate)) return true;
        if (isStyleDetailAccessory(ex) && isStyleDetailAccessory(candidate)) {
          return getAccessorySubSlot(ex) === getAccessorySubSlot(candidate);
        }
        continue;
      }
      return true;
    }
    // Never dress + top/bottom
    if ((ex.category === 'dress' && (candidate.category === 'top' || candidate.category === 'bottom')) ||
        (candidate.category === 'dress' && (ex.category === 'top' || ex.category === 'bottom'))) {
      return true;
    }
    // NEVER two sweaters / sweater + cardigan / sweater + zip-up / sweater + blazer!
    if (isHeavyTop(ex) && (isHeavyTop(candidate) || isMidLayer(candidate))) return true;
    if (isHeavyTop(candidate) && (isHeavyTop(ex) || isMidLayer(ex))) return true;
    // NEVER two mid-layers (e.g. zip-up + zip-up, cardigan + zip-up, blazer + cardigan, blazer + blazer)
    if (isMidLayer(ex) && isMidLayer(candidate)) return true;
    // NEVER two coats/jackets
    if (isTrueCoatOrJacket(ex) && isTrueCoatOrJacket(candidate)) return true;
  }
  return false;
}

function parseMoodConstraints(rawText) {
  const raw = String(rawText || '').trim().toLowerCase().replace(/ё/g, 'е');
  const c = {
    raw,
    forbidBag: false,
    forbidHeels: false,
    forbidDress: false,
    forbidShorts: false,
    forbidSkirt: false,
    forbidJeans: false,
    forbidPants: false,
    forbidLeggings: false,
    forbidBlazer: false,
    forbidJacket: false,
    forbidCardigan: false,
    forbidZip: false,
    forbidSweater: false,
    forbidOuter: false,
    forbidSneakers: false,
    forbidRainBoots: false,
    forbidAccessory: false,
    forbidPerfume: false,
    forbidGlasses: false,
    forbidOversize: false,
    forbidColors: new Set(),

    requireDress: false,
    requireJeans: false,
    requireShorts: false,
    requireLeggings: false,
    requirePants: false,
    requireHeels: false,
    requireSneakers: false,
    requireRainBoots: false,
    requireBlazer: false,
    requireJacket: false,
    requireCardigan: false,
    requireZip: false,
    requireSweater: false,
    requireBigBag: false,
    requireSmallBag: false,
    requireScarf: false,
    requireBag: false,
    requireGlasses: false,
    wantSweetPerfume: false,
    wantFreshPerfume: false,
    wantPerfumeFamilies: new Set(),
    forbidPerfumeFamilies: new Set(),
    rawWishWords: [],
    wantColors: new Set(),
    wantStyles: new Set(),
    wantWarmer: false,
    wantLighter: false,
    badges: []
  };

  if (!raw) return c;

  // Step 1: Extract ALL negated clauses FIRST and strip them so negated nouns never trigger positive matches!
  let posText = raw;
  const negPattern = /(?:^|[\s,;.!?])(?:без|не\s+хочу|не\s+надо|не\s+нужн[аоы]?|не\s+надева[а-яё]*|убери|убрать|кроме|никак(?:их|ого|ой|ую)?|только\s+не)\s+([^,.;!?]+)/g;
  const negChunks = [];
  posText = posText.replace(negPattern, (match, clause) => {
    negChunks.push(clause.trim());
    return ' ';
  });

  // Also catch reversed negation like "сумку не хочу / каблуки не надо"
  const revNegPattern = /([а-яa-z-]+)\s+(?:не\s+хочу|не\s+надо|не\s+нужн[аоы]?|убери|не\s+беру)/g;
  posText = posText.replace(revNegPattern, (match, noun) => {
    negChunks.push(noun.trim());
    return ' ';
  });

  const negAll = negChunks.join(' ');
  if (negAll) {
    if (/сумк|сумочк|рюкзак|шоппер|багет|тоут|клатч/.test(negAll)) { c.forbidBag = true; c.badges.push('без сумки'); }
    if (/каблук|шпильк|туфл|слингбэк|ботильон/.test(negAll)) { c.forbidHeels = true; c.badges.push('без каблуков'); }
    if (/плать/.test(negAll)) { c.forbidDress = true; c.badges.push('без платья'); }
    if (/шорт/.test(negAll)) { c.forbidShorts = true; c.badges.push('без шорт'); }
    if (/юбк/.test(negAll)) { c.forbidSkirt = true; c.badges.push('без юбки'); }
    if (/джинс/.test(negAll)) { c.forbidJeans = true; c.badges.push('без джинсов'); }
    if (/брюк|штан/.test(negAll)) { c.forbidPants = true; c.badges.push('без брюк'); }
    if (/лосин|легинс/.test(negAll)) { c.forbidLeggings = true; c.badges.push('без лосин'); }
    if (/пиджак|жакет/.test(negAll)) { c.forbidBlazer = true; c.badges.push('без пиджака'); }
    if (/куртк|пальт|бомбер|полупальт/.test(negAll)) { c.forbidJacket = true; c.badges.push('без куртки'); }
    if (/кардиган/.test(negAll)) { c.forbidCardigan = true; c.badges.push('без кардигана'); }
    if (/зипк|худи/.test(negAll)) { c.forbidZip = true; c.badges.push('без зипки'); }
    if (/свитер|свитшот/.test(negAll)) { c.forbidSweater = true; c.badges.push('без свитера'); }
    if (/верхн|слоя|слоев|накидк/.test(negAll)) { c.forbidOuter = true; c.badges.push('без верхнего слоя'); }
    if (/кроссов|кед/.test(negAll)) { c.forbidSneakers = true; c.badges.push('без кроссовок'); }
    if (/сапог|резинов/.test(negAll)) { c.forbidRainBoots = true; c.badges.push('без сапог'); }
    if (/шарф|аксессуар/.test(negAll)) { c.forbidAccessory = true; c.badges.push('без аксессуаров'); }
    if (/очк/.test(negAll) && !/солнц|солнеч/.test(negAll)) { c.forbidGlasses = true; c.badges.push('без очков'); }
    if (/дух|парфюм|аромат|запах/.test(negAll)) {
      let matchedSpecific = false;
      for (const f of PERFUME_FAMILIES) {
        if (f.re.test(negAll)) {
          c.forbidPerfumeFamilies.add(f.key);
          c.badges.push(`без ${f.label}`);
          matchedSpecific = true;
        }
      }
      if (c.forbidPerfumeFamilies.has('sweet')) c.wantFreshPerfume = true;
      if (!matchedSpecific) {
        c.forbidPerfume = true;
        c.badges.push('без духов');
      }
    } else {
      for (const f of PERFUME_FAMILIES) {
        if (f.key === 'sweet' && /приторн|сладк/.test(negAll)) {
          c.forbidPerfumeFamilies.add('sweet');
          c.badges.push('не сладкий');
        } else if (f.key === 'spicy' && /тяжёл|тяжел|душн|резк/.test(negAll)) {
          c.forbidPerfumeFamilies.add('spicy');
          c.badges.push('без тяжёлых духов');
        }
      }
    }
    if (/оверсайз/.test(negAll)) { c.forbidOversize = true; c.badges.push('без оверсайза'); }
    for (const col of COLOR_DICTIONARY) {
      if (col.stems.some((st) => negAll.includes(st.replace(/ё/g, 'е')))) {
        c.forbidColors.add(col.key);
        c.badges.push(`без ${col.key}`);
      }
    }
  }

  // Implicit flat-shoe comfort phrases
  if (/много\s+ходит|удобн[а-яё]*\s+обув|на\s+плоск|плоск[а-яё]*\s+ход|без\s+усталост/.test(raw)) {
    if (!c.forbidHeels) c.badges.push('удобная обувь');
    c.forbidHeels = true;
  }

  // Step 2: Positive requirements from the remaining (non-negated) text
  if (/плать/.test(posText) && !c.forbidDress) { c.requireDress = true; c.badges.push('платье'); }
  if (/джинс/.test(posText) && !c.forbidJeans) { c.requireJeans = true; c.badges.push('джинсы'); }
  if (/шорт/.test(posText) && !c.forbidShorts) { c.requireShorts = true; c.badges.push('шорты'); }
  if (/лосин|легинс/.test(posText) && !c.forbidLeggings) { c.requireLeggings = true; c.badges.push('лосины'); }
  if (/брюк|штан/.test(posText) && !c.forbidPants) { c.requirePants = true; c.badges.push('брюки'); }
  if (/каблук|туфл|слингбэк|ботильон/.test(posText) && !c.forbidHeels) { c.requireHeels = true; c.badges.push('на каблуке'); }
  if (/кроссов|кед|конверс|нью\s*баланс|адидас/.test(posText) && !c.forbidSneakers) { c.requireSneakers = true; c.badges.push('кроссовки/кеды'); }
  if (/резинов|сапог/.test(posText) && !c.forbidRainBoots) { c.requireRainBoots = true; c.badges.push('резиновые сапоги'); }
  if (/пиджак|жакет/.test(posText) && !c.forbidBlazer) { c.requireBlazer = true; c.badges.push('пиджак'); }
  if (/куртк|кожанк|бомбер|полупальт|пальт/.test(posText) && !c.forbidJacket) { c.requireJacket = true; c.badges.push('куртка/пальто'); }
  if (/кардиган/.test(posText) && !c.forbidCardigan) { c.requireCardigan = true; c.badges.push('кардиган'); }
  if (/зипк|худи/.test(posText) && !c.forbidZip) { c.requireZip = true; c.badges.push('зипка'); }
  if (/свитер|свитшот/.test(posText) && !c.forbidSweater) { c.requireSweater = true; c.badges.push('свитер/свитшот'); }
  if (/шарф/.test(posText) && !c.forbidAccessory) { c.requireScarf = true; c.badges.push('шарф'); }
  if (/(?:с\s+очками|в\s+очках|очки\s+для\s+зрен|очки\b)/.test(posText) && !/солнц|солнеч/.test(posText) && !c.forbidGlasses) { c.requireGlasses = true; c.badges.push('с очками'); }

  if (!c.forbidBag) {
    if (/айпад|ipad|больш[а-яё]*\s+сумк|вместительн|шоппер|рюкзак|тоут|с\s+ноут/.test(posText)) {
      c.requireBigBag = true;
      c.requireBag = true;
      c.badges.push('вместительная сумка');
    } else if (/маленьк[а-яё]*\s+сум|мини-сум|сумочк|багет|клатч/.test(posText)) {
      c.requireSmallBag = true;
      c.requireBag = true;
      c.badges.push('мини-сумка');
    } else if (/с\s+сумк/.test(posText)) {
      c.requireBag = true;
    }
  }

  for (const col of COLOR_DICTIONARY) {
    if (c.forbidColors.has(col.key)) continue;
    if (col.stems.some((st) => posText.includes(st.replace(/ё/g, 'е')))) {
      c.wantColors.add(col.key);
      c.badges.push(col.key);
    }
  }

  if (/сладк[а-яё]*\s*(?:запах|аромат|дух|парфюм)|(?:запах|аромат|дух|парфюм)[а-яё]*\s+сладк|сладеньк/.test(posText)) {
    c.wantSweetPerfume = true;
    c.wantPerfumeFamilies.add('sweet');
    c.badges.push('сладкий аромат');
  }
  if (/несладк|свеж[а-яё]*\s*(?:запах|аромат|дух|парфюм)|(?:запах|аромат|дух|парфюм)[а-яё]*\s+свеж|цитрус|чист[а-яё]*\s*аромат/.test(posText)) {
    c.wantFreshPerfume = true;
    c.wantPerfumeFamilies.add('fresh');
    c.badges.push('свежий аромат');
  }
  for (const f of PERFUME_FAMILIES) {
    if (f.key === 'sweet' || f.key === 'fresh') continue;
    if (f.re.test(posText) && !c.forbidPerfumeFamilies.has(f.key)) {
      c.wantPerfumeFamilies.add(f.key);
      if (/дух|парфюм|аромат|запах|цветоч|фрукт|древес|прян|пудр|вишн|ванил|мускус|уд|кожа|табак|инжир|меняет|раскрыва/.test(posText)) {
        c.badges.push(`аромат: ${f.label}`);
      }
    }
  }
  // Keep arbitrary user wish words (>=4 letters) so custom perfume notes like "инжир", "дождь", "море" match directly!
  c.rawWishWords = posText
    .split(/[^а-яa-z0-9-]+/i)
    .map((w) => w.trim())
    .filter((w) => w.length >= 4 && !/^(хочу|надо|очень|сегодня|завтра|вечером|утром|днем|образ|вещи|можно|какой|чтобы|типа|просто|аромат|духи|духов|парфюм|запах)$/.test(w));
  if (/оверсайз|свободн/.test(posText) && !c.forbidOversize) c.wantStyles.add('оверсайз');
  if (/уютн|мягк/.test(posText)) c.wantStyles.add('уютный');
  if (/нарядн|вечерн|элегант|красив|строг/.test(posText)) c.wantStyles.add('нарядный');
  if (/романтич|нежн|женствен/.test(posText)) c.wantStyles.add('романтичный');
  if (/спорт|зал|трениров/.test(posText)) c.wantStyles.add('спорт');
  if (/минимал|баз/.test(posText)) c.wantStyles.add('минимализм');
  if (/притален|облега/.test(posText)) c.wantStyles.add('приталенный');
  if (/потепл|тепл|мерзн|холодн/.test(posText)) c.wantWarmer = true;
  if (/полегч|жарк|легк/.test(posText)) c.wantLighter = true;

  c.badges = [...new Set(c.badges)].slice(0, 6);
  return c;
}

function passesHardConstraints(item, c, weatherSlice, occasion) {
  const hay = itemHaystack(item);

  // 1. User explicit forbids (HIGHEST PRIORITY!)
  if (c.forbidBag && item.category === 'bag') return false;
  if (c.forbidHeels && item.category === 'shoes' && isHeels(item)) return false;
  if (c.forbidDress && item.category === 'dress') return false;
  if (c.forbidShorts && isShorts(item)) return false;
  if (c.forbidSkirt && isSkirt(item)) return false;
  if (c.forbidJeans && isJeans(item)) return false;
  if (c.forbidPants && isPants(item)) return false;
  if (c.forbidLeggings && isLeggings(item)) return false;
  if (c.forbidBlazer && isBlazer(item)) return false;
  if (c.forbidJacket && isTrueCoatOrJacket(item)) return false;
  if (c.forbidCardigan && isCardigan(item)) return false;
  if (c.forbidZip && isZipUp(item)) return false;
  if (c.forbidSweater && isHeavyTop(item)) return false;
  if (c.forbidOuter && item.category === 'outerwear') return false;
  if (c.forbidSneakers && item.category === 'shoes' && isSneakerOrKeds(item)) return false;
  if (c.forbidRainBoots && item.category === 'shoes' && isRainBoots(item)) return false;
  if (c.forbidAccessory && item.category === 'accessory' && !isPerfume(item) && !isOpticalGlasses(item)) return false;
  if (c.forbidPerfume && isPerfume(item)) return false;
  if ((c.forbidGlasses || state.glassesMode === 'off') && isOpticalGlasses(item) && !c.requireGlasses) return false;
  if (c.forbidOversize && (item.fit === 'оверсайз' || (item.styles || []).includes('оверсайз'))) return false;

  if (c.forbidColors.size) {
    for (const fc of c.forbidColors) {
      const dict = COLOR_DICTIONARY.find((d) => d.key === fc);
      if (dict && dict.stems.some((st) => hay.includes(st.replace(/ё/g, 'е')))) return false;
    }
  }

  // 2. Bag volume rules by occasion (unless explicitly overridden by user)
  if (item.category === 'bag') {
    const vol = getBagVolume(item);
    if (c.requireBigBag && vol !== 'large') return false;
    if (c.requireSmallBag && vol !== 'small') return false;
    if (!c.requireSmallBag && !c.requireBigBag) {
      // UNI: MUST fit iPad + water -> NEVER small bags!
      if (occasion === 'универ' && vol === 'small') return false;
      // DATE / GOING OUT / CAFE: avoid huge canvas grocery shoppers unless user asked
      if ((occasion === 'свидание' || occasion === 'выход' || occasion === 'кафе') && /шоппер/.test((item.subcategory || '').toLowerCase())) {
        return false;
      }
      // BUSINESS: structured leather totes/mini-bags, never casual canvas shoppers or mini-backpack
      if (occasion === 'деловая' && (/шоппер|рюкзак|вельвет/.test(hay))) {
        return false;
      }
      // SPORT: no mini gold-clasp evening bags
      if (occasion === 'спорт' && vol === 'small') return false;
    }
  }

  // Smart occasion hard rules
  if (occasion === 'дела' && item.category === 'shoes' && isHeels(item) && !c.requireHeels) {
    return false; // "По делам" = zero heels unless explicitly asked
  }
  if (occasion === 'деловая') {
    if (isShorts(item) && !c.requireShorts) return false;
    if (isLeggings(item) && !c.requireLeggings) return false;
    if (/спорт/.test((item.subcategory || '').toLowerCase())) return false;
  }

  // 3. Real weather hard cutoffs (Israel climate)
  const effTemp = weatherSlice.effTemp ?? 20;
  const rainProb = weatherSlice.rainProb ?? 0;
  const isRainy = rainProb >= 45;
  const isHeavyRain = rainProb >= 70;

  // NEVER shorts when it's cool (< 21°C) or rainy (unless user literally typed "хочу шорты" or indoor sport)
  if (isShorts(item) && !c.requireShorts && occasion !== 'спорт') {
    if (effTemp < 21 || isRainy) return false;
  }

  // NEVER winter coats/heavy sweaters/rain boots in hot dry weather (>= 25°C)
  if (effTemp >= 25 && !isRainy) {
    if (isTrueCoatOrJacket(item) && !c.requireJacket) return false;
    if (isHeavyTop(item) && !c.requireSweater) return false;
    if (isRainBoots(item) && !c.requireRainBoots) return false;
    if ((item.warmth || 2) >= 4 && item.category !== 'bag' && item.category !== 'shoes' && !isPerfume(item)) return false;
  }

  // Rain boots only make sense when rain >= 35% (unless user explicitly asked)
  if (isRainBoots(item) && !c.requireRainBoots && rainProb < 35) {
    return false;
  }

  // In cold/rainy weather (<= 16°C or rain >= 60%), avoid freezing thin spaghetti-strap summer dresses when warm alternatives exist
  if (effTemp <= 16 || isHeavyRain) {
    if (item.category === 'dress' && (item.warmth || 2) <= 1 && !c.requireDress && occasion !== 'свидание' && occasion !== 'выход') {
      return false;
    }
  }

  return true;
}

function colorHarmonyScore(a, b) {
  if (!a || !b) return 1;
  const na = isNeutralItem(a);
  const nb = isNeutralItem(b);
  if (na && nb) return 3.2;
  if (na || nb) return 4.2;
  const ca = (a.colors || [])[0]?.toLowerCase() || '';
  const cb = (b.colors || [])[0]?.toLowerCase() || '';
  if (ca && ca === cb) return 3;
  return 0.5;
}

function targetWarmthForSlice(slice, c) {
  let t = slice.effTemp ?? 20;
  if (c.wantWarmer) t -= 3;
  if (c.wantLighter) t += 3;
  if (t >= 26) return 1;
  if (t >= 20) return 2;
  if (t >= 14) return 3;
  if (t >= 9) return 4;
  return 5;
}

function itemMatchesColorKey(item, colKey) {
  if (!colKey) return false;
  const dict = COLOR_DICTIONARY.find((d) => d.key === colKey);
  if (!dict) return false;
  const colsStr = (item?.colors || []).join(' ').toLowerCase().replace(/ё/g, 'е');
  const nameStr = (item?.name || '').toLowerCase().replace(/ё/g, 'е');
  return dict.stems.some((st) => {
    const s = st.replace(/ё/g, 'е');
    return colsStr.includes(s) || nameStr.includes(s);
  });
}

function scoreCandidate(item, baseItems, c, slice, occasion, jitter = 2.8, recentIds = null, softMoodColor = false) {
  const targetW = targetWarmthForSlice(slice, c);
  const effTemp = slice.effTemp ?? 20;
  const rainProb = slice.rainProb ?? 0;
  const isRainy = rainProb >= 45;
  const isHeavyRain = rainProb >= 70;
  const hay = itemHaystack(item);

  let s = 12;

  // Warmth match
  if (item.category !== 'bag') {
    const diff = Math.abs((item.warmth || 2) - targetW);
    s -= diff * 2.8;
  }

  // Occasion match (with smart aliases for new occasions!)
  const occs = item.occasions || [];
  if (occs.includes(occasion)) s += 5;
  else if (occasion === 'кафе' && (occs.includes('прогулка') || occs.includes('свидание'))) s += 4;
  else if (occasion === 'дела' && (occs.includes('прогулка') || occs.includes('универ'))) s += 4;
  else if (occasion === 'деловая' && (isBlazer(item) || /рубашк|минимализм|прямой/.test(hay))) s += 6;
  else s -= 2;

  // Extra vibe boosts for Cafe / Business / Errands
  if (occasion === 'деловая') {
    if (isBlazer(item)) s += 12;
    if (/рубашк/.test(hay)) s += 8;
    if ((item.styles || []).includes('минимализм') || (item.styles || []).includes('нарядный')) s += 4;
    if (/ботильон|слингбэк/.test(hay)) s += 7;
    if (/старые|оверсайз/.test(hay)) s -= 6;
  }
  if (occasion === 'дела') {
    if ((item.comfort || 4) >= 5) s += 5;
    if (/кроссов|кед/.test(hay)) s += 7;
    if (/старые/.test(hay)) s += 4; // old comfy NB 530 shine here!
    if (isZipUp(item) || isHeavyTop(item)) s += 4;
  }
  if (occasion === 'кафе') {
    if ((item.styles || []).includes('романтичный') || (item.styles || []).includes('минимализм') || isBlazer(item) || isCardigan(item)) s += 4;
    if (item.category === 'bag' && getBagVolume(item) === 'small') s += 8;
  }

  // Rain & cold smart adjustments
  if (item.category === 'shoes') {
    if (isHeavyRain) {
      if (isRainBoots(item)) s += 24;
      else if (isHeels(item) && /ботильон/.test(hay)) s += 14;
      else if (isCanvasOrMeshShoe(item)) s -= 16;
      else if (/слингбэк|туфл/.test(hay)) s -= 18;
      else s += 2; // closed sneakers ok as fallback
    } else if (isRainy) {
      if (isRainBoots(item)) s += 12;
      else if (/ботильон/.test(hay)) s += 10;
      else if (isCanvasOrMeshShoe(item)) s -= 8;
      else if (/слингбэк/.test(hay)) s -= 10;
    } else {
      if (effTemp <= 15 && /слингбэк|туфл/.test(hay) && occasion !== 'свидание' && occasion !== 'выход') s -= 6;
      if (occasion === 'универ' && isSneakerOrKeds(item)) s += 4;
      if (occasion === 'спорт' && /кроссов/.test(hay)) s += 10;
    }
  }

  if (item.category === 'outerwear') {
    if (effTemp <= 16 || isHeavyRain) {
      if (isTrueCoatOrJacket(item)) s += 16;
      else if (isCardigan(item) && (item.warmth || 2) >= 4 && !isHeavyRain) s += 6;
      else if (isZipUp(item) && isHeavyRain) s -= 10;
      else if ((item.warmth || 2) <= 2) s -= 12;
    } else if (effTemp <= 19 || isRainy) {
      if (isTrueCoatOrJacket(item) && isRainy) s += 10;
      if ((item.warmth || 2) === 3) s += 5;
    }
  }

  if (item.category === 'top') {
    if (effTemp <= 16 || isHeavyRain) {
      if ((item.warmth || 2) >= 3) s += 7;
      if ((item.warmth || 2) === 1) s -= 12;
    }
    if (occasion === 'спорт' && /спорт/.test(hay)) s += 8;
  }

  if (item.category === 'bottom') {
    if (occasion === 'спорт' && isLeggings(item)) s += 12;
    if (occasion === 'универ' && isJeans(item)) s += 3;
    if (occasion === 'дом' && (isLeggings(item) || /мягк|рубчик/.test(hay))) s += 6;
    if (effTemp <= 15 && /подштанник/.test(hay)) s += 5;
  }

  if (item.category === 'bag') {
    const vol = getBagVolume(item);
    if (occasion === 'универ') {
      if (vol === 'large') s += 14;
      if (vol === 'medium') s += 3;
      if (isHeavyRain && isWaterResistantBag(item)) s += 10;
      if (isHeavyRain && /хлопк|тканев/.test(hay)) s -= 8;
    } else if (occasion === 'свидание' || occasion === 'выход') {
      if (vol === 'small') s += 12;
    } else if (occasion === 'спорт') {
      if (/рюкзак|шоппер/.test(hay)) s += 10;
    }
  }

  // Vibe-first accessory matching (aesthetic, metal hardware, accent color echo, occasion — never random!)
  if (item.category === 'accessory' && !isPerfume(item) && !isColdOnlyAccessory(item) && !isOpticalGlasses(item)) {
    const v = getOutfitVibeProfile(baseItems, occasion);
    const slot = getAccessorySubSlot(item);
    const accStyles = (item.styles || []).map((x) => String(x).toLowerCase());
    const accCols = (item.colors || []).map((x) => String(x).toLowerCase().trim());

    // 1. Hard aesthetic mismatch penalty (acts as safety net even in swap fallback)
    if (!accessoryFitsOutfitContext(item, baseItems, occasion, slice)) s -= 28;

    // 2. Style tag overlap with outfit pieces (cohesive vibe!)
    let sharedStyles = 0;
    for (const st of accStyles) {
      if (v.styles.has(st)) sharedStyles++;
    }
    s += Math.min(sharedStyles, 3) * 5;

    // 3. Pinterest "color echo": repeating an accent color from the outfit looks ultra-intentional!
    if (accCols.some((ac) => v.accentColors.has(ac))) {
      s += 10;
    }

    // 4. Metal hardware harmony (gold <-> gold, silver <-> silver)
    const accGold = /золот/.test(hay);
    const accSilver = /серебр/.test(hay);
    if (v.metal === 'gold') {
      if (accGold) s += 7;
      if (accSilver && !accGold) s -= 6;
    } else if (v.metal === 'silver') {
      if (accSilver) s += 7;
      if (accGold && !accSilver) s -= 6;
    }

    // 5. Aesthetic family harmony
    const isGlamRom = /нарядн|романтич|вечерн|жемчуг|бант|бархат|сатин|шелк|шёлк|страз|сердц|цветоч|нежн/.test(hay) || accStyles.includes('романтичный') || accStyles.includes('нарядный');
    const isMinimalBiz = /минимал|гладк|классич|строг|кожан|черепах|лаконич|тонк|аккурат/.test(hay) || accStyles.includes('минимализм');
    const isEdgyAcc = /цеп|массивн|гранж|рок|череп|чёрн|черн|серебр|кожа|y2k|дерзк|шипы/.test(hay);
    const isSportCasualAcc = /спорт|кепк|бейсболк|носк|хлопк|трикотаж|полос|кэжуал|уютн/.test(hay) || accStyles.includes('спорт');

    if (v.hasSport) {
      if (isSportCasualAcc) s += 11;
      if (isGlamRom || slot === 'belt') s -= 18;
    } else if (v.hasRomantic || occasion === 'свидание' || occasion === 'выход') {
      if (isGlamRom || isMinimalBiz) s += 9;
      if (isSportCasualAcc && !isGlamRom) s -= 16;
    } else if (v.hasBusiness) {
      if (isMinimalBiz) s += 10;
      if (isSportCasualAcc && !isMinimalBiz) s -= 14;
    } else if (v.hasEdgy) {
      if (isEdgyAcc || isMinimalBiz) s += 9;
      if (/бант|розов|мил|детск/.test(hay)) s -= 10;
    } else if (v.hasCozy) {
      if (isMinimalBiz || isSportCasualAcc || /черепах|бархат|трикотаж|уютн|шёлко|шелк/.test(hay)) s += 6;
    }

    // 6. Direct custom note/wish word match for accessories too (e.g. "с крабиком", "с бантиком", "с серьгами", "с очками")
    const noteText = `${item.name || ''} ${item.subcategory || ''} ${item.notes || ''}`.toLowerCase().replace(/ё/g, 'е');
    for (const w of c.rawWishWords || []) {
      const stem = w.length >= 6 ? w.slice(0, -2) : w.length >= 5 ? w.slice(0, -1) : w;
      if (stem.length >= 4 && noteText.includes(stem)) {
        s += 24;
      }
    }
  }

  // Rich perfume vibe + outfit + occasion + weather + custom-note matching (all 8 scent families + morphing + free notes!)
  if (isPerfume(item)) {
    const fams = getPerfumeProfile(item);
    const hasFam = (k) => fams.has(k);

    // 1. Explicit user scent wishes & forbids
    for (const wf of c.wantPerfumeFamilies || []) {
      s += hasFam(wf) ? 24 : -6;
    }
    for (const ff of c.forbidPerfumeFamilies || []) {
      if (hasFam(ff)) s -= 26;
    }
    if (c.wantSweetPerfume && !c.wantPerfumeFamilies?.has('sweet')) s += hasFam('sweet') ? 24 : -6;
    if (c.wantFreshPerfume && !c.wantPerfumeFamilies?.has('fresh')) s += hasFam('fresh') ? 24 : -6;

    // 2. Direct match on ANY custom word she wrote in perfume notes (e.g. "инжир", "дождь", "море", "роза", "груша")
    const noteText = `${item.name || ''} ${item.notes || ''}`.toLowerCase().replace(/ё/g, 'е');
    for (const w of c.rawWishWords || []) {
      const stem = w.length >= 6 ? w.slice(0, -2) : w.length >= 5 ? w.slice(0, -1) : w;
      if (stem.length >= 4 && noteText.includes(stem)) {
        s += 26;
      }
    }

    // 3. Weather + rain harmony
    if (effTemp <= 16) {
      if (hasFam('sweet') || hasFam('spicy') || hasFam('woody') || hasFam('powdery')) s += 7;
    } else if (effTemp >= 24) {
      if (hasFam('fresh') || hasFam('fruity') || hasFam('floral')) s += 8;
      if ((hasFam('spicy') || hasFam('sweet')) && !c.wantPerfumeFamilies?.has('sweet') && !c.wantPerfumeFamilies?.has('spicy')) s -= 9;
    }
    if (isRainy && (hasFam('woody') || hasFam('powdery') || hasFam('spicy') || hasFam('sweet'))) s += 4;
    if (hasFam('morphing') && (state.selectedSlot === 'all' || (slice.dayTemp - slice.eveningTemp >= 5))) s += 6;

    // 4. Occasion harmony
    if (occasion === 'свидание' || occasion === 'выход') {
      if (hasFam('sweet') || hasFam('spicy') || hasFam('floral') || hasFam('fruity')) s += 7;
    } else if (occasion === 'деловая') {
      if (hasFam('woody') || hasFam('powdery') || hasFam('fresh')) s += 7;
      if (hasFam('sweet') && !c.wantPerfumeFamilies?.has('sweet')) s -= 5;
    } else if (occasion === 'кафе') {
      if (hasFam('floral') || hasFam('powdery') || hasFam('fruity') || hasFam('sweet') || hasFam('morphing')) s += 5;
    } else if (occasion === 'спорт') {
      if (hasFam('fresh') || hasFam('powdery')) s += 10;
      if ((hasFam('sweet') || hasFam('spicy')) && !c.wantPerfumeFamilies?.has('sweet')) s -= 12;
    } else if (occasion === 'универ' || occasion === 'дела') {
      if (hasFam('fresh') || hasFam('powdery') || hasFam('floral') || hasFam('fruity') || hasFam('morphing')) s += 6;
      if (hasFam('spicy') && !c.wantPerfumeFamilies?.has('spicy')) s -= 6;
    }

    // 5. Match the actual outfit's aesthetic (leather/black/blazer vs romantic dress vs cozy knit vs sport)
    const outfitHay = baseItems.map((b) => itemHaystack(b)).join(' ');
    if (/кожанк|бомбер|пиджак/.test(outfitHay) && (hasFam('woody') || hasFam('spicy') || hasFam('powdery'))) s += 5;
    if (baseItems.some((b) => b.category === 'dress' || (b.styles || []).includes('романтичный')) && (hasFam('floral') || hasFam('fruity') || hasFam('sweet'))) s += 5;
    if (/свитер|кардиган|шарф|полупальт/.test(outfitHay) && (hasFam('powdery') || hasFam('sweet') || hasFam('woody') || hasFam('spicy'))) s += 4;
  }

  // Positive user wishes boost
  if (c.requireJeans && isJeans(item)) s += 20;
  if (c.requireShorts && isShorts(item)) s += 20;
  if (c.requireLeggings && isLeggings(item)) s += 20;
  if (c.requirePants && isPants(item)) s += 20;
  if (c.requireHeels && isHeels(item)) s += 20;
  if (c.requireSneakers && isSneakerOrKeds(item)) s += 18;
  if (c.requireRainBoots && isRainBoots(item)) s += 25;
  if (c.requireBlazer && isBlazer(item)) s += 20;
  if (c.requireJacket && isTrueCoatOrJacket(item)) s += 22;
  if (c.requireCardigan && isCardigan(item)) s += 20;
  if (c.requireZip && isZipUp(item)) s += 20;
  if (c.requireSweater && isHeavyTop(item)) s += 20;
  if (c.requireScarf && item.category === 'accessory') s += 20;

  for (const col of c.wantColors) {
    if (itemMatchesColorKey(item, col)) s += softMoodColor ? 3.5 : 16;
  }
  for (const st of c.wantStyles) {
    if ((item.styles || []).includes(st) || item.fit === st || hay.includes(st)) s += 6;
  }

  // Strong diversity penalty for items already shown on screen (prevents stuck first item!)
  if (recentIds && recentIds.has(item.id)) {
    s -= 12;
  }

  // Color harmony with already picked pieces
  for (const b of baseItems) {
    s += colorHarmonyScore(item, b);
  }

  if (item.favorite) s += 1.5;
  if ((item.wears_since_wash || 0) === 0) s += 0.8;

  return s + Math.random() * jitter;
}

function summarizeOutfit(pieces, slice, c, occasion, needOuter) {
  const byCat = (cat) => pieces.find((p) => p.category === cat);
  const allColors = [...new Set(pieces.flatMap((p) => p.colors || []))].slice(0, 4);
  const hasOuter = Boolean(byCat('outerwear'));
  const hasRainBoots = pieces.some(isRainBoots);
  const hasCoat = pieces.some(isTrueCoatOrJacket);
  const hasGlasses = pieces.some(isOpticalGlasses);
  const bag = byCat('bag');

  const occTitles = {
    универ: ['На пары — удобно и стильно', 'Учебный образ на день', 'Собранный лук в универ'],
    прогулка: ['На прогулку — легко и уютно', 'Свободный городской образ', 'Комфортный лук на выход'],
    кафе: ['В кафе — Pinterest-кэжуал', 'Собранный образ на встречу', 'Уютный стильный лук'],
    свидание: ['Красивый образ на свидание', 'Эффектный вечерний лук', 'Нежный и собранный вариант'],
    выход: ['Стильный образ на выход', 'Акцентный вечерний лук', 'Готовый образ без лишнего'],
    деловая: ['Собранный деловой образ', 'Smart-casual на встречу', 'Строго и со вкусом'],
    дела: ['Быстро по делам — максимум удобства', 'Накинула и пошла', 'Лёгкий комфортный вариант'],
    спорт: ['Удобный спортивный комплект', 'На тренировку и дела', 'Лёгкий спорт-кэжуал']
  };
  const pool = occTitles[occasion] || ['Образ на день'];
  const title = pool[Math.floor(Math.random() * pool.length)];

  const tags = [occasion];
  if (slice.rainProb >= 45) tags.push(`💧 дождь ${slice.rainProb}%`);
  else if (hasCoat) tags.push('с курткой');
  else if (hasOuter) tags.push('со слоем');
  if (bag && occasion === 'универ') tags.push('влезет iPad');
  if (hasGlasses) tags.push('👓 с очками');
  if (allColors[0]) tags.push(allColors[0]);

  const weatherNotes = [slice.shortText];
  if (slice.rainProb >= 70 && hasRainBoots) weatherNotes.push('резиновые сапоги спасут от ливня');
  else if (slice.rainProb >= 45 && hasCoat) weatherNotes.push('верхняя одежда защитит от дождя и ветра');
  else if (needOuter && hasOuter) weatherNotes.push('добавлен тёплый слой');

  const perf = pieces.find(isPerfume);
  const whyParts = [];
  if (allColors.length) whyParts.push(`Палитра: ${allColors.join(' + ')}.`);
  if (bag && occasion === 'универ') whyParts.push(`В «${bag.name}» спокойно поместятся iPad и вода.`);
  if (perf) whyParts.push(`Аромат под вайб: «${perf.name}».`);
  if (!bag && c.forbidBag) whyParts.push('Сумку убрала по твоему пожеланию.');
  if (c.forbidHeels) whyParts.push('Обувь строго без каблука.');

  let tip = 'Нажми ↻ на любой вещи, чтобы заменить только её, не пересобирая весь образ.';
  if (slice.rainProb >= 60) {
    tip = 'Не забудь зонт — нажми ↻ на любой вещи, если хочешь быстро поменять куртку или обувь.';
  } else if (slice.dayTemp - slice.eveningTemp >= 5 && state.selectedSlot === 'all') {
    tip = 'Вечером похолодает — верхний слой легко снять днём и накинуть обратно.';
  }

  return {
    title,
    item_ids: pieces.map((p) => p.id),
    vibe_tags: [...new Set(tags)].slice(0, 4),
    constraint_badges: c.badges,
    weather_fit: weatherNotes.join(' · '),
    why_it_works: whyParts.join(' ') || 'Собрано из твоих чистых вещей с учётом погоды и пожеланий.',
    styling_tip: tip
  };
}

function buildOneSmartOutfit(cleanItems, avoidKeys = new Set(), recentIds = new Set()) {
  const slice = getWeatherSlice(state.weather, state.selectedDay, state.selectedSlot);
  const occasion = state.occasion;
  const c = parseMoodConstraints($('mood-input')?.value || '');
  if (state.moodColor && !c.forbidColors.has(state.moodColor)) {
    c.wantColors.add(state.moodColor);
    if (!c.badges.includes(`цвет: ${state.moodColor}`)) {
      c.badges.unshift(`цвет: ${state.moodColor}`);
    }
  }
  const anchor = cleanItems.find((i) => i.id === state.anchorItemId);

  const effTemp = slice.effTemp ?? 20;
  const rainProb = slice.rainProb ?? 0;
  const isRainy = rainProb >= 45;
  const isHeavyRain = rainProb >= 70;
  const needOuter =
    !c.forbidOuter &&
    (effTemp <= 19 ||
      slice.eveningTemp <= 17 ||
      isRainy ||
      occasion === 'деловая' ||
      c.requireJacket ||
      c.requireBlazer ||
      c.requireCardigan ||
      c.requireZip ||
      c.wantWarmer);
  const mustHaveRealCoat =
    !c.forbidOuter && !c.forbidJacket && (effTemp <= 15 || isHeavyRain || c.requireJacket);

  const allowed = cleanItems.filter((it) => it.id === anchor?.id || passesHardConstraints(it, c, slice, occasion));

  // If a mood color is selected, collect ALL valid color-matching hero candidates across categories
  // so every click rotates WHICH piece carries the mood color instead of pinning the same top forever!
  const moodColorHeroes = state.moodColor
    ? allowed.filter((it) => {
        if (!itemMatchesColorKey(it, state.moodColor)) return false;
        if (it.category === 'outerwear' && !needOuter && !c.requireJacket && !c.requireBlazer && !c.requireCardigan && !c.requireZip) {
          return false;
        }
        if (it.category === 'accessory' && isColdOnlyAccessory(it) && effTemp > 16 && !c.requireScarf) {
          return false;
        }
        if (anchor && isLayerConflict([anchor], it)) return false;
        return true;
      })
    : [];

  const pickBest = (cat, basePieces, extraFilter = null, jitter = 4.5, softMoodColor = false) => {
    let pool = allowed.filter((i) => i.category === cat && !isLayerConflict(basePieces, i));
    if (extraFilter) {
      const strict = pool.filter(extraFilter);
      if (strict.length) pool = strict;
    }
    if (!pool.length) return null;
    const ranked = pool
      .map((it) => ({ it, sc: scoreCandidate(it, basePieces, c, slice, occasion, jitter, recentIds, softMoodColor) }))
      .sort((a, b) => b.sc - a.sc);
    // Pick among close top contenders (within 4.5 pts of top score) for lively variety!
    const topScore = ranked[0].sc;
    const nearTop = ranked.filter((x) => topScore - x.sc <= 4.5).slice(0, 4);
    const chosen = nearTop[Math.floor(Math.random() * nearTop.length)] || ranked[0];
    return chosen?.it || null;
  };

  let bestCandidate = null;
  for (let attempt = 0; attempt < 22; attempt++) {
    const pieces = [];
    if (anchor) pieces.push(anchor);

    // Pick a rotating hero piece for moodColor (preferring ones NOT shown on the previous screen!)
    let colorHero = null;
    if (moodColorHeroes.length && !(anchor && itemMatchesColorKey(anchor, state.moodColor))) {
      const freshHeroes = moodColorHeroes.filter((h) => !recentIds.has(h.id) && !isLayerConflict(pieces, h));
      const heroPool = freshHeroes.length ? freshHeroes : moodColorHeroes.filter((h) => !isLayerConflict(pieces, h));
      if (heroPool.length) {
        const scoredH = heroPool
          .map((h) => ({ h, sc: scoreCandidate(h, pieces, c, slice, occasion, 7.5, recentIds, true) }))
          .sort((a, b) => b.sc - a.sc);
        colorHero = scoredH[Math.floor(Math.random() * Math.min(3, scoredH.length))]?.h || scoredH[0].h;
        if (colorHero) pieces.push(colorHero);
      }
    }
    const alreadyHasMoodColor = Boolean(state.moodColor && pieces.some((p) => itemMatchesColorKey(p, state.moodColor)));

    const hasDressPool = allowed.some((i) => i.category === 'dress');
    const hasDressInPieces = pieces.some((p) => p.category === 'dress');
    const hasTopOrBottomInPieces = pieces.some((p) => p.category === 'top' || p.category === 'bottom');
    const useDress =
      hasDressInPieces ||
      (!hasTopOrBottomInPieces &&
        ((c.requireDress && hasDressPool) ||
          (!anchor &&
            !c.forbidDress &&
            !c.requireJeans &&
            !c.requireShorts &&
            !c.requireLeggings &&
            !c.requirePants &&
            !c.requireSweater &&
            hasDressPool &&
            (occasion === 'свидание' || occasion === 'выход') &&
            Math.random() < 0.45)));

    if (useDress) {
      if (!hasDressInPieces) {
        const dr = pickBest('dress', pieces, null, 4.5, alreadyHasMoodColor);
        if (dr) pieces.push(dr);
      }
    } else {
      // Pick top (only if not already picked as anchor or colorHero)
      if (!pieces.some((p) => p.category === 'top')) {
        const hasMidAlready = pieces.some(isMidLayer);
        const topFilter = hasMidAlready
          ? (t) => !isHeavyTop(t)
          : c.requireSweater
          ? (t) => isHeavyTop(t)
          : null;
        const t = pickBest('top', pieces, topFilter, 4.8, alreadyHasMoodColor);
        if (t) pieces.push(t);
      }
      // Pick bottom (only if not already picked as anchor or colorHero)
      if (!pieces.some((p) => p.category === 'bottom')) {
        let botFilter = null;
        if (c.requireJeans) botFilter = isJeans;
        else if (c.requireShorts) botFilter = isShorts;
        else if (c.requireLeggings) botFilter = isLeggings;
        else if (c.requirePants) botFilter = isPants;
        const b = pickBest('bottom', pieces, botFilter, 4.8, alreadyHasMoodColor);
        if (b) pieces.push(b);
      }
    }

    // Pick outer layers cleanly:
    // - In cold / windy / rainy weather (<= 16°C), allow full cozy 3-layering:
    //   [base top] + [1 mid-layer: zip/cardigan/blazer] + [1 jacket/coat]!
    // - Over a heavy top (sweater/sweatshirt), ONLY add [1 jacket/coat] (never cardigan/zip/blazer).
    const hasHeavyTopNow = pieces.some(isHeavyTop);
    const hasMidNow = pieces.some(isMidLayer);
    const hasRealCoatNow = pieces.some(isTrueCoatOrJacket);
    const hasDressNow = pieces.some((p) => p.category === 'dress');
    const softCol = Boolean(state.moodColor && pieces.some((p) => itemMatchesColorKey(p, state.moodColor)));

    // Step 1: Mid-layer (zip-up / cardigan / blazer) if no heavy top and no mid-layer yet
    const wantMidLayer =
      !c.forbidOuter &&
      !hasHeavyTopNow &&
      !hasMidNow &&
      (c.requireBlazer ||
        c.requireCardigan ||
        c.requireZip ||
        occasion === 'деловая' ||
        (!hasDressNow && effTemp <= 16 && Math.random() < 0.72) ||
        (needOuter && !mustHaveRealCoat));

    if (wantMidLayer) {
      let midFilter = isMidLayer;
      if (c.requireBlazer) midFilter = isBlazer;
      else if (c.requireCardigan) midFilter = isCardigan;
      else if (c.requireZip) midFilter = isZipUp;
      else if (occasion === 'деловая') midFilter = isBlazer;
      const mid = pickBest('outerwear', pieces, midFilter, 4.5, softCol);
      if (mid && isMidLayer(mid)) pieces.push(mid);
    }

    // Step 2: True coat / jacket (on top of base, or base + zip/cardigan, or sweater!)
    const wantRealCoat =
      !c.forbidOuter &&
      !c.forbidJacket &&
      !hasRealCoatNow &&
      (mustHaveRealCoat ||
        c.requireJacket ||
        (needOuter && hasHeavyTopNow) ||
        (needOuter && !pieces.some((p) => p.category === 'outerwear')));

    if (wantRealCoat) {
      const coat = pickBest('outerwear', pieces, isTrueCoatOrJacket, 4.5, softCol);
      if (coat && isTrueCoatOrJacket(coat)) pieces.push(coat);
    }

    // Pick shoes
    if (!pieces.some((p) => p.category === 'shoes')) {
      let shoeFilter = null;
      if (c.requireRainBoots) shoeFilter = isRainBoots;
      else if (c.requireHeels) shoeFilter = isHeels;
      else if (c.requireSneakers) shoeFilter = isSneakerOrKeds;
      else if (isHeavyRain) shoeFilter = (sh) => isRainBoots(sh) || (!isCanvasOrMeshShoe(sh) && !/слингбэк/.test(itemHaystack(sh)));
      const sh = pickBest('shoes', pieces, shoeFilter, 4.5, softCol);
      if (sh) pieces.push(sh);
    }

    // Pick bag (STRICTLY 0 bags if forbidBag!)
    const needBag = !c.forbidBag;
    if (needBag && !pieces.some((p) => p.category === 'bag')) {
      let bagFilter = null;
      if (occasion === 'универ' && !c.requireSmallBag) {
        bagFilter = (bg) => getBagVolume(bg) === 'large';
      }
      const bg = pickBest('bag', pieces, bagFilter, 4.5, softCol);
      if (bg) pieces.push(bg);
    }

    // Optional accessories: cold scarf/hat when <= 15°C + 1 style detail + 1 vibe-matched perfume!
    if (!c.forbidAccessory) {
      const wantColdAcc = c.requireScarf || (effTemp <= 15 && Math.random() < 0.7);
      if (wantColdAcc && !pieces.some((p) => p.category === 'accessory' && isColdOnlyAccessory(p))) {
        const coldAcc = pickBest('accessory', pieces, isColdOnlyAccessory, 4.5, softCol);
        if (coldAcc && isColdOnlyAccessory(coldAcc)) pieces.push(coldAcc);
      }
      const styleDetails = allowed.filter(
        (i) =>
          isStyleDetailAccessory(i) &&
          accessoryFitsOutfitContext(i, pieces, occasion, slice) &&
          !pieces.some((p) => p.id === i.id)
      );
      if (styleDetails.length) {
        const rankedDet = styleDetails
          .map((it) => ({ it, sc: scoreCandidate(it, pieces, c, slice, occasion, 3.2, recentIds, softCol) }))
          .sort((a, b) => b.sc - a.sc);
        // Strict vibe quality threshold: ONLY add an accessory if it genuinely fits the look (never random!)
        if (rankedDet[0] && rankedDet[0].sc >= 16) {
          pieces.push(rankedDet[0].it);
          // Optionally add a 2nd complementary detail from a DIFFERENT sub-slot (e.g. hair clip + earrings) if it ALSO scores high!
          const firstSlot = getAccessorySubSlot(rankedDet[0].it);
          const secondBest = rankedDet
            .slice(1)
            .find((x) => getAccessorySubSlot(x.it) !== firstSlot && x.sc >= 22);
          if (secondBest) pieces.push(secondBest.it);
        }
      }
    }
    // Optical glasses: ALWAYS mandatory for uni (when glassesMode === 'auto'), or controlled by user's toggle ('on' / 'off')!
    const wantOpticalGlasses =
      c.requireGlasses ||
      state.glassesMode === 'on' ||
      (state.glassesMode === 'auto' && occasion === 'универ' && !c.forbidGlasses);
    if (wantOpticalGlasses && !c.forbidGlasses && !pieces.some(isOpticalGlasses)) {
      const optPool = cleanItems.filter((i) => isOpticalGlasses(i) && !pieces.some((p) => p.id === i.id));
      if (optPool.length) {
        const rankedOpt = optPool
          .map((it) => ({ it, sc: scoreCandidate(it, pieces, c, slice, occasion, 1.5, recentIds, true) }))
          .sort((a, b) => b.sc - a.sc);
        if (rankedOpt[0]) pieces.push(rankedOpt[0].it);
      }
    }
    // Pick 1 perfume matched to outfit vibe, occasion & weather (if user has perfumes in closet!)
    if (!c.forbidPerfume && !pieces.some(isPerfume)) {
      const perfumes = allowed.filter((i) => isPerfume(i) && !pieces.some((p) => p.id === i.id));
      if (perfumes.length) {
        const rankedPerf = perfumes
          .map((it) => ({ it, sc: scoreCandidate(it, pieces, c, slice, occasion, 4.2, recentIds, true) }))
          .sort((a, b) => b.sc - a.sc);
        if (rankedPerf[0]) pieces.push(rankedPerf[0].it);
      }
    }

    // Order pieces cleanly: dress / top -> bottom -> outerwear -> shoes -> bag -> accessory
    const catOrder = { dress: 1, top: 2, bottom: 3, outerwear: 4, shoes: 5, bag: 6, accessory: 7 };
    pieces.sort((a, b) => (catOrder[a.category] || 9) - (catOrder[b.category] || 9));

    const key = pieces.map((p) => p.id).sort().join('|');
    const hasMoodColor = !state.moodColor || pieces.some((p) => itemMatchesColorKey(p, state.moodColor));
    const overlapCount = pieces.filter((p) => recentIds.has(p.id) && p.id !== anchor?.id).length;

    if (pieces.length >= 2) {
      if (
        !bestCandidate ||
        (hasMoodColor && !bestCandidate.hasMoodColor) ||
        (hasMoodColor === bestCandidate.hasMoodColor && overlapCount < bestCandidate.overlapCount)
      ) {
        bestCandidate = { pieces, key, hasMoodColor, overlapCount };
      }
      if (hasMoodColor && !avoidKeys.has(key) && overlapCount <= 2) break;
    }
  }

  if (!bestCandidate) return null;
  return summarizeOutfit(bestCandidate.pieces, slice, c, occasion, needOuter);
}

function generateNextOutfit(resetHistory = false) {
  const cleanItems = state.items.filter((i) => !i.in_laundry);
  if (cleanItems.length < 2) {
    showToast('Добавь хотя бы 2 чистые вещи в шкаф 📷', 3200);
    return;
  }

  // Remember items currently on screen BEFORE resetting history, so switching color / clicking Next genuinely changes items!
  const prevShown = state.outfitHistory[state.outfitIndex];
  const recentIds = new Set(prevShown?.item_ids || []);
  if (!resetHistory && state.outfitIndex > 0) {
    (state.outfitHistory[state.outfitIndex - 1]?.item_ids || []).forEach((id) => recentIds.add(id));
  }

  if (resetHistory) {
    state.outfitHistory = [];
    state.outfitIndex = -1;
  }

  const avoidKeys = new Set(state.outfitHistory.map((o) => [...o.item_ids].sort().join('|')));
  if (prevShown) avoidKeys.add([...prevShown.item_ids].sort().join('|'));

  const next = buildOneSmartOutfit(cleanItems, avoidKeys, recentIds);
  if (!next) {
    showToast('Под такие строгие пожелания сейчас нет чистой комбинации — попробуй смягчить фильтр', 3600);
    return;
  }

  state.swapTried = {};
  state.outfitHistory.push(next);
  if (state.outfitHistory.length > 20) state.outfitHistory.shift();
  state.outfitIndex = state.outfitHistory.length - 1;

  const slice = getWeatherSlice(state.weather, state.selectedDay, state.selectedSlot);
  const unpolished = cleanItems.filter((i) => i.needs_polish).length;
  state.stylistNote = `${state.weather?.city || 'Погода'} · ${slice.shortText}${
    unpolished > 0 ? ` (${unpolished} в очереди на ретушь)` : ''
  }`;

  renderOutfits();
}

function swapSingleItemInOutfit(itemId) {
  const current = state.outfitHistory[state.outfitIndex];
  if (!current) return;
  const byId = new Map(state.items.map((i) => [i.id, i]));
  const target = byId.get(itemId);
  if (!target) return;

  // If user swaps the anchored item itself, release the anchor lock cleanly
  if (state.anchorItemId === itemId) {
    state.anchorItemId = null;
    renderTodayMeta();
  }

  const others = current.item_ids
    .filter((id) => id !== itemId)
    .map((id) => byId.get(id))
    .filter(Boolean);

  const slice = getWeatherSlice(state.weather, state.selectedDay, state.selectedSlot);
  const occasion = state.occasion;
  const c = parseMoodConstraints($('mood-input')?.value || '');
  const cleanItems = state.items.filter((i) => !i.in_laundry);

  // Strict candidates first (respecting weather + occasion + wishes + layer rules)
  let candidates = cleanItems.filter(
    (cand) =>
      cand.id !== itemId &&
      cand.category === target.category &&
      passesHardConstraints(cand, c, slice, occasion) &&
      !isLayerConflict(others, cand)
  );

  // Keep uni bag volume rule when swapping a bag (unless no other large bag exists)
  if (target.category === 'bag' && occasion === 'универ' && !c.requireSmallBag) {
    const bigOnes = candidates.filter((bg) => getBagVolume(bg) === 'large');
    if (bigOnes.length) candidates = bigOnes;
  }

  // Preserve exact outer sub-role (mid-layer vs real coat) when swapping one outer in a 3-layer outfit
  if (target.category === 'outerwear') {
    if (isTrueCoatOrJacket(target) && (others.some(isHeavyTop) || others.some(isMidLayer))) {
      const coats = candidates.filter(isTrueCoatOrJacket);
      if (coats.length) candidates = coats;
    } else if (isMidLayer(target) && others.some(isTrueCoatOrJacket)) {
      const mids = candidates.filter(isMidLayer);
      if (mids.length) candidates = mids;
    }
  }

  // Keep accessory sub-roles distinct when swapping (perfume <-> perfume, optical glasses <-> optical glasses, scarf <-> scarf, hair/jewelry <-> same style vibe)
  if (target.category === 'accessory') {
    if (isPerfume(target)) {
      candidates = candidates.filter(isPerfume);
    } else if (isOpticalGlasses(target)) {
      candidates = candidates.filter(isOpticalGlasses);
    } else if (isColdOnlyAccessory(target)) {
      const colds = candidates.filter(isColdOnlyAccessory);
      if (colds.length) candidates = colds;
    } else {
      candidates = candidates.filter((cand) => isStyleDetailAccessory(cand) && accessoryFitsOutfitContext(cand, others, occasion, slice));
    }
  }

  // Gentle fallback if weather cutoff left 0 options (still strictly obeys user's explicit forbids & layer conflict!)
  if (!candidates.length) {
    candidates = cleanItems.filter((cand) => {
      if (cand.id === itemId || cand.category !== target.category) return false;
      if (isLayerConflict(others, cand)) return false;
      if (target.category === 'accessory') {
        if (isPerfume(target) && !isPerfume(cand)) return false;
        if (!isPerfume(target) && isPerfume(cand)) return false;
        if (isOpticalGlasses(target) && !isOpticalGlasses(cand)) return false;
        if (!isOpticalGlasses(target) && isOpticalGlasses(cand)) return false;
      }
      if (c.forbidHeels && cand.category === 'shoes' && isHeels(cand)) return false;
      if (c.forbidBag && cand.category === 'bag') return false;
      if (c.forbidShorts && isShorts(cand)) return false;
      if (c.forbidPerfume && isPerfume(cand)) return false;
      return true;
    });
  }

  if (!candidates.length) {
    showToast(`В шкафу пока нет другой чистой вещи (${CAT_LABELS[target.category] || 'этой категории'})`, 2600);
    return;
  }

  const roleKey =
    target.category === 'outerwear'
      ? isTrueCoatOrJacket(target)
        ? 'outerwear_coat'
        : 'outerwear_mid'
      : target.category === 'accessory'
      ? isPerfume(target)
        ? 'accessory_perfume'
        : isOpticalGlasses(target)
        ? 'accessory_glasses'
        : isColdOnlyAccessory(target)
        ? 'accessory_cold'
        : `accessory_${getAccessorySubSlot(target)}`
      : `${target.category}`;
  if (!state.swapTried[roleKey]) state.swapTried[roleKey] = new Set([itemId]);
  state.swapTried[roleKey].add(itemId);

  let fresh = candidates.filter((cand) => !state.swapTried[roleKey].has(cand.id));
  if (!fresh.length) {
    state.swapTried[roleKey] = new Set([itemId]);
    fresh = candidates;
  }

  const ranked = fresh
    .map((cand) => ({ cand, sc: scoreCandidate(cand, others, c, slice, occasion, 1.8, null, true) }))
    .sort((a, b) => b.sc - a.sc);
  const replacement = ranked[0].cand;
  state.swapTried[roleKey].add(replacement.id);

  const newPieces = current.item_ids
    .map((id) => (id === itemId ? replacement : byId.get(id)))
    .filter(Boolean);

  const effTemp = slice.effTemp ?? 20;
  const needOuter = effTemp <= 19 || slice.eveningTemp <= 17 || (slice.rainProb ?? 0) >= 45;
  const updated = summarizeOutfit(newPieces, slice, c, occasion, needOuter);
  updated.title = current.title;
  state.outfitHistory[state.outfitIndex] = updated;
  renderOutfits();
  showToast(`↻ Заменила: ${replacement.name}`, 2000);
}

function removeSingleItemFromOutfit(itemId) {
  const current = state.outfitHistory[state.outfitIndex];
  if (!current) return;
  const byId = new Map(state.items.map((i) => [i.id, i]));
  const target = byId.get(itemId);
  if (!target) return;

  const newPieces = current.item_ids
    .filter((id) => id !== itemId)
    .map((id) => byId.get(id))
    .filter(Boolean);
  if (newPieces.length < 1) return;

  const slice = getWeatherSlice(state.weather, state.selectedDay, state.selectedSlot);
  const c = parseMoodConstraints($('mood-input')?.value || '');
  const updated = summarizeOutfit(newPieces, slice, c, state.occasion, false);
  updated.title = current.title;
  state.outfitHistory[state.outfitIndex] = updated;
  renderOutfits();
  showToast(`Убрала «${target.name}» из образа`, 1800);
}

$('generate-outfits-btn').addEventListener('click', () => {
  generateNextOutfit(true);
});

$('mood-input')?.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    generateNextOutfit(true);
  }
});

function renderOutfits() {
  const noteBox = $('stylist-note-box');
  const box = $('outfits-container');

  if (state.stylistNote) {
    noteBox.textContent = `✨ ${state.stylistNote}`;
    noteBox.classList.remove('hidden');
  } else {
    noteBox.classList.add('hidden');
  }

  const current = state.outfitHistory[state.outfitIndex];
  if (!current) {
    if (state.items.length === 0) {
      box.innerHTML = `
        <div class="empty-state">
          <div class="empty-ic">👗</div>
          <h3>Твой шкаф пока пустой</h3>
          <p>Сфоткай 3–5 любимых вещей кнопкой «＋» — я сама уберу бардак на фоне, разложу всё по полочкам и начну собирать луки на каждый день.</p>
          <button type="button" class="btn btn-primary btn-md" id="empty-add-first">📷 Добавить первую вещь</button>
        </div>`;
      $('empty-add-first')?.addEventListener('click', openAddModal);
    } else {
      box.innerHTML = `
        <div class="empty-state">
          <div class="empty-ic">✨</div>
          <h3>Готова к подбору</h3>
          <p>Выбери день (Сегодня / Завтра), время, повод и при желании напиши «без сумки» или «без каблуков» — покажу один точный образ, где любую вещь можно заменить одним тапом.</p>
        </div>`;
    }
    return;
  }

  const byId = new Map(state.items.map((i) => [i.id, i]));
  const pieces = current.item_ids.map((id) => byId.get(id)).filter(Boolean);
  const colsClass = pieces.length === 2 ? 'cols-2' : '';
  const canGoBack = state.outfitIndex > 0;
  const isTomorrow = state.selectedDay === 'tomorrow';

  box.innerHTML = `
    <article class="outfit-card">
      <div class="outfit-head">
        <div>
          <h3 class="outfit-title">${esc(current.title)}</h3>
          <div class="tag-list">
            ${(current.vibe_tags || []).map((t) => `<span class="soft-tag rose">${esc(t)}</span>`).join('')}
          </div>
        </div>
        <span class="micro-badge">Вариант ${state.outfitIndex + 1}</span>
      </div>

      ${
        (current.constraint_badges || []).length
          ? `<div class="outfit-constraints-bar">
              ${current.constraint_badges.map((b) => `<span class="constraint-chip">✓ ${esc(b)}</span>`).join('')}
            </div>`
          : ''
      }

      <div class="collage-grid ${colsClass}">
        ${pieces
          .map((p) => {
            const removable = p.category === 'bag' || p.category === 'outerwear' || p.category === 'accessory';
            return `
              <div class="collage-item" data-open-item="${esc(p.id)}">
                <img src="${esc(getItemImg(p))}" alt="${esc(p.name)}" loading="lazy" />
                <span class="collage-role-pill">${esc(isPerfume(p) ? 'Парфюм' : isOpticalGlasses(p) ? 'Очки' : CAT_LABELS[p.category] || 'Вещь')}</span>
                <div class="collage-item-actions">
                  <button type="button" class="collage-mini-btn swap" data-swap-item="${esc(p.id)}" title="Поменять только эту вещь">↻</button>
                  ${removable ? `<button type="button" class="collage-mini-btn remove" data-remove-item="${esc(p.id)}" title="Убрать из образа">✕</button>` : ''}
                </div>
                <span class="collage-item-lbl">${esc(p.name)}</span>
              </div>`;
          })
          .join('')}
      </div>

      <div class="outfit-swap-hint">Нажми <b>↻</b> на любой вещи, чтобы заменить только её</div>

      ${current.weather_fit ? `<div class="outfit-weather-line">🌤️ ${esc(current.weather_fit)}</div>` : ''}
      ${current.why_it_works ? `<p class="outfit-why">${esc(current.why_it_works)}</p>` : ''}
      ${current.styling_tip ? `<p class="outfit-tip">💡 ${esc(current.styling_tip)}</p>` : ''}

      <div class="outfit-nav-bar">
        ${canGoBack ? `<button type="button" class="btn btn-outline btn-sm" id="prev-outfit-btn" title="Предыдущий вариант">← Назад</button>` : ''}
        <button type="button" class="btn btn-soft btn-sm flex-1" id="next-outfit-btn">🔄 Другой образ</button>
        <button type="button" class="btn btn-outline btn-sm" id="collage-outfit-btn" title="Сделать картинку-коллаж">🖼️ Коллаж</button>
      </div>

      <div class="outfit-actions">
        <button type="button" class="btn btn-soft btn-sm flex-1" data-save-outfit="current">💖 ${isTomorrow ? 'Сохранить на завтра' : 'В любимые'}</button>
        <button type="button" class="btn btn-primary btn-sm flex-1" data-wear-outfit="current">✓ ${isTomorrow ? 'Отметить надетым' : 'Надела сегодня'}</button>
      </div>
    </article>`;
}

$('outfits-container').addEventListener('click', async (e) => {
  const swapBtn = e.target.closest('[data-swap-item]');
  if (swapBtn) {
    e.stopPropagation();
    swapSingleItemInOutfit(swapBtn.dataset.swapItem);
    return;
  }

  const removeBtn = e.target.closest('[data-remove-item]');
  if (removeBtn) {
    e.stopPropagation();
    removeSingleItemFromOutfit(removeBtn.dataset.removeItem);
    return;
  }

  if (e.target.closest('#prev-outfit-btn')) {
    if (state.outfitIndex > 0) {
      state.outfitIndex--;
      state.swapTried = {};
      renderOutfits();
    }
    return;
  }

  if (e.target.closest('#next-outfit-btn')) {
    if (state.outfitIndex < state.outfitHistory.length - 1) {
      state.outfitIndex++;
      state.swapTried = {};
      renderOutfits();
    } else {
      generateNextOutfit(false);
    }
    return;
  }

  if (e.target.closest('#collage-outfit-btn')) {
    const o = state.outfitHistory[state.outfitIndex];
    if (o) openCollageModal(o);
    return;
  }

  const openTile = e.target.closest('[data-open-item]');
  if (openTile) {
    openItemDetail(openTile.dataset.openItem);
    return;
  }

  const saveBtn = e.target.closest('[data-save-outfit]');
  if (saveBtn) {
    const o = state.outfitHistory[state.outfitIndex];
    if (!o) return;
    saveBtn.disabled = true;
    try {
      const slice = getWeatherSlice(state.weather, state.selectedDay, state.selectedSlot);
      const saved = await saveOutfit({
        user_id: state.user.id,
        title: o.title,
        occasion: state.occasion,
        item_ids: o.item_ids,
        reason: o.why_it_works || '',
        weather_summary: slice.shortText || '',
        favorite: true
      });
      state.outfits.unshift(saved);
      renderSavedOutfits();
      showToast(state.selectedDay === 'tomorrow' ? 'Образ на завтра сохранён 💖' : 'Образ сохранён в любимые 💖');
    } catch (err) {
      showToast('Ошибка сохранения: ' + err.message);
    } finally {
      saveBtn.disabled = false;
    }
    return;
  }

  const wearBtn = e.target.closest('[data-wear-outfit]');
  if (wearBtn) {
    const o = state.outfitHistory[state.outfitIndex];
    if (!o) return;
    wearBtn.disabled = true;
    try {
      const byId = new Map(state.items.map((i) => [i.id, i]));
      const pieces = o.item_ids.map((id) => byId.get(id)).filter(Boolean);
      const autoLaundered = state.isDemo ? [] : await markItemsWorn(pieces);
      const nowIso = new Date().toISOString();
      pieces.forEach((p) => {
        p.wear_count = (p.wear_count || 0) + 1;
        p.wears_since_wash = (p.wears_since_wash || 0) + 1;
        p.last_worn_at = nowIso;
        const maxW = Number(p.max_wears ?? 2);
        if (maxW > 0 && p.wears_since_wash >= maxW) {
          p.in_laundry = true;
          p.laundry_since = nowIso;
          if (state.isDemo) autoLaundered.push(p.name);
        }
      });
      if (!state.isDemo) {
        const slice = getWeatherSlice(state.weather, state.selectedDay, state.selectedSlot);
        const saved = await saveOutfit({
          user_id: state.user.id,
          title: o.title,
          occasion: state.occasion,
          item_ids: o.item_ids,
          reason: o.why_it_works || '',
          weather_summary: slice.shortText || '',
          worn_date: nowIso.slice(0, 10),
          favorite: false
        });
        state.outfits.unshift(saved);
      }
      renderAll();
      wearBtn.textContent = '✓ Отмечено!';
      showToast(
        autoLaundered.length
          ? `Отметила образ! 🧺 В стирку уехало: ${autoLaundered.join(', ')}`
          : 'Крутой выбор! Отметила образ и обновила счётчик носок ✨',
        3600
      );
    } catch (err) {
      showToast('Ошибка: ' + err.message);
      wearBtn.disabled = false;
    }
  }
});

function renderSavedOutfits() {
  const favs = state.outfits.filter((o) => o.favorite);
  const sec = $('saved-outfits-section');
  const list = $('saved-outfits-list');
  if (!favs.length) {
    sec.classList.add('hidden');
    return;
  }
  sec.classList.remove('hidden');
  $('saved-outfits-count').textContent = String(favs.length);
  const byId = new Map(state.items.map((i) => [i.id, i]));

  list.innerHTML = favs
    .slice(0, 20)
    .map((o) => {
      const pieces = (o.item_ids || []).map((id) => byId.get(id)).filter(Boolean);
      const hasLaundry = pieces.some((p) => p.in_laundry);
      return `
        <div class="saved-outfit-row" data-open-saved-outfit="${esc(o.id)}">
          <div class="saved-thumbs">
            ${pieces.slice(0, 4).map((p) => `<img src="${esc(getItemImg(p))}" alt="" loading="lazy" />`).join('')}
          </div>
          <div class="saved-info">
            <strong>${esc(o.title)}</strong>
            <span>${esc(o.occasion || 'образ')}${o.weather_summary ? ` · ${esc(o.weather_summary)}` : ''}${hasLaundry ? ' · 🧺 часть в стирке' : ' · ✨ всё чистое'}</span>
          </div>
          <span class="saved-outfit-chevron">›</span>
          <button type="button" class="icon-mini" data-del-outfit="${esc(o.id)}" title="Удалить">✕</button>
        </div>`;
    })
    .join('');
}

$('saved-outfits-list').addEventListener('click', async (e) => {
  const del = e.target.closest('[data-del-outfit]');
  if (del) {
    e.stopPropagation();
    const id = del.dataset.delOutfit;
    try {
      await deleteOutfit(id);
      state.outfits = state.outfits.filter((o) => o.id !== id);
      renderSavedOutfits();
      showToast('Убрала из любимых');
    } catch (err) {
      showToast('Ошибка: ' + err.message);
    }
    return;
  }
  const row = e.target.closest('[data-open-saved-outfit]');
  if (row) {
    openSavedOutfitModal(row.dataset.openSavedOutfit);
  }
});

// -------- SAVED OUTFIT VIEWER MODAL --------

function openSavedOutfitModal(outfitId) {
  const o = state.outfits.find((x) => x.id === outfitId);
  if (!o) return;
  const byId = new Map(state.items.map((i) => [i.id, i]));
  const pieces = (o.item_ids || []).map((id) => byId.get(id)).filter(Boolean);
  const colsClass = pieces.length === 2 ? 'cols-2' : '';
  const hasLaundry = pieces.some((p) => p.in_laundry);

  $('saved-outfit-modal-title').textContent = o.title || 'Сохранённый образ';
  $('saved-outfit-modal-body').innerHTML = `
    <div class="tag-list" style="margin:0 0 12px">
      ${o.occasion ? `<span class="soft-tag rose">${esc(o.occasion)}</span>` : ''}
      <span class="soft-tag ${hasLaundry ? '' : 'sage'}">${hasLaundry ? '🧺 часть вещей в стирке' : '✨ всё чистое'}</span>
    </div>

    ${
      pieces.length
        ? `<div class="collage-grid ${colsClass}" id="saved-modal-grid">
            ${pieces
              .map(
                (p) => `
              <div class="collage-item ${p.in_laundry ? 'in-laundry-tile' : ''}" data-saved-open-item="${esc(p.id)}">
                <img src="${esc(getItemImg(p))}" alt="${esc(p.name)}" />
                <span class="collage-role-pill">${esc(isPerfume(p) ? 'Парфюм' : isOpticalGlasses(p) ? 'Очки' : CAT_LABELS[p.category] || 'Вещь')}</span>
                ${p.in_laundry ? `<span class="collage-laundry-tag">🧺 в стирке</span>` : ''}
                <span class="collage-item-lbl">${esc(p.name)}</span>
              </div>`
              )
              .join('')}
          </div>`
        : '<p class="muted-sm">Вещи из этого образа были удалены из шкафа.</p>'
    }

    ${o.weather_summary ? `<div class="outfit-weather-line">🌤️ ${esc(o.weather_summary)}</div>` : ''}
    ${o.reason ? `<p class="outfit-why">${esc(o.reason)}</p>` : ''}

    <div class="outfit-nav-bar" style="margin-top:12px">
      <button type="button" class="btn btn-outline btn-sm flex-1" id="saved-mod-collage">🖼️ Сделать коллаж</button>
      <button type="button" class="btn btn-soft btn-sm flex-1" id="saved-mod-edit">✨ Поменять вещи</button>
    </div>
    <div class="outfit-actions">
      <button type="button" class="btn btn-primary btn-sm flex-1" id="saved-mod-wear">✓ Надела сегодня</button>
      <button type="button" class="btn btn-danger-soft btn-sm" id="saved-mod-del">Удалить</button>
    </div>
  `;

  $('saved-modal-grid')?.addEventListener('click', (ev) => {
    const tile = ev.target.closest('[data-saved-open-item]');
    if (!tile) return;
    closeModal('outfit-modal');
    openItemDetail(tile.dataset.savedOpenItem);
  });

  $('saved-mod-collage')?.addEventListener('click', () => {
    openCollageModal({
      title: o.title,
      occasion: o.occasion,
      item_ids: o.item_ids,
      weather_fit: o.weather_summary || '',
      why_it_works: o.reason || ''
    });
  });

  $('saved-mod-edit')?.addEventListener('click', () => {
    const cleanPieces = pieces.filter((p) => !p.in_laundry);
    if (!pieces.length) return;
    const loaded = {
      title: o.title || 'Сохранённый образ',
      item_ids: pieces.map((p) => p.id),
      vibe_tags: [o.occasion || 'любимый', 'из сохранённых'],
      constraint_badges: [],
      weather_fit: o.weather_summary || '',
      why_it_works: o.reason || '',
      styling_tip: 'Нажми ↻ на любой вещи, чтобы заменить только её.'
    };
    state.swapTried = {};
    state.outfitHistory.push(loaded);
    state.outfitIndex = state.outfitHistory.length - 1;
    renderOutfits();
    closeModal('outfit-modal');
    window.scrollTo({ top: 0, behavior: 'smooth' });
    showToast(
      cleanPieces.length < pieces.length
        ? 'Открыла образ! Вещи в стирке можешь заменить кнопкой ↻'
        : 'Открыла образ — нажимай ↻ на любой вещи ✨'
    );
  });

  $('saved-mod-wear')?.addEventListener('click', async () => {
    const btn = $('saved-mod-wear');
    const cleanToWear = pieces.filter((p) => !p.in_laundry);
    if (!cleanToWear.length) {
      showToast('Все вещи этого образа сейчас в стирке 🧺');
      return;
    }
    btn.disabled = true;
    try {
      const autoLaundered = state.isDemo ? [] : await markItemsWorn(cleanToWear);
      const nowIso = new Date().toISOString();
      cleanToWear.forEach((p) => {
        p.wear_count = (p.wear_count || 0) + 1;
        p.wears_since_wash = (p.wears_since_wash || 0) + 1;
        p.last_worn_at = nowIso;
        const maxW = Number(p.max_wears ?? 2);
        if (maxW > 0 && p.wears_since_wash >= maxW) {
          p.in_laundry = true;
          p.laundry_since = nowIso;
          if (state.isDemo) autoLaundered.push(p.name);
        }
      });
      renderAll();
      closeModal('outfit-modal');
      showToast(
        autoLaundered.length
          ? `Отметила образ! 🧺 В стирку уехало: ${autoLaundered.join(', ')}`
          : 'Отметила образ и обновила счётчик носок ✨',
        3600
      );
    } catch (err) {
      showToast('Ошибка: ' + err.message);
      btn.disabled = false;
    }
  });

  $('saved-mod-del')?.addEventListener('click', async () => {
    try {
      if (!state.isDemo) await deleteOutfit(o.id);
      state.outfits = state.outfits.filter((x) => x.id !== o.id);
      renderSavedOutfits();
      closeModal('outfit-modal');
      showToast('Убрала из любимых');
    } catch (err) {
      showToast('Ошибка: ' + err.message);
    }
  });

  openModal('outfit-modal');
}

// -------- PINTEREST / POLYVORE FLAT-LAY COLLAGE GENERATOR (1080x1350 PNG) --------
// Seamless unified white canvas: removes each garment's studio cream background
// via adaptive 4-corner bilinear flood-fill and arranges cutouts organically!

let currentCollageBlob = null;
let currentCollageFilename = 'atelier-outfit.png';

function loadCanvasImage(src) {
  return new Promise((resolve) => {
    if (!src) { resolve(null); return; }
    const img = new Image();
    if (!src.startsWith('data:') && !src.startsWith('blob:')) {
      img.crossOrigin = 'anonymous';
    }
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

// Adaptive 4-corner edge flood-fill cutout (handles studio cream gradients + white items safely!)
function cutoutCatalogImage(img, category) {
  if (!img || !img.width || !img.height) return null;
  const maxDim = 560;
  const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
  const w = Math.max(1, Math.round(img.width * scale));
  const h = Math.max(1, Math.round(img.height * scale));

  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, 0, 0, w, h);

  let imgData;
  try {
    imgData = ctx.getImageData(0, 0, w, h);
  } catch {
    return c; // CORS fallback
  }
  const d = imgData.data;

  // Average 4 corner patches (4x4 each) to model the exact smooth studio lighting gradient
  const samplePatch = (sx, sy) => {
    let r = 0, g = 0, b = 0, cnt = 0;
    for (let dy = 0; dy < 4; dy++) {
      for (let dx = 0; dx < 4; dx++) {
        const px = Math.min(w - 1, Math.max(0, sx + dx));
        const py = Math.min(h - 1, Math.max(0, sy + dy));
        const idx = (py * w + px) * 4;
        r += d[idx]; g += d[idx + 1]; b += d[idx + 2]; cnt++;
      }
    }
    return [r / cnt, g / cnt, b / cnt];
  };

  const cTL = samplePatch(2, 2);
  const cTR = samplePatch(w - 6, 2);
  const cBL = samplePatch(2, h - 6);
  const cBR = samplePatch(w - 6, h - 6);

  const bgDistAt = (x, y) => {
    const u = x / Math.max(1, w - 1);
    const v = y / Math.max(1, h - 1);
    const bgR = (1 - u) * (1 - v) * cTL[0] + u * (1 - v) * cTR[0] + (1 - u) * v * cBL[0] + u * v * cBR[0];
    const bgG = (1 - u) * (1 - v) * cTL[1] + u * (1 - v) * cTR[1] + (1 - u) * v * cBL[1] + u * v * cBR[1];
    const bgB = (1 - u) * (1 - v) * cTL[2] + u * (1 - v) * cTR[2] + (1 - u) * v * cBL[2] + u * v * cBR[2];
    const idx = (y * w + x) * 4;
    const dr = d[idx] - bgR;
    const dg = d[idx + 1] - bgG;
    const db = d[idx + 2] - bgB;
    return Math.sqrt(dr * dr + dg * dg + db * db);
  };

  const runFloodFill = (tol) => {
    const bgMask = new Uint8Array(w * h);
    const queue = new Int32Array(w * h);
    let qHead = 0, qTail = 0;

    const trySeed = (x, y) => {
      const p = y * w + x;
      if (bgMask[p]) return;
      if (bgDistAt(x, y) <= tol) {
        bgMask[p] = 1;
        queue[qTail++] = p;
      }
    };

    for (let x = 0; x < w; x++) { trySeed(x, 0); trySeed(x, h - 1); }
    for (let y = 0; y < h; y++) { trySeed(0, y); trySeed(w - 1, y); }

    while (qHead < qTail) {
      const p = queue[qHead++];
      const x = p % w;
      const y = (p - x) / w;
      const idx0 = p * 4;
      const r0 = d[idx0], g0 = d[idx0 + 1], b0 = d[idx0 + 2];

      const checkNbr = (nx, ny) => {
        if (nx < 0 || nx >= w || ny < 0 || ny >= h) return;
        const np = ny * w + nx;
        if (bgMask[np]) return;
        const distBg = bgDistAt(nx, ny);
        if (distBg <= tol) {
          bgMask[np] = 1;
          queue[qTail++] = np;
        } else if (distBg <= tol + 8) {
          // Allow stepping across gentle studio shadow gradients smoothly
          const ni = np * 4;
          const step = Math.abs(d[ni] - r0) + Math.abs(d[ni + 1] - g0) + Math.abs(d[ni + 2] - b0);
          if (step <= 14) {
            bgMask[np] = 1;
            queue[qTail++] = np;
          }
        }
      };

      checkNbr(x - 1, y);
      checkNbr(x + 1, y);
      checkNbr(x, y - 1);
      checkNbr(x, y + 1);
    }

    // For bags & straps (enclosed handle holes!): also clear interior pure-background holes in upper 58%
    if (category === 'bag' || category === 'dress' || category === 'accessory') {
      const holeTol = Math.min(12, tol * 0.72);
      const maxHoleY = category === 'bag' ? Math.floor(h * 0.62) : Math.floor(h * 0.45);
      for (let y = 2; y < maxHoleY; y++) {
        for (let x = 2; x < w - 2; x++) {
          const p = y * w + x;
          if (!bgMask[p] && bgDistAt(x, y) <= holeTol) {
            bgMask[p] = 1;
          }
        }
      }
    }

    return { bgMask, bgCount: qTail };
  };

  // Try standard tolerance; if item is ultra-light and >82% got marked as bg, fall back to stricter tolerance
  let tol = 18;
  let { bgMask, bgCount } = runFloodFill(tol);
  if (bgCount > w * h * 0.84) {
    tol = 11;
    ({ bgMask, bgCount } = runFloodFill(tol));
  }

  // Apply clean alpha + 1px soft edge feathering + find tight opaque bounding box
  let minX = w, minY = h, maxX = 0, maxY = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = y * w + x;
      const idx = p * 4;
      if (bgMask[p]) {
        d[idx + 3] = 0;
      } else {
        // Soft anti-alias pixels immediately touching background
        const touchesBg =
          (x > 0 && bgMask[p - 1]) ||
          (x < w - 1 && bgMask[p + 1]) ||
          (y > 0 && bgMask[p - w]) ||
          (y < h - 1 && bgMask[p + w]);
        if (touchesBg) {
          const dist = bgDistAt(x, y);
          const alpha = Math.max(0, Math.min(255, Math.round(((dist - tol * 0.5) / 14) * 255)));
          d[idx + 3] = alpha;
        }
        if (d[idx + 3] > 35) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
  }

  ctx.putImageData(imgData, 0, 0);
  if (maxX <= minX || maxY <= minY) return c;

  const pad = 4;
  const cx = Math.max(0, minX - pad);
  const cy = Math.max(0, minY - pad);
  const cw = Math.min(w - cx, maxX - minX + pad * 2 + 1);
  const ch = Math.min(h - cy, maxY - minY + pad * 2 + 1);

  const trimmed = document.createElement('canvas');
  trimmed.width = cw;
  trimmed.height = ch;
  trimmed.getContext('2d').drawImage(c, cx, cy, cw, ch, 0, 0, cw, ch);
  return trimmed;
}

function drawCutoutFitted(ctx, cutout, box, rotDeg = 0) {
  if (!cutout || !cutout.width || !cutout.height) return;
  const scale = Math.min(box.w / cutout.width, box.h / cutout.height);
  const dw = cutout.width * scale;
  const dh = cutout.height * scale;
  const cx = box.x + box.w / 2;
  const cy = box.y + box.h / 2;

  ctx.save();
  ctx.translate(cx, cy);
  if (rotDeg) ctx.rotate((rotDeg * Math.PI) / 180);
  ctx.shadowColor = 'rgba(52, 42, 38, 0.11)';
  ctx.shadowBlur = 22;
  ctx.shadowOffsetY = 9;
  ctx.drawImage(cutout, -dw / 2, -dh / 2, dw, dh);
  ctx.restore();
}

async function generateOutfitCollageBlob(outfit) {
  const byId = new Map(state.items.map((i) => [i.id, i]));
  const pieces = (outfit.item_ids || []).map((id) => byId.get(id)).filter(Boolean);
  if (!pieces.length) throw new Error('В образе нет вещей');

  const W = 1080;
  const H = 1350;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');

  // Pure clean Pinterest flat-lay canvas (soft luminous white, zero cards/borders!)
  const bg = ctx.createLinearGradient(0, 0, W, H);
  bg.addColorStop(0, '#FFFFFF');
  bg.addColorStop(0.7, '#FDFBF8');
  bg.addColorStop(1, '#FAF5EE');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);

  // Load & seamlessly cut out every garment
  const rawImgs = await Promise.all(pieces.map((p) => loadCanvasImage(getItemImg(p))));
  const cutouts = new Map();
  pieces.forEach((p, i) => {
    const cut = cutoutCatalogImage(rawImgs[i], p.category);
    if (cut) cutouts.set(p.id, cut);
  });

  const dress = pieces.find((p) => p.category === 'dress');
  const top = pieces.find((p) => p.category === 'top');
  const bottom = pieces.find((p) => p.category === 'bottom');
  const outers = pieces.filter((p) => p.category === 'outerwear');
  const midOuter = outers.find(isMidLayer);
  const coatOuter = outers.find(isTrueCoatOrJacket);
  const outer = coatOuter || midOuter || outers[0];
  const shoes = pieces.find((p) => p.category === 'shoes');
  const bag = pieces.find((p) => p.category === 'bag');
  const accs = pieces.filter((p) => p.category === 'accessory');

  // Organic Polyvore / Pinterest composition (draw back-to-front for natural gentle overlap!)
  if (dress) {
    // Dress hero on left, jacket/outer top-right, bag mid-right, shoes bottom-right, accessories floating in middle
    drawCutoutFitted(ctx, cutouts.get(dress.id), { x: 55, y: 85, w: 510, h: 1120 }, 0);
    if (midOuter && coatOuter) {
      drawCutoutFitted(ctx, cutouts.get(midOuter.id), { x: 495, y: 80, w: 380, h: 420 }, -1.5);
      drawCutoutFitted(ctx, cutouts.get(coatOuter.id), { x: 650, y: 180, w: 390, h: 460 }, 1.2);
    } else if (outer) {
      drawCutoutFitted(ctx, cutouts.get(outer.id), { x: 515, y: 95, w: 505, h: 555 }, 1.2);
    }
    if (bag) {
      const bagBox = outer
        ? { x: 650, y: 615, w: 375, h: 420 }
        : { x: 575, y: 270, w: 430, h: 500 };
      drawCutoutFitted(ctx, cutouts.get(bag.id), bagBox, 0);
    }
    if (shoes) {
      drawCutoutFitted(ctx, cutouts.get(shoes.id), { x: 475, y: 955, w: 430, h: 325 }, -1);
    }
    if (accs.length) {
      const zone = outer
        ? { x: 485, y: 630, w: 230, h: 310 }
        : { x: 560, y: 95, w: 440, h: 200 };
      accs.forEach((a, idx) => {
        const subH = zone.h / accs.length;
        drawCutoutFitted(ctx, cutouts.get(a.id), { x: zone.x, y: zone.y + idx * subH, w: zone.w, h: subH - 8 }, idx % 2 ? 2 : -2);
      });
    }
  } else {
    // Classic Pinterest lookbook layout (just like the reference!):
    // Supports 3-layer cascade: base top -> mid-layer (zip/cardigan) -> coat/jacket!
    if (top && midOuter && coatOuter) {
      drawCutoutFitted(ctx, cutouts.get(top.id), { x: 40, y: 40, w: 385, h: 470 }, -2);
      drawCutoutFitted(ctx, cutouts.get(midOuter.id), { x: 315, y: 75, w: 415, h: 495 }, 0);
      drawCutoutFitted(ctx, cutouts.get(coatOuter.id), { x: 600, y: 115, w: 445, h: 530 }, 1.5);
    } else if (top && outer) {
      drawCutoutFitted(ctx, cutouts.get(top.id), { x: 55, y: 45, w: 505, h: 545 }, -1.5);
      drawCutoutFitted(ctx, cutouts.get(outer.id), { x: 395, y: 115, w: 625, h: 575 }, 0.8);
    } else if (top) {
      drawCutoutFitted(ctx, cutouts.get(top.id), { x: 215, y: 55, w: 650, h: 565 }, 0);
    } else if (outer) {
      drawCutoutFitted(ctx, cutouts.get(outer.id), { x: 215, y: 55, w: 650, h: 585 }, 0);
    }

    if (bottom) {
      const bBox = isShorts(bottom)
        ? { x: 75, y: 625, w: 430, h: 455 }
        : { x: 45, y: 575, w: 445, h: 715 };
      drawCutoutFitted(ctx, cutouts.get(bottom.id), bBox, 0);
    }

    if (bag) {
      drawCutoutFitted(ctx, cutouts.get(bag.id), { x: 695, y: 805, w: 345, h: 465 }, 0);
    }

    if (shoes) {
      const shBox = bag
        ? { x: 430, y: 970, w: 345, h: 315 }
        : { x: 515, y: 900, w: 470, h: 375 };
      drawCutoutFitted(ctx, cutouts.get(shoes.id), shBox, -1);
    }

    if (accs.length) {
      // Center-right details showcase island (hair ties, clips, scarf, jewelry, glasses, lip gloss!)
      const cols = accs.length === 1 ? 1 : 2;
      const rows = Math.ceil(accs.length / cols);
      const zone = { x: 495, y: 655, w: bag ? 515 : 515, h: 310 };
      const cellW = zone.w / cols;
      const cellH = zone.h / rows;
      accs.forEach((a, idx) => {
        const r = Math.floor(idx / cols);
        const col = idx % cols;
        drawCutoutFitted(
          ctx,
          cutouts.get(a.id),
          { x: zone.x + col * cellW + 8, y: zone.y + r * cellH + 8, w: cellW - 16, h: cellH - 16 },
          idx % 2 === 0 ? -2 : 2
        );
      });
    }
  }

  // Ultra-subtle signature watermark at bottom edge (barely visible, zero clutter)
  ctx.textAlign = 'center';
  ctx.fillStyle = 'rgba(117, 101, 93, 0.34)';
  ctx.font = '600 16px Manrope, -apple-system, sans-serif';
  ctx.fillText('ATELIER', W / 2, H - 22);

  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (!blob) reject(new Error('Не удалось собрать картинку'));
        else resolve(blob);
      },
      'image/png',
      0.95
    );
  });
}

async function openCollageModal(outfit) {
  showToast('Собираю коллаж... 🖼️', 1500);
  try {
    const blob = await generateOutfitCollageBlob(outfit);
    currentCollageBlob = blob;
    const slug = (outfit.title || 'outfit')
      .toLowerCase()
      .replace(/[^a-zа-я0-9]+/gi, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 32) || 'outfit';
    currentCollageFilename = `atelier-${slug}.png`;

    const imgEl = $('collage-preview-img');
    if (imgEl.dataset.objUrl) URL.revokeObjectURL(imgEl.dataset.objUrl);
    const url = URL.createObjectURL(blob);
    imgEl.dataset.objUrl = url;
    imgEl.src = url;

    openModal('collage-modal');
  } catch (err) {
    console.error(err);
    showToast('Не удалось сделать коллаж: ' + (err.message || 'ошибка'), 3200);
  }
}

$('collage-share-btn')?.addEventListener('click', async () => {
  if (!currentCollageBlob) return;
  const file = new File([currentCollageBlob], currentCollageFilename, { type: 'image/png' });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try {
      await navigator.share({
        title: 'Мой образ из Atelier',
        files: [file]
      });
      return;
    } catch (err) {
      if (err?.name === 'AbortError') return;
    }
  }
  // Fallback to direct download if Web Share API isn't available (e.g. desktop)
  $('collage-download-btn')?.click();
});

$('collage-download-btn')?.addEventListener('click', () => {
  if (!currentCollageBlob) return;
  const url = URL.createObjectURL(currentCollageBlob);
  const a = document.createElement('a');
  a.href = url;
  a.download = currentCollageFilename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
  showToast('Коллаж скачан! 🖼️');
});

// -------- TAB 2: CLOSET --------

$('category-chips').addEventListener('click', (e) => {
  const btn = e.target.closest('[data-cat]');
  if (!btn) return;
  state.closetCat = btn.dataset.cat;
  document.querySelectorAll('[data-cat]').forEach((b) =>
    b.classList.toggle('active', b.dataset.cat === state.closetCat)
  );
  renderCloset();
});

$('closet-subfilters').addEventListener('click', (e) => {
  const btn = e.target.closest('[data-sub]');
  if (!btn) return;
  state.closetSub = btn.dataset.sub;
  document.querySelectorAll('[data-sub]').forEach((b) =>
    b.classList.toggle('active', b.dataset.sub === state.closetSub)
  );
  renderCloset();
});

$('closet-search').addEventListener('input', (e) => {
  state.closetQuery = e.target.value.trim().toLowerCase();
  renderCloset();
});

function renderCloset() {
  const grid = $('closet-grid');
  let list = state.items.slice();

  if (state.closetCat !== 'all') {
    list = list.filter((i) => i.category === state.closetCat);
  }
  if (state.closetSub === 'clean') list = list.filter((i) => !i.in_laundry);
  if (state.closetSub === 'polish') list = list.filter((i) => i.needs_polish);
  if (state.closetSub === 'fav') list = list.filter((i) => i.favorite);
  if (state.closetSub === 'warm') list = list.filter((i) => (i.warmth || 2) >= 3);
  if (state.closetSub === 'light') list = list.filter((i) => (i.warmth || 2) <= 2);

  // Queue banner in Closet
  const qBar = $('polish-queue-bar');
  if (qBar) {
    const qCount = state.items.filter((i) => i.needs_polish).length;
    if (qCount > 0) {
      qBar.innerHTML = `<span>🪄 В очереди на разбор и ретушь: <b>${qCount}</b> шт.</span><span class="muted-xs">Скажи агенту «отполируй шкаф»</span>`;
      qBar.classList.remove('hidden');
    } else {
      qBar.classList.add('hidden');
    }
  }

  if (state.closetQuery) {
    const q = state.closetQuery;
    list = list.filter((i) => {
      const hay = [
        i.name,
        i.subcategory,
        CAT_LABELS[i.category],
        ...(i.colors || []),
        ...(i.styles || []),
        ...(i.seasons || []),
        i.fit,
        i.notes
      ]
        .join(' ')
        .toLowerCase();
      return hay.includes(q);
    });
  }

  if (!list.length) {
    grid.innerHTML = `
      <div class="empty-state">
        <div class="empty-ic">👚</div>
        <h3>${state.items.length ? 'Ничего не нашлось' : 'Пока пусто'}</h3>
        <p>${
          state.items.length
            ? 'Попробуй сбросить фильтр или поискать другое слово.'
            : 'Нажми «＋» внизу справа и сфоткай свою первую вещь.'
        }</p>
      </div>`;
    return;
  }

  grid.innerHTML = list
    .map((it) => {
      const img = getItemImg(it);
      const cat = CAT_LABELS[it.category] || 'Вещь';
      const metaParts = [cat, ...(it.styles || []).slice(0, 1), ...(it.seasons || []).slice(0, 2)].filter(Boolean);
      const colorsLabel = (it.colors || []).length
        ? it.colors.join(' · ')
        : it.needs_polish
        ? 'цвета при разборе'
        : 'цвет не указан';
      const wearPill = getWearCounterBadge(it);
      return `
        <div class="item-card ${it.in_laundry ? 'is-laundry' : ''}" data-item-id="${esc(it.id)}">
          <div class="item-photo-box">
            <img src="${esc(img)}" alt="${esc(it.name)}" loading="lazy" />
            ${hasSecondPhoto(it) ? `<span class="card-multi-badge" title="Есть 2 фото (перед + спинка)">📷 2</span>` : ''}
            <button type="button" class="card-laundry-btn ${it.in_laundry ? 'active' : ''}"
              data-toggle-laundry="${esc(it.id)}"
              title="${it.in_laundry ? 'Вернуть из стирки' : 'Отправить в стирку'}">🧺</button>
            ${
              it.in_laundry
                ? `<span class="laundry-ribbon">В стирке</span>`
                : it.needs_polish
                ? `<span class="polish-ribbon">🪄 В очереди</span>`
                : ''
            }
          </div>
          <div class="item-card-body">
            <div class="item-card-name">${it.favorite ? '⭐ ' : ''}${esc(it.name)}</div>
            <div class="item-card-meta">
              <span>${esc(it.subcategory || cat)}</span>
              <span>${esc(WARMTH_SHORT[it.warmth] || '')}</span>
            </div>
            ${metaParts.length > 1 ? `<div class="item-card-tags">${esc(metaParts.join(' · '))}</div>` : ''}
            <div class="item-colors-bar">
              <div class="item-colors-left">
                <span class="color-swatch-xs" style="background:${esc(it.color_hex || '#D8C7BC')}"></span>
                <span class="item-colors-txt">${esc(colorsLabel)}</span>
              </div>
              ${wearPill}
            </div>
          </div>
        </div>`;
    })
    .join('');
}

$('closet-grid').addEventListener('click', async (e) => {
  const laundryBtn = e.target.closest('[data-toggle-laundry]');
  if (laundryBtn) {
    e.stopPropagation();
    await handleToggleLaundry(laundryBtn.dataset.toggleLaundry);
    return;
  }
  const card = e.target.closest('[data-item-id]');
  if (card) {
    openItemDetail(card.dataset.itemId);
  }
});

async function handleToggleLaundry(id) {
  const it = state.items.find((x) => x.id === id);
  if (!it) return;
  const next = !it.in_laundry;
  const since = next ? new Date().toISOString() : null;
  // Optimistic update (returning from laundry resets wear counter to 0!)
  const prevWears = it.wears_since_wash || 0;
  it.in_laundry = next;
  it.laundry_since = since;
  if (!next) it.wears_since_wash = 0;
  if (next && state.anchorItemId === id) state.anchorItemId = null;
  renderAll();
  showToast(next ? `🧺 «${it.name}» уехала в стирку` : `✨ «${it.name}» чистая, счётчик носок сброшен`);
  if (state.isDemo) return;
  try {
    const patch = { in_laundry: next, laundry_since: since };
    if (!next) patch.wears_since_wash = 0;
    await updateItem(id, patch);
  } catch (err) {
    it.in_laundry = !next;
    it.wears_since_wash = prevWears;
    renderAll();
    showToast('Не удалось обновить стирку: ' + err.message);
  }
}

// -------- TAB 3: LAUNDRY --------

function renderLaundry() {
  const list = state.items.filter((i) => i.in_laundry);
  const grid = $('laundry-grid');
  const clearBtn = $('clear-all-laundry-btn');

  if (!list.length) {
    clearBtn.classList.add('hidden');
    grid.innerHTML = `
      <div class="empty-state">
        <div class="empty-ic">🫧</div>
        <h3>Корзина стирки пуста</h3>
        <p>Все вещи чистые и участвуют в подборе образов. Нажми на значок 🧺 на любой карточке в шкафу, чтобы убрать вещь в стирку.</p>
      </div>`;
    return;
  }

  clearBtn.classList.remove('hidden');
  grid.innerHTML = list
    .map(
      (it) => `
      <div class="item-card" data-item-id="${esc(it.id)}">
        <div class="item-photo-box">
          <img src="${esc(getItemImg(it))}" alt="${esc(it.name)}" loading="lazy" />
          <span class="laundry-ribbon">с ${esc(formatDaysAgo(it.laundry_since))}</span>
        </div>
        <div class="item-card-body">
          <div class="item-card-name">${esc(it.name)}</div>
          <div class="item-card-meta"><span>${esc(CAT_LABELS[it.category] || 'Вещь')}</span></div>
        </div>
        <button type="button" class="laundry-return-btn" data-return-laundry="${esc(it.id)}">✨ Вернуть в шкаф</button>
      </div>`
    )
    .join('');
}

$('laundry-grid').addEventListener('click', async (e) => {
  const ret = e.target.closest('[data-return-laundry]');
  if (ret) {
    e.stopPropagation();
    await handleToggleLaundry(ret.dataset.returnLaundry);
    return;
  }
  const card = e.target.closest('[data-item-id]');
  if (card) openItemDetail(card.dataset.itemId);
});

$('clear-all-laundry-btn').addEventListener('click', async () => {
  const btn = $('clear-all-laundry-btn');
  btn.disabled = true;
  try {
    if (!state.isDemo) await clearAllLaundry(state.user.id);
    state.items.forEach((i) => {
      i.in_laundry = false;
      i.laundry_since = null;
      i.wears_since_wash = 0;
    });
    renderAll();
    showToast('🫧 Всё постирано и вернулось в шкаф!');
  } catch (err) {
    showToast('Ошибка: ' + err.message);
  } finally {
    btn.disabled = false;
  }
});

// -------- TAB 4: IDEAS / SHOPPING (QUIET) --------

$('ideas-mode-tabs').addEventListener('click', (e) => {
  const btn = e.target.closest('[data-ideas-mode]');
  if (!btn) return;
  state.ideasMode = btn.dataset.ideasMode;
  document.querySelectorAll('[data-ideas-mode]').forEach((b) =>
    b.classList.toggle('active', b.dataset.ideasMode === state.ideasMode)
  );
  $('ideas-gaps-box').classList.toggle('hidden', state.ideasMode !== 'capsule_gaps');
  $('ideas-search-box').classList.toggle('hidden', state.ideasMode !== 'search');
});

const RU_FASHION_DICT = [
  ['юбка миди', 'midi skirt'], ['мини юбка', 'mini skirt'], ['мини-юбка', 'mini skirt'], ['юбка', 'skirt'],
  ['брюки палаццо', 'wide leg tailored trousers'], ['палаццо', 'wide leg trousers'], ['классические брюки', 'tailored trousers'], ['брюки', 'trousers'],
  ['джинсы', 'jeans'], ['шорты', 'shorts'], ['лосины', 'leggings'], ['легинсы', 'leggings'],
  ['лоферы', 'loafers'], ['балетки', 'ballet flats'], ['мэри джейн', 'mary jane flats'], ['сандалии', 'leather sandals'],
  ['босоножки', 'strappy sandals'], ['мюли', 'mules'], ['ботильоны', 'ankle boots'], ['сапоги', 'boots'],
  ['кроссовки', 'sneakers'], ['кеды', 'canvas sneakers'], ['туфли', 'heels'], ['слингбэки', 'slingback heels'],
  ['тренч', 'trench coat'], ['пальто', 'wool coat'], ['полупальто', 'cropped coat'], ['куртка', 'jacket'],
  ['кожанка', 'faux leather jacket'], ['кожаная куртка', 'leather jacket'], ['бомбер', 'bomber jacket'],
  ['джинсовка', 'denim jacket'], ['пиджак', 'blazer'], ['жакет', 'blazer'], ['кардиган', 'cardigan'],
  ['свитер', 'knit sweater'], ['свитшот', 'sweatshirt'], ['худи', 'hoodie'], ['зипка', 'zip hoodie'],
  ['рубашка', 'button down shirt'], ['блузка', 'blouse'], ['лонгслив', 'long sleeve top'], ['футболка', 't-shirt'],
  ['майка', 'tank top'], ['топ', 'top'], ['корсет', 'corset top'], ['боди', 'bodysuit'], ['платье', 'dress'],
  ['сумка-тоут', 'leather tote bag'], ['тоут', 'tote bag'], ['шоппер', 'shopper tote bag'], ['рюкзак', 'backpack'],
  ['мини-сумка', 'mini bag'], ['багет', 'shoulder baguette bag'], ['сумка', 'bag'],
  ['ремень', 'leather belt'], ['шарф', 'scarf'], ['очки', 'sunglasses'], ['крабик', 'hair claw clip'],
  ['резинка', 'silk hair scrunchie'], ['заколка', 'hair clip'], ['ободок', 'headband'], ['кепка', 'baseball cap'],
  ['носки', 'crew socks'], ['серьги', 'earrings'], ['кольца', 'rings'], ['цепочка', 'necklace'], ['часы', 'watch'],
  ['молочный', 'cream'], ['молочная', 'cream'], ['молочные', 'cream'], ['кремовый', 'cream'], ['кремовая', 'cream'],
  ['белый', 'white'], ['белая', 'white'], ['белые', 'white'], ['чёрный', 'black'], ['чёрная', 'black'], ['чёрные', 'black'],
  ['черный', 'black'], ['черная', 'black'], ['черные', 'black'],
  ['шоколадный', 'chocolate brown'], ['шоколадная', 'chocolate brown'], ['шоколадные', 'chocolate brown'],
  ['коричневый', 'brown'], ['коричневая', 'brown'], ['коричневые', 'brown'],
  ['бежевый', 'beige'], ['бежевая', 'beige'], ['бежевые', 'beige'], ['кэмел', 'camel'],
  ['бордовый', 'burgundy'], ['бордовая', 'burgundy'], ['бордовые', 'burgundy'], ['винный', 'wine red'],
  ['серый', 'grey'], ['серая', 'grey'], ['серые', 'grey'], ['графитовый', 'charcoal grey'],
  ['тёмно-синий', 'navy'], ['темно-синий', 'navy'], ['синий', 'blue'], ['голубой', 'light blue'],
  ['розовый', 'dusty pink'], ['пыльно-розовый', 'dusty rose'], ['пудровый', 'blush pink'],
  ['зелёный', 'green'], ['зеленый', 'green'], ['оливковый', 'olive green'], ['красный', 'red'],
  ['оверсайз', 'oversized'], ['приталенный', 'fitted'], ['приталенная', 'fitted'], ['широкие', 'wide leg'],
  ['прямые', 'straight leg'], ['кожаный', 'leather'], ['кожаная', 'leather'], ['кожаные', 'leather'],
  ['сатиновая', 'satin'], ['сатиновый', 'satin'], ['шёлковая', 'silk'], ['шелковая', 'silk'],
  ['вязаный', 'knit'], ['вязаная', 'knit'], ['льняная', 'linen'], ['льняные', 'linen'],
  ['хлопковая', 'cotton'], ['укороченный', 'cropped'], ['укороченная', 'cropped'],
  ['длинный', 'long'], ['длинная', 'maxi'], ['миди', 'midi'], ['мини', 'mini'],
  ['базовый', 'basic'], ['базовая', 'basic'], ['под джинсы', ''], ['на лето', 'summer'], ['на зиму', 'winter']
];

function ruFashionToEn(ruQuery) {
  let s = String(ruQuery || '').trim().toLowerCase();
  for (const [ru, en] of RU_FASHION_DICT) {
    if (s.includes(ru)) {
      s = s.split(ru).join(` ${en} `);
    }
  }
  // Remove leftover Russian filler words (если остались неизвестные — оставим исходный фоллбэк)
  const cleanedEn = s
    .replace(/[а-яё]+/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return cleanedEn.length >= 3 ? `women ${cleanedEn}` : ruQuery.trim();
}

function guessCategoryFromText(text) {
  const s = String(text || '').toLowerCase();
  if (/юбк|брюк|джинс|шорт|лосин|легинс|палаццо/.test(s)) return 'bottom';
  if (/плать/.test(s)) return 'dress';
  if (/лофер|балетк|сандал|босонож|мюл|ботильон|сапог|кроссов|кед|туфл|слингбэк/.test(s)) return 'shoes';
  if (/сумк|шоппер|тоут|рюкзак|багет|клатч/.test(s)) return 'bag';
  if (/тренч|пальт|куртк|бомбер|пиджак|жакет|кардиган|зипк|джинсовк/.test(s)) return 'outerwear';
  if (/ремен|шарф|очк|крабик|резинк|заколк|ободок|серьг|кольц|цепочк|часы|носк|кепк|блеск|парфюм/.test(s)) return 'accessory';
  return 'top';
}

function makeGapGhostSvg(title, category, colorHex = '#C88288') {
  const s = String(title || '').toLowerCase();
  const fill = colorHex || '#C88288';
  let shape = '';
  if (/юбк/.test(s)) {
    shape = '<path d="M148 108 L252 108 L295 365 Q200 385 105 365 Z"/>';
  } else if (/брюк|палаццо|джинс/.test(s) || category === 'bottom') {
    shape = '<path d="M134 102 L266 102 L292 372 L212 372 L200 220 L188 372 L108 372 Z"/>';
  } else if (/тренч|пальт|куртк/.test(s) || category === 'outerwear') {
    shape = '<path d="M142 96 L180 96 L200 155 L220 96 L258 96 L318 160 L296 290 L268 278 L280 376 L120 376 L132 278 L104 290 L82 160 Z"/><line x1="126" y1="226" x2="274" y2="226" stroke="rgba(255,255,255,0.65)" stroke-width="8"/>';
  } else if (/сандал|босонож|мюл/.test(s)) {
    shape = '<path d="M88 286 Q190 278 312 296 Q320 318 300 326 L92 326 Q78 314 88 286 Z"/><path d="M132 288 Q168 232 235 245 Q255 262 246 292" fill="none" stroke="' + fill + '" stroke-width="18" stroke-linecap="round"/>';
  } else if (/лофер|балетк|обув|туфл|кроссов/.test(s) || category === 'shoes') {
    shape = '<path d="M88 242 Q120 276 196 260 L248 274 Q314 282 316 312 Q316 330 294 332 L92 332 Q78 320 82 286 Z"/>';
  } else if (/ремен/.test(s)) {
    shape = '<ellipse cx="200" cy="240" rx="112" ry="52" fill="none" stroke="' + fill + '" stroke-width="26"/><rect x="172" y="168" width="56" height="44" rx="10" fill="none" stroke="#C89B5B" stroke-width="10"/>';
  } else if (/крабик|резинк|детал|очк|украшен/.test(s) || category === 'accessory') {
    shape = '<circle cx="152" cy="222" r="46" fill="none" stroke="' + fill + '" stroke-width="14"/><circle cx="248" cy="222" r="46" fill="none" stroke="' + fill + '" stroke-width="14"/><line x1="196" y1="222" x2="204" y2="222" stroke="' + fill + '" stroke-width="12"/><circle cx="200" cy="316" r="24" fill="' + fill + '" opacity="0.7"/>';
  } else if (category === 'bag') {
    shape = '<path d="M148 164 Q200 72 252 164" fill="none" stroke="' + fill + '" stroke-width="16" stroke-linecap="round"/><path d="M104 166 L296 166 L282 356 Q280 370 264 370 L136 370 Q120 370 118 356 Z"/>';
  } else if (category === 'dress') {
    shape = '<path d="M156 100 L184 100 Q200 128 216 100 L244 100 L260 190 L300 372 L100 372 L140 190 Z"/>';
  } else {
    shape = '<path d="M138 110 L176 98 L200 130 L224 98 L262 110 L322 178 L292 276 L260 258 L260 368 L140 368 L140 258 L108 276 L78 178 Z"/>';
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 480">
    <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#FFFDFB"/><stop offset="100%" stop-color="#F6ECEB"/></linearGradient></defs>
    <rect width="400" height="480" fill="url(#g)"/>
    <ellipse cx="200" cy="396" rx="108" ry="16" fill="rgba(177,104,111,0.12)"/>
    <g fill="${fill}" fill-opacity="0.86" stroke="rgba(52,42,38,0.22)" stroke-width="4" stroke-linejoin="round">${shape}</g>
  </svg>`;
  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
}

function buildGapPreviewOutfit(targetCategory, preferredHints = [], seed = 0) {
  const pool = state.items.filter((i) => !i.in_laundry);
  const all = pool.length >= 4 ? pool : state.items;

  // Define complementary 3-slot recipe so the missing item completes a REAL outfit!
  const recipesByCat = {
    shoes: [
      ['outerwear', 'top', 'bottom'],
      ['dress', 'outerwear', 'bag'],
      ['top', 'bottom', 'bag']
    ],
    bottom: [
      ['outerwear', 'top', 'shoes'],
      ['top', 'shoes', 'bag'],
      ['outerwear', 'top', 'bag']
    ],
    outerwear: [
      ['top', 'bottom', 'shoes'],
      ['dress', 'shoes', 'bag'],
      ['top', 'bottom', 'bag']
    ],
    top: [
      ['bottom', 'outerwear', 'shoes'],
      ['bottom', 'shoes', 'bag'],
      ['bottom', 'outerwear', 'bag']
    ],
    bag: [
      ['outerwear', 'top', 'bottom'],
      ['top', 'bottom', 'shoes'],
      ['dress', 'outerwear', 'shoes']
    ],
    accessory: [
      ['outerwear', 'top', 'bottom'],
      ['top', 'bottom', 'shoes'],
      ['dress', 'outerwear', 'bag']
    ],
    dress: [
      ['outerwear', 'shoes', 'bag']
    ]
  };

  const recipes = recipesByCat[targetCategory] || [['top', 'bottom', 'shoes']];
  const recipe = recipes[seed % recipes.length];
  const picked = [];

  for (const cat of recipe) {
    const cands = all
      .filter((i) => i.category === cat && !isLayerConflict(picked, i) && !isRainBoots(i))
      .map((i) => {
        let sc = 1;
        const hay = itemHaystack(i);
        if (preferredHints.some((h) => hay.includes(h))) sc += 7;
        if (isNeutralItem(i)) sc += 2;
        if (i.favorite) sc += 2;
        for (const p of picked) sc += colorHarmonyScore(i, p);
        return { i, sc };
      })
      .sort((a, b) => b.sc - a.sc);
    if (!cands.length) continue;
    const pickIdx = seed === 0 ? 0 : (seed % Math.min(5, cands.length));
    picked.push(cands[pickIdx].i);
  }

  return picked.map((p) => p.id);
}

let gapsOffset = 0;
let currentIdeasPool = [];

const DISMISSED_IDEAS_KEY = 'atelier_dismissed_ideas_v1';
function getDismissedIdeas() {
  try {
    const arr = JSON.parse(localStorage.getItem(DISMISSED_IDEAS_KEY) || '[]');
    return new Set(Array.isArray(arr) ? arr : []);
  } catch {
    return new Set();
  }
}
function saveDismissedIdeas(set) {
  try {
    localStorage.setItem(DISMISSED_IDEAS_KEY, JSON.stringify([...set]));
  } catch {}
}
function buildIdeaCardObj(g, seed = 0) {
  return {
    title: g.title,
    category: g.category,
    color_hex: g.color_hex,
    badge: g.badge,
    hints: g.hints || [],
    lookVibe: g.lookVibe || '',
    remixSeed: seed,
    why_fits_you: g.why_fits_you,
    pairs_with_ids: buildGapPreviewOutfit(g.category, g.hints || [], seed),
    asos_url: `https://www.asos.com/search/?q=${encodeURIComponent(g.q)}`,
    google_url: `https://www.google.com/search?tbm=shop&q=${encodeURIComponent(g.q + ' zara mango')}`,
    pinterest_url: `https://www.pinterest.com/search/pins/?q=${encodeURIComponent(g.q + ' outfit')}`,
    search_tags: [g.badge || 'идея']
  };
}

function runShopIdeas(mode, query = '') {
  if (mode === 'search' && query) {
    const enQuery = ruFashionToEn(query);
    const cat = guessCategoryFromText(query);
    const lookIds = buildGapPreviewOutfit(cat, [], 0);
    const isTranslated = enQuery.toLowerCase() !== query.trim().toLowerCase();

    state.ideasSummary = isTranslated
      ? `Перевела запрос «${query}» → «${enQuery}» для точного поиска на ASOS, Zara/Google и Pinterest:`
      : `Подборка поиска по запросу «${query}» в ASOS, Google и Pinterest:`;

    state.ideasResults = [
      {
        title: query,
        category: cat,
        color_hex: '#C88288',
        hints: [],
        remixSeed: 0,
        why_fits_you: `Точный поиск на ASOS («${enQuery}») + сразу собрала примерный образ с вещами из твоего шкафа.`,
        pairs_with_ids: lookIds,
        asos_url: `https://www.asos.com/search/?q=${encodeURIComponent(enQuery)}`,
        google_url: `https://www.google.com/search?tbm=shop&q=${encodeURIComponent(enQuery + ' zara mango cos')}`,
        pinterest_url: `https://www.pinterest.com/search/pins/?q=${encodeURIComponent(enQuery + ' outfit aesthetic')}`,
        search_tags: ['поиск']
      },
      {
        title: `${query} — в стиле minimal / Pinterest`,
        category: cat,
        color_hex: '#B79C87',
        hints: ['минимализм', 'база'],
        remixSeed: 1,
        why_fits_you: 'Более спокойная эстетичная выборка без лишнего принта — хорошо впишется в твою молочно-шоколадно-чёрную базу.',
        pairs_with_ids: buildGapPreviewOutfit(cat, ['минимализм', 'база'], 1),
        asos_url: `https://www.asos.com/search/?q=${encodeURIComponent(enQuery + ' minimal')}`,
        google_url: `https://www.google.com/search?tbm=shop&q=${encodeURIComponent(query + ' купить израиль')}`,
        pinterest_url: `https://www.pinterest.com/search/pins/?q=${encodeURIComponent(enQuery + ' street style')}`,
        search_tags: ['минимализм']
      }
    ];
    renderIdeas();
    return;
  }

  // ====================================================================
  // REAL DYNAMIC CAPSULE GAP ANALYZER (inspects actual 90+ closet items!)
  // Builds a real visual preview outfit with YOUR items + the missing piece!
  // ====================================================================
  const items = state.items;
  const matchAny = (fn) => items.filter(fn);
  const has = (fn) => items.some(fn);

  const jeansCnt = matchAny(isJeans).length;
  const blazersCnt = matchAny(isBlazer).length;
  const dressesCnt = matchAny((i) => i.category === 'dress').length;
  const lightDressesCnt = matchAny((i) => i.category === 'dress' && (i.warmth || 2) <= 1).length;
  const shoesCnt = matchAny((i) => i.category === 'shoes').length;
  const realCoatsCnt = matchAny(isTrueCoatOrJacket).length;

  const hasSkirt = has(isSkirt);
  const hasTailoredPants = has(
    (i) =>
      i.category === 'bottom' &&
      !isJeans(i) &&
      !isShorts(i) &&
      !isLeggings(i) &&
      !/трикотаж|рубчик/.test(itemHaystack(i))
  );
  const hasFlatDressShoes = has(
    (i) => i.category === 'shoes' && /лофер|балетк|мэри\s*джейн|мокасин|оксфорд/.test(itemHaystack(i))
  );
  const hasSummerSandals = has(
    (i) => i.category === 'shoes' && /сандал|босонож|мюл|шлёп|шлеп|вьетнам/.test(itemHaystack(i))
  );
  const hasLightShirt = has(
    (i) =>
      i.category === 'top' &&
      /рубашк/.test(itemHaystack(i)) &&
      /бел|молоч|голуб|полос|крем|беж/.test(itemHaystack(i))
  );
  const hasTrenchOrLightJacket = has(
    (i) =>
      i.category === 'outerwear' &&
      (/тренч|ветровк|джинсовк|плащ/.test(itemHaystack(i)) || (isTrueCoatOrJacket(i) && (i.warmth || 4) <= 3))
  );
  const hasBelt = has((i) => i.category === 'accessory' && /ремен/.test(itemHaystack(i)));
  const hasHairOrJewelry = has(
    (i) => i.category === 'accessory' && /резинк|крабик|заколк|ободок|серьг|кольц|цепочк|браслет|часы|очк/.test(itemHaystack(i))
  );
  const hasLightLongsleeve = has(
    (i) =>
      i.category === 'top' &&
      /лонгслив/.test((i.subcategory || '').toLowerCase()) &&
      !/термо/.test(itemHaystack(i)) &&
      /бел|молоч|крем|беж/.test(itemHaystack(i))
  );
  const hasBlackLargeTote = has(
    (i) =>
      i.category === 'bag' &&
      getBagVolume(i) === 'large' &&
      !/шоппер/.test((i.subcategory || '').toLowerCase()) &&
      /чёрн|черн/.test(itemHaystack(i))
  );
  const hasLightSweater = has(
    (i) =>
      isHeavyTop(i) && /молоч|крем|беж|бел|бордов/.test(itemHaystack(i))
  );

  const realGaps = [
    {
      need: !hasFlatDressShoes,
      priority: 100,
      title: 'Кожаные лоферы или балетки Mary Jane',
      category: 'shoes',
      color_hex: '#2B1F1E',
      hints: ['пиджак', 'чёрн', 'бордов', 'джинс'],
      lookVibe: 'собранный лук в кафе, универ и на деловую — красиво и вообще без каблуков',
      why_fits_you: `У тебя ${shoesCnt} пар обуви, но когда хочется «без каблуков» под пиджак или платье — есть только кроссовки и кеды.`,
      q: 'women black burgundy leather loafers mary jane flats'
    },
    {
      need: !hasTailoredPants,
      priority: 96,
      title: 'Широкие костюмные брюки-палаццо',
      category: 'bottom',
      color_hex: '#262528',
      hints: ['пиджак', 'лонгслив', 'слингбэк', 'ботильон'],
      lookVibe: 'дорогой минималистичный образ на деловую, в кафе или на выход вместо джинсов',
      why_fits_you: `У тебя целых ${blazersCnt} классных пиджаков и ${jeansCnt} пар джинсов, но 0 классических брюк.`,
      q: 'women wide leg tailored trousers black chocolate'
    },
    {
      need: !hasSkirt,
      priority: 92,
      title: 'Сатиновая миди-юбка (шоколад / чёрная)',
      category: 'bottom',
      color_hex: '#5D4037',
      hints: ['свитер', 'кардиган', 'пиджак', 'ботильон'],
      lookVibe: 'нежный Pinterest-образ на свидание и в кафе (и со свитером, и с пиджаком)',
      why_fits_you: 'В шкафу ровно 0 юбок — сатиновая миди сразу откроет десяток женственных луков.',
      q: 'women satin slip midi skirt chocolate brown black'
    },
    {
      need: !hasSummerSandals,
      priority: 88,
      title: 'Минималистичные кожаные сандалии',
      category: 'shoes',
      color_hex: '#9E785D',
      hints: ['плать', 'шорт', 'майк', 'лето'],
      lookVibe: 'лёгкий летний образ на израильскую жару +28° без закрытых кед',
      why_fits_you: `В шкафу ${lightDressesCnt || dressesCnt} летних платьев и 3 пары шорт, но 0 открытой обуви на жару.`,
      q: 'women minimalist leather flat sandals black brown'
    },
    {
      need: !hasTrenchOrLightJacket,
      priority: 84,
      title: 'Бежевый классический тренч',
      category: 'outerwear',
      color_hex: '#CBB9A1',
      hints: ['джинс', 'лонгслив', 'кроссов', 'кеды'],
      lookVibe: 'идеальный образ на +16–20° с ветром и моросью, когда в полупальто жарко',
      why_fits_you: `Из настоящих курток от дождя только ${realCoatsCnt} тёплые вещи, на межсезонье не хватает тренча.`,
      q: 'women classic beige belted trench coat'
    },
    {
      need: !hasLightShirt,
      priority: 80,
      title: 'Белая или голубая оверсайз-рубашка',
      category: 'top',
      color_hex: '#DCE6F0',
      hints: ['джинс', 'майк', 'пиджак', 'кеды'],
      lookVibe: 'свежий слоистый образ на пары и прогулку круглый год',
      why_fits_you: 'Из рубашек сейчас только красная акцентная — светлая оверсайз-рубашка свяжет весь шкаф.',
      q: 'women white light blue oversized cotton poplin shirt'
    },
    {
      need: !hasBelt,
      priority: 76,
      title: 'Кожаный ремень с аккуратной пряжкой',
      category: 'accessory',
      color_hex: '#3A2A22',
      hints: ['джинс', 'пиджак', 'лонгслив'],
      lookVibe: 'собранная талия в широких джинсах и законченный силуэт',
      why_fits_you: `У тебя ${jeansCnt} пар джинсов (включая большие бойфренды и баллоны) и 0 ремней.`,
      q: 'women minimalist black brown leather belt gold buckle'
    },
    {
      need: !hasHairOrJewelry,
      priority: 72,
      title: 'Крабики, шёлковые резинки, очки, серьги',
      category: 'accessory',
      color_hex: '#C9A27E',
      hints: ['пиджак', 'плать', 'лонгслив', 'кардиган'],
      lookVibe: 'живой образ с деталями как на досках Pinterest (и коллажи станут вдвое красивее!)',
      why_fits_you: 'В разделе «Детали» сейчас только 2 зимних шарфа — добавь свои резинки, крабики и украшения.',
      q: 'women claw hair clip silk scrunchie gold hoop earrings sunglasses'
    },
    {
      need: !hasLightLongsleeve,
      priority: 68,
      title: 'Молочный гладкий базовый лонгслив',
      category: 'top',
      color_hex: '#F2ECE1',
      hints: ['пиджак', 'бомбер', 'бордов', 'джинс'],
      lookVibe: 'мягкий светлый базовый слой, который освежает тёмные пиджаки и куртку',
      why_fits_you: 'Почти все лонгсливы тёмные, а светлый — только тёплая термокофта.',
      q: 'women cream fitted scoop neck long sleeve top'
    },
    {
      need: !hasBlackLargeTote,
      priority: 62,
      title: 'Большой чёрный кожаный тоут (под iPad)',
      category: 'bag',
      color_hex: '#1F1F21',
      hints: ['полупальто', 'пиджак', 'ботильон', 'джинс'],
      lookVibe: 'строгий водостойкий образ в универ и на деловую в дождь',
      why_fits_you: 'Чёрные сумки у тебя сейчас только маленькие, а большие тоуты — кофейный и серый.',
      q: 'women black structured faux leather work tote bag laptop'
    },
    {
      need: !hasLightSweater,
      kind: 'gap',
      badge: '🎯 Пробел',
      priority: 58,
      title: 'Мягкий молочный вязаный свитер',
      category: 'top',
      color_hex: '#E9DFD1',
      hints: ['джинс', 'полупальто', 'бомбер', 'ботильон'],
      lookVibe: 'уютный светлый зимний образ в пасмурную погоду',
      why_fits_you: 'У тебя всего 2 самостоятельных свитера (серый и полосатый).',
      q: 'women cream soft knit crewneck sweater oversized'
    },

    // ---- NEW COLORS TO TRY (fresh accents that pair effortlessly with her neutral base!) ----
    {
      need: true,
      kind: 'color',
      badge: '🎨 Новый цвет',
      priority: 74,
      title: 'Масляно-жёлтый (butter yellow) кардиган или топ',
      category: 'top',
      color_hex: '#F3E3A6',
      hints: ['шоколад', 'бомбер', 'голуб', 'джинс'],
      lookVibe: 'самый нежный тренд сезона — масляно-жёлтый с шоколадным и голубым денимом выглядит просто вау',
      why_fits_you: 'В твоём шкафу вообще нет тёплого сливочно-жёлтого оттенка, а к твоему шоколадному бомберу и светлым джинсам он подходит идеально.',
      q: 'women butter yellow soft knit cardigan top'
    },
    {
      need: true,
      kind: 'color',
      badge: '🎨 Новый цвет',
      priority: 70,
      title: 'Шалфейно-матча мягкий кардиган или свитер',
      category: 'outerwear',
      color_hex: '#97AE94',
      hints: ['молоч', 'крем', 'бежев', 'джинс'],
      lookVibe: 'свежий спокойный акцент на весну и прохладные пары — идеально к молочному и дениму',
      why_fits_you: 'Мягкий шалфейный зелёный — цвет твоей эстетики, при этом в верхней одежде у тебя его ещё нет.',
      q: 'women sage green soft knit cardigan'
    },
    {
      need: true,
      kind: 'color',
      badge: '🎨 Новый цвет',
      priority: 66,
      title: 'Небесно-голубая рубашка в тонкую полоску',
      category: 'top',
      color_hex: '#B7D0E8',
      hints: ['сер', 'пиджак', 'джинс', 'кеды'],
      lookVibe: 'чистый «old money / парижский кэжуал» под твой серый пиджак или просто поверх белой майки',
      why_fits_you: 'Полосатая голубая рубашка даёт свежий светлый акцент без крикливости — круто и в универ, и в кафе.',
      q: 'women light blue striped oversized poplin shirt'
    },
    {
      need: true,
      kind: 'color',
      badge: '🎨 Новый цвет',
      priority: 64,
      title: 'Винно-бордовый топ с открытыми плечами',
      category: 'top',
      color_hex: '#6A1F29',
      hints: ['чёрн', 'джинс', 'бордов', 'слингбэк'],
      lookVibe: 'эффектный вечерний образ на свидание в тон твоей бордовой сумке-полумесяцу',
      why_fits_you: 'Глубокий винный цвет — один из самых красивых акцентов для твоего чёрно-денимного шкафа.',
      q: 'women burgundy off shoulder draped top'
    },
    {
      need: true,
      kind: 'color',
      badge: '🎨 Новый цвет',
      priority: 60,
      title: 'Леопардовые балетки или мини-сумка (принт-акцент)',
      category: 'shoes',
      color_hex: '#B07B4F',
      hints: ['чёрн', 'красн', 'шоколад', 'джинс'],
      lookVibe: 'леопард сейчас работает как базовый нейтрал — моментально оживляет любой чёрный или деним-лук',
      why_fits_you: 'Почти весь твой шкаф однотонный — один аккуратный леопардовый акцент на ногах или в руках даёт +100 к стилю.',
      q: 'women leopard print ballet flats mary jane'
    },
    {
      need: true,
      kind: 'color',
      badge: '🎨 Новый цвет',
      priority: 56,
      title: 'Сливовый / пыльно-розовый сатиновый топ',
      category: 'top',
      color_hex: '#8B5F74',
      hints: ['пиджак', 'чёрн', 'сер', 'джинс'],
      lookVibe: 'мягкий женственный контраст под твой чёрный или молочный пиджак',
      why_fits_you: 'Сложный пыльный сливовый цвет делает базовый пиджак + джинсы в разы интереснее.',
      q: 'women plum mauve satin camisole cowl neck top'
    },

    // ---- CURRENT HOT TRENDS THAT FIT HER ACTUAL WARDROBE ----
    {
      need: true,
      kind: 'trend',
      badge: '🔥 Тренд сейчас',
      priority: 79,
      title: 'Замшевая куртка-бомбер или жакет (кэмел / шоколад)',
      category: 'outerwear',
      color_hex: '#8C6244',
      hints: ['джинс', 'молоч', 'кеды', 'кроссов'],
      lookVibe: 'главный хит Pinterest сейчас — тёплая фактура замши делает даже базовые джинсы и футболку люксом',
      why_fits_you: 'Замшевая куртка мягче кожанки и идеально дружит с твоими бежевыми NB 530, Converse 70 и вельветовой сумкой.',
      q: 'women brown camel faux suede bomber jacket'
    },
    {
      need: true,
      kind: 'trend',
      badge: '🔥 Тренд сейчас',
      priority: 75,
      title: 'Костюмный жилет на пуговицах (молочный / графит)',
      category: 'top',
      color_hex: '#DFD6C7',
      hints: ['джинс', 'пиджак', 'слингбэк', 'кеды'],
      lookVibe: 'в израильскую жару носишь соло с широкими джинсами, а в прохладу — поверх футболки или под пиджак',
      why_fits_you: 'Мега-ходовая вещь для климата Израиля: выглядит дороже обычной майки, а по комфорту такая же лёгкая.',
      q: 'women tailored waistcoat vest top cream grey'
    },
    {
      need: true,
      kind: 'trend',
      badge: '🔥 Тренд сейчас',
      priority: 73,
      title: 'Ретро-кроссовки Adidas Samba / Spezial (бордовые или замша)',
      category: 'shoes',
      color_hex: '#6B242B',
      hints: ['джинс', 'бомбер', 'кардиган', 'свитшот'],
      lookVibe: 'тонкая подошва и винтажный силуэт — супер под твои широкие джинсы-баллоны и бойфренды',
      why_fits_you: 'У тебя уже есть объёмные NB 530 и высокие кеды, а аккуратные низкие замшевые ретро-кроссовки дают совсем другой силуэт.',
      q: 'women adidas gazelle spezial burgundy brown suede'
    },
    {
      need: true,
      kind: 'trend',
      badge: '🔥 Тренд сейчас',
      priority: 71,
      title: 'Мягкая замшевая сумка-хобо (шоколад / тауп)',
      category: 'bag',
      color_hex: '#7A543E',
      hints: ['полупальто', 'пиджак', 'джинс', 'свитер'],
      lookVibe: 'расслабленный дорогой образ на пары и в кафе — и мягкая, и вместительная под iPad',
      why_fits_you: 'Сумки из мягкой замши сейчас везде на Pinterest и круто разбавляют гладкую кожу.',
      q: 'women brown suede slouchy hobo tote bag large'
    },
    {
      need: true,
      kind: 'trend',
      badge: '🔥 Тренд сейчас',
      priority: 69,
      title: 'Льняные широкие брюки на жару (молочные / песочные)',
      category: 'bottom',
      color_hex: '#EAE0CE',
      hints: ['майк', 'топ', 'шоколад', 'кеды'],
      lookVibe: 'спасение в израильские +32°: продуваются лучше шорт, а выглядят как отпуск на юге Италии',
      why_fits_you: 'На жару у тебя пока только шорты и платья — лёгкие льняные брюки идеально с твоими шоколадными и чёрными топами.',
      q: 'women wide leg linen trousers cream beige summer'
    },
    {
      need: true,
      kind: 'trend',
      badge: '🔥 Тренд сейчас',
      priority: 67,
      title: 'Джинсовая миди/макси-юбка с разрезом спереди',
      category: 'bottom',
      color_hex: '#6C8AB0',
      hints: ['лонгслив', 'кардиган', 'ботильон', 'кеды'],
      lookVibe: 'удобна как джинсы, а силуэт женственный — и с ботильонами, и с белыми кедами',
      why_fits_you: 'Самая носибельная юбка на каждый день в универ — не мнётся и дружит со всеми твоими 34 верхами.',
      q: 'women denim midi maxi skirt front slit'
    },
    {
      need: true,
      kind: 'trend',
      badge: '🔥 Тренд сейчас',
      priority: 65,
      title: 'Высокие кожаные сапоги до колена (чёрные / шоколад)',
      category: 'shoes',
      color_hex: '#221E1E',
      hints: ['плать', 'полупальто', 'пиджак', 'мини'],
      lookVibe: 'роскошный зимний образ с твоим розовым мини-платьем, чёрным платьем в рубчик или поверх лосин',
      why_fits_you: 'С высокими сапогами короткие платья и юбки спокойно носятся даже в прохладную израильскую зиму.',
      q: 'women knee high leather boots block heel black brown'
    },
    {
      need: true,
      kind: 'trend',
      badge: '🔥 Тренд сейчас',
      priority: 63,
      title: 'Белая хлопковая/кружевная блузка boho с объёмными рукавами',
      category: 'top',
      color_hex: '#F9F6F0',
      hints: ['джинс', 'бомбер', 'ботильон', 'вельвет'],
      lookVibe: 'нежный контраст романтичной блузки + широких джинсов + кожаного бомбера',
      why_fits_you: 'Добавит мягкой романтики к твоим строгим пиджакам и широким джинсам.',
      q: 'women white cotton lace trim boho blouse'
    },
    {
      need: true,
      kind: 'trend',
      badge: '🔥 Тренд сейчас',
      priority: 61,
      title: 'Костюмная мини-юбка в складку (графит / чёрная)',
      category: 'bottom',
      color_hex: '#4A4B50',
      hints: ['пиджак', 'лонгслив', 'ботильон', 'кардиган'],
      lookVibe: 'дерзкий преппи-образ с твоим серым/чёрным пиджаком, гольфами и ботильонами',
      why_fits_you: 'Супер ходовой силуэт для кафе и выхода, шикарно балансирует твои свободные пиджаки и кардиганы.',
      q: 'women grey black pleated tailored mini skirt'
    },
    {
      need: true,
      kind: 'trend',
      badge: '🔥 Тренд сейчас',
      priority: 59,
      title: 'Трикотажное платье-макси с открытой спиной (шоколад / молочное)',
      category: 'dress',
      color_hex: '#593D30',
      hints: ['полупальто', 'пиджак', 'ботильон', 'слингбэк'],
      lookVibe: 'готовый уютный образ на прохладное свидание за 5 секунд — просто накинула полупальто и пошла',
      why_fits_you: 'Большинство твоих платьев летние тонкие, а уютное длинное трикотажное платье идеально на осенне-зимние вечера.',
      q: 'women knitted maxi dress open back brown cream'
    },
    {
      need: true,
      kind: 'trend',
      badge: '🔥 Тренд сейчас',
      priority: 57,
      title: 'Длинное прямое шерстяное пальто (графит / кэмел)',
      category: 'outerwear',
      color_hex: '#B89B7A',
      hints: ['джинс', 'свитер', 'шарф', 'кроссов'],
      lookVibe: 'делает даже спортивный свитшот с кроссовками похожим на обложку журнала',
      why_fits_you: 'Сейчас у тебя укороченные бомбер и полупальто — длинное пальто вытягивает силуэт и греет ноги в ветер.',
      q: 'women long tailored wool blend coat camel grey'
    },

    // ---- STYLE DETAILS & FINISHING TOUCHES (FOR COLLAGES & DAILY VIBES!) ----
    {
      need: true,
      kind: 'detail',
      badge: '💍 Деталь',
      priority: 74,
      title: 'Шёлковый платок-косынка (на шею или ручку сумки)',
      category: 'accessory',
      color_hex: '#8C3B42',
      hints: ['тоут', 'пиджак', 'джинс', 'рубашк'],
      lookVibe: 'повяжи на ручку кофейного или серого тоута — сразу парижский Pinterest-вайб',
      why_fits_you: 'Стоит копейки, а мгновенно обновляет и сумки, и базовые белые/чёрные футболки.',
      q: 'women silk square neck scarf burgundy beige'
    },
    {
      need: true,
      kind: 'detail',
      badge: '💍 Деталь',
      priority: 70,
      title: 'Солнцезащитные очки в узкой овальной оправе (чёрные / черепаховые)',
      category: 'accessory',
      color_hex: '#2A221E',
      hints: ['пиджак', 'бомбер', 'джинс', 'майк'],
      lookVibe: 'незаменимая база под израильское солнце — делает крутым вообще любой образ',
      why_fits_you: 'В Израиле солнце 300 дней в году, а черепаховая или чёрная оправа впишется в 100% твоих луков.',
      q: 'women oval tortoiseshell black minimalist sunglasses'
    },
    {
      need: true,
      kind: 'detail',
      badge: '💍 Деталь',
      priority: 66,
      title: 'Крупные серьги-капли + тонкая многослойная цепочка',
      category: 'accessory',
      color_hex: '#D4B06A',
      hints: ['плать', 'лонгслив', 'пиджак', 'кардиган'],
      lookVibe: 'подсвечивает лицо и зону декольте в гладких лонгсливах и чёрных платьях',
      why_fits_you: 'У тебя много красивой минималистичной базы — именно украшения превращают «просто кофту» в готовый стиль.',
      q: 'women chunky gold teardrop hoop earrings layered necklace'
    },
    {
      need: true,
      kind: 'detail',
      badge: '💍 Деталь',
      priority: 62,
      title: 'Высокие носки в рубчик (молочные / бордовые / полосатые)',
      category: 'accessory',
      color_hex: '#EFE8DC',
      hints: ['кроссов', 'кеды', 'лосин', 'шорт'],
      lookVibe: 'чуть выглядывают из NB 530 или лоферов — та самая микро-деталь из Pinterest-коллажей',
      why_fits_you: 'Супер с твоими спортивными лосинами, NB 530, кедами и будущими лоферами.',
      q: 'women ribbed crew socks cream burgundy striped'
    },
    {
      need: true,
      kind: 'detail',
      badge: '💍 Деталь',
      priority: 58,
      title: 'Бейсболка в винтажном хлопке (бордовая / бежевая / тёмно-синяя)',
      category: 'accessory',
      color_hex: '#313C59',
      hints: ['свитшот', 'зипк', 'кроссов', 'джинс'],
      lookVibe: 'идеально для «По делам» и солнечных дней в универе, когда лень укладывать волосы',
      why_fits_you: 'Мгновенно добавляет расслабленный street-style к твоим зипкам, свитшоту и NB 530.',
      q: 'women washed cotton baseball cap navy beige burgundy'
    }
  ];

  // Tag all original gaps cleanly with kind='gap'
  realGaps.forEach((g) => {
    if (!g.kind) g.kind = 'gap';
    if (!g.badge) g.badge = '🎯 Пробел';
  });

  const dismissed = getDismissedIdeas();
  const filterKind = state.ideasFilter || 'all';
  let activePool = realGaps.filter(
    (g) => g.need && !dismissed.has(g.title) && (filterKind === 'all' || g.kind === filterKind)
  );

  // For 'all', interleave gaps + new colors + trends + details so EVERY batch feels fresh and diverse!
  if (filterKind === 'all') {
    const byKind = {
      gap: activePool.filter((g) => g.kind === 'gap').sort((a, b) => b.priority - a.priority),
      trend: activePool.filter((g) => g.kind === 'trend').sort((a, b) => b.priority - a.priority),
      color: activePool.filter((g) => g.kind === 'color').sort((a, b) => b.priority - a.priority),
      detail: activePool.filter((g) => g.kind === 'detail').sort((a, b) => b.priority - a.priority)
    };
    const interleaved = [];
    const maxLen = Math.max(byKind.gap.length, byKind.trend.length, byKind.color.length, byKind.detail.length);
    for (let i = 0; i < maxLen; i++) {
      if (byKind.gap[i]) interleaved.push(byKind.gap[i]);
      if (byKind.trend[i]) interleaved.push(byKind.trend[i]);
      if (byKind.color[i]) interleaved.push(byKind.color[i]);
      if (byKind.detail[i]) interleaved.push(byKind.detail[i]);
    }
    activePool = interleaved;
  } else {
    activePool.sort((a, b) => b.priority - a.priority);
  }

  currentIdeasPool = activePool;

  const pageSize = 5;
  const sliceStart = activePool.length > pageSize ? gapsOffset % activePool.length : 0;
  const page = [];
  for (let i = 0; i < Math.min(pageSize, activePool.length); i++) {
    page.push(activePool[(sliceStart + i) % activePool.length]);
  }
  gapsOffset = (sliceStart + pageSize) % Math.max(1, activePool.length);

  const filterNames = {
    all: 'все категории (пробелы + новые цвета + тренды + детали)',
    gap: 'реальные пробелы в шкафу',
    color: 'новые цвета-акценты',
    trend: 'ходовые тренды под твой стиль',
    detail: 'стильные детали и аксессуары'
  };

  state.ideasSummary = activePool.length
    ? `Нашла ${activePool.length} идей в разделе «${filterNames[filterKind]}» — жми «👎 Не моё» на любой, чтобы скрыть и сразу заменить на другую:`
    : `В этом разделе все идеи уже скрыты или есть в шкафу — переключи фильтр или нажми «Вернуть скрытые» ✨`;

  state.ideasResults = page.map((g, idx) => buildIdeaCardObj(g, idx));

  renderIdeas();
}

$('ideas-filter-chips')?.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-ideas-filter]');
  if (!btn) return;
  state.ideasFilter = btn.dataset.ideasFilter;
  gapsOffset = 0;
  document.querySelectorAll('#ideas-filter-chips [data-ideas-filter]').forEach((b) =>
    b.classList.toggle('active', b.dataset.ideasFilter === state.ideasFilter)
  );
  runShopIdeas('capsule_gaps');
});

$('run-gaps-btn').addEventListener('click', () => runShopIdeas('capsule_gaps'));
$('run-search-btn').addEventListener('click', () => {
  const q = $('ideas-query-input').value.trim();
  if (!q) {
    showToast('Напиши, какую вещь ищем ✨');
    return;
  }
  runShopIdeas('search', q);
});
$('ideas-query-input').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') $('run-search-btn').click();
});

function renderIdeaCardHtml(idea, idx, isWishlist = false) {
  const byId = new Map(state.items.map((i) => [i.id, i]));
  const pairs = (idea.pairs_with_ids || []).map((id) => byId.get(id)).filter(Boolean);
  const wishlist = state.profile?.wishlist || [];
  const saved = wishlist.some((w) => w.title === idea.title && w.asos_url === idea.asos_url);

  return `
    <article class="idea-card">
      <div class="idea-top">
        <div class="idea-title-wrap">
          <span class="color-dot-lg" style="background:${esc(idea.color_hex || '#D8C7BC')}"></span>
          <div>
            <h4 class="idea-title">${esc(idea.title)}</h4>
            <span class="muted-xs">${idea.badge ? `${esc(idea.badge)} · ` : ''}${esc(CAT_LABELS[idea.category] || 'Идея')}</span>
          </div>
        </div>
        <div class="idea-head-btns">
          ${
            !isWishlist && state.ideasMode === 'capsule_gaps'
              ? `<button type="button" class="idea-dislike-btn" data-dislike-idea="${idx}" title="Не моё — скрыть навсегда и заменить на другую идею">👎 Не моё</button>`
              : ''
          }
          ${
            isWishlist
              ? `<button type="button" class="icon-mini" data-remove-wish="${idx}" title="Убрать">✕</button>`
              : `<button type="button" class="icon-mini" data-toggle-wish="${idx}" title="В вишлист">${saved ? '💖' : '🤍'}</button>`
          }
        </div>
      </div>
      ${idea.why_fits_you ? `<p class="idea-why">${esc(idea.why_fits_you)}</p>` : ''}
      ${
        pairs.length
          ? `<div class="gap-look-box">
              <div class="gap-look-head">
                <span>✨ Примерный образ с твоими вещами</span>
                ${!isWishlist ? `<button type="button" class="gap-remix-btn" data-remix-idea="${idx}">🔄 Другой лук</button>` : ''}
              </div>
              <div class="gap-look-grid">
                ${pairs
                  .slice(0, 3)
                  .map(
                    (p) => `
                  <div class="gap-look-tile" data-idea-open-item="${esc(p.id)}" title="${esc(p.name)}">
                    <img src="${esc(getItemImg(p))}" alt="${esc(p.name)}" loading="lazy" />
                    <span class="gap-tile-lbl">${esc(p.name)}</span>
                  </div>`
                  )
                  .join('')}
                <div class="gap-look-tile ghost" title="Не хватает: ${esc(idea.title)}">
                  <img src="${esc(makeGapGhostSvg(idea.title, idea.category, idea.color_hex))}" alt="${esc(idea.title)}" />
                  <span class="gap-ghost-badge">＋ Не хватает</span>
                  <span class="gap-tile-lbl">${esc(idea.title)}</span>
                </div>
              </div>
              <p class="gap-look-caption">
                Вот как это соберётся: ${pairs.slice(0, 3).map((p) => esc(p.name)).join(' + ')} + <b>${esc(idea.title)}</b>${idea.lookVibe ? ` — ${esc(idea.lookVibe)}.` : '.'}
              </p>
            </div>`
          : ''
      }
      <div class="idea-links">
        <a href="${esc(idea.asos_url)}" target="_blank" rel="noopener" class="shop-link asos">ASOS ↗</a>
        <a href="${esc(idea.google_url)}" target="_blank" rel="noopener" class="shop-link google">Google ↗</a>
        ${idea.pinterest_url ? `<a href="${esc(idea.pinterest_url)}" target="_blank" rel="noopener" class="shop-link pin">Pinterest ↗</a>` : ''}
      </div>
    </article>`;
}

function renderIdeas() {
  const sumEl = $('ideas-summary');
  const listEl = $('ideas-list');
  if (state.ideasSummary) {
    sumEl.textContent = `✨ ${state.ideasSummary}`;
    sumEl.classList.remove('hidden');
  } else {
    sumEl.classList.add('hidden');
  }
  const dismissedCount = getDismissedIdeas().size;
  const resetRow =
    state.ideasMode === 'capsule_gaps' && dismissedCount > 0
      ? `<div class="dismissed-reset-row"><button type="button" class="link-subtle-btn" id="ideas-restore-dismissed">Скрыто как «не моё»: ${dismissedCount} · Вернуть все</button></div>`
      : '';

  if (!state.ideasResults.length) {
    listEl.innerHTML = resetRow;
    return;
  }
  listEl.innerHTML =
    state.ideasResults.map((x, idx) => renderIdeaCardHtml(x, idx, false)).join('') +
    (state.ideasMode === 'capsule_gaps'
      ? `<button type="button" class="btn btn-soft btn-md full-w" id="ideas-more-btn">🔄 Показать ещё идеи (по кругу)</button>${resetRow}`
      : '');
}

function renderWishlist() {
  const wishlist = state.profile?.wishlist || [];
  const sec = $('wishlist-section');
  const listEl = $('wishlist-list');
  if (!wishlist.length) {
    sec.classList.add('hidden');
    return;
  }
  sec.classList.remove('hidden');
  $('wishlist-count').textContent = String(wishlist.length);
  listEl.innerHTML = wishlist.map((x, idx) => renderIdeaCardHtml(x, idx, true)).join('');
}

async function persistWishlist(nextWishlist) {
  state.profile = {
    ...(state.profile || { user_id: state.user.id, city: 'Бат-Ям', lat: 32.0171, lon: 34.7454, preferred_stores: ['ASOS'] }),
    wishlist: nextWishlist
  };
  renderIdeas();
  renderWishlist();
  try {
    await upsertProfile(state.profile);
  } catch (err) {
    showToast('Ошибка сохранения вишлиста: ' + err.message);
  }
}

$('ideas-list').addEventListener('click', (e) => {
  if (e.target.closest('#ideas-restore-dismissed')) {
    saveDismissedIdeas(new Set());
    gapsOffset = 0;
    runShopIdeas('capsule_gaps');
    showToast('Вернула все скрытые идеи ✨');
    return;
  }

  if (e.target.closest('#ideas-more-btn')) {
    runShopIdeas('capsule_gaps');
    $('ideas-summary')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    return;
  }

  const dislikeBtn = e.target.closest('[data-dislike-idea]');
  if (dislikeBtn) {
    const idx = Number(dislikeBtn.dataset.dislikeIdea);
    const rejected = state.ideasResults[idx];
    if (!rejected) return;
    const dismissed = getDismissedIdeas();
    dismissed.add(rejected.title);
    saveDismissedIdeas(dismissed);

    // Find a fresh replacement idea from the active pool not already on screen and not dismissed
    const shownTitles = new Set(state.ideasResults.map((r) => r.title));
    currentIdeasPool = currentIdeasPool.filter((g) => !dismissed.has(g.title));
    const replacementRaw = currentIdeasPool.find((g) => !shownTitles.has(g.title));

    if (replacementRaw) {
      state.ideasResults[idx] = buildIdeaCardObj(replacementRaw, Math.floor(Math.random() * 4));
      showToast(`👎 Скрыла и заменила на: ${replacementRaw.title}`, 2400);
    } else {
      state.ideasResults.splice(idx, 1);
      showToast('👎 Скрыла эту идею навсегда', 2000);
    }
    renderIdeas();
    return;
  }

  const remixBtn = e.target.closest('[data-remix-idea]');
  if (remixBtn) {
    const idea = state.ideasResults[Number(remixBtn.dataset.remixIdea)];
    if (!idea) return;
    idea.remixSeed = (idea.remixSeed || 0) + 1;
    idea.pairs_with_ids = buildGapPreviewOutfit(idea.category, idea.hints || [], idea.remixSeed);
    renderIdeas();
    return;
  }

  const openIt = e.target.closest('[data-idea-open-item]');
  if (openIt) {
    openItemDetail(openIt.dataset.ideaOpenItem);
    return;
  }

  const btn = e.target.closest('[data-toggle-wish]');
  if (!btn) return;
  const idea = state.ideasResults[Number(btn.dataset.toggleWish)];
  if (!idea) return;
  const list = [...(state.profile?.wishlist || [])];
  const existsIdx = list.findIndex((w) => w.title === idea.title && w.asos_url === idea.asos_url);
  if (existsIdx >= 0) {
    list.splice(existsIdx, 1);
    showToast('Убрала из вишлиста');
  } else {
    list.unshift(idea);
    showToast('Сохранила в вишлист 💖');
  }
  persistWishlist(list.slice(0, 30));
});

$('wishlist-list').addEventListener('click', (e) => {
  const btn = e.target.closest('[data-remove-wish]');
  if (!btn) return;
  const list = [...(state.profile?.wishlist || [])];
  list.splice(Number(btn.dataset.removeWish), 1);
  persistWishlist(list);
  showToast('Убрала из вишлиста');
});

// -------- ADD ITEM FLOW (1 OR 2 PHOTOS + AGENT NOTE ONLY) --------

function openAddModal() {
  state.draft = null;
  $('add-step-pick').classList.remove('hidden');
  $('add-step-review').classList.add('hidden');
  $('rev-agent-note').value = '';
  $('photo-side-switcher').classList.add('hidden');
  $('add-photo2-row').classList.remove('hidden');
  openModal('add-modal');
}

$('fab-add').addEventListener('click', openAddModal);
$('btn-take-photo').addEventListener('click', () => {
  $('input-camera').value = '';
  $('input-camera').click();
});
$('btn-choose-gallery').addEventListener('click', () => {
  $('input-gallery').value = '';
  $('input-gallery').click();
});
$('btn-retake-photo').addEventListener('click', openAddModal);

$('btn-add-photo2-cam').addEventListener('click', () => {
  $('input-photo2-camera').value = '';
  $('input-photo2-camera').click();
});
$('btn-add-photo2-gal').addEventListener('click', () => {
  $('input-photo2-gallery').value = '';
  $('input-photo2-gallery').click();
});

$('input-camera').addEventListener('change', (e) => {
  if (e.target.files?.[0]) startPhotoPipeline(e.target.files[0]);
});
$('input-gallery').addEventListener('change', (e) => {
  if (e.target.files?.[0]) startPhotoPipeline(e.target.files[0]);
});
$('input-photo2-camera').addEventListener('change', (e) => {
  if (e.target.files?.[0]) addSecondDraftPhoto(e.target.files[0]);
});
$('input-photo2-gallery').addEventListener('change', (e) => {
  if (e.target.files?.[0]) addSecondDraftPhoto(e.target.files[0]);
});

function setPhotoPreviewMode(side = 1) {
  if (!state.draft) return;
  const has2 = Boolean(state.draft.photo2Blob);
  state.draft.activeSide = has2 && side === 2 ? 2 : 1;
  const blob = state.draft.activeSide === 2 ? state.draft.photo2Blob : state.draft.originalBlob;
  if (state.draft.previewUrl) URL.revokeObjectURL(state.draft.previewUrl);
  state.draft.previewUrl = URL.createObjectURL(blob);
  $('review-photo-img').src = state.draft.previewUrl;

  $('photo-side-switcher').classList.toggle('hidden', !has2);
  $('add-photo2-row').classList.toggle('hidden', has2);
  document.querySelectorAll('#photo-side-switcher [data-side]').forEach((b) =>
    b.classList.toggle('active', Number(b.dataset.side) === state.draft.activeSide)
  );
}

$('photo-side-switcher').addEventListener('click', (e) => {
  const sideBtn = e.target.closest('[data-side]');
  if (sideBtn) {
    setPhotoPreviewMode(Number(sideBtn.dataset.side));
    return;
  }
  if (e.target.closest('#btn-remove-photo2') && state.draft) {
    state.draft.photo2Blob = null;
    state.draft.raw2ForPolish = null;
    setPhotoPreviewMode(1);
    showToast('Убрала 2-е фото');
  }
});

async function startPhotoPipeline(file) {
  $('add-step-pick').classList.add('hidden');
  $('add-step-review').classList.remove('hidden');
  $('photo-processing-overlay').classList.remove('hidden');
  $('photo-processing-text').textContent = 'Готовлю фото для очереди...';
  $('rev-agent-note').value = '';
  $('btn-save-item').disabled = true;

  try {
    const compressed = await compressPhoto(file, 960, 0.85);
    const polishedOriginal = await softPolishOriginal(compressed.blob);

    state.draft = {
      originalBlob: polishedOriginal,
      rawForPolish: compressed.base64,
      photo2Blob: null,
      raw2ForPolish: null,
      activeSide: 1,
      previewUrl: null
    };

    setPhotoPreviewMode(1);
    $('photo-processing-overlay').classList.add('hidden');
    $('btn-save-item').disabled = false;
  } catch (err) {
    $('photo-processing-overlay').classList.add('hidden');
    showToast('Ошибка обработки фото: ' + (err.message || 'попробуй ещё раз'), 3500);
    openAddModal();
  }
}

async function addSecondDraftPhoto(file) {
  if (!state.draft) return;
  $('photo-processing-overlay').classList.remove('hidden');
  $('photo-processing-text').textContent = 'Добавляю 2-е фото (спинка)...';
  $('btn-save-item').disabled = true;
  try {
    const compressed = await compressPhoto(file, 960, 0.85);
    const polished = await softPolishOriginal(compressed.blob);
    state.draft.photo2Blob = polished;
    state.draft.raw2ForPolish = compressed.base64;
    setPhotoPreviewMode(2);
    showToast('📷 2-е фото добавлено!');
  } catch (err) {
    showToast('Не удалось обработать 2-е фото: ' + (err.message || 'ошибка'), 3500);
  } finally {
    $('photo-processing-overlay').classList.add('hidden');
    $('btn-save-item').disabled = false;
  }
}

$('btn-save-item').addEventListener('click', async () => {
  if (!state.draft || !state.user) return;
  const btn = $('btn-save-item');
  btn.disabled = true;
  btn.textContent = 'Отправляю в очередь...';

  try {
    const chosenBlob = state.draft.originalBlob;
    const secondBlob = state.draft.photo2Blob;
    const itemId = crypto.randomUUID();
    const agentNote = $('rev-agent-note').value.trim();

    if (state.isDemo) {
      const demoItem = {
        id: itemId,
        user_id: 'demo-user',
        name: 'В очереди на разбор',
        category: 'top',
        subcategory: '',
        colors: [],
        color_hex: '#C88288',
        styles: [],
        seasons: [],
        warmth: 2,
        occasions: ['универ', 'прогулка'],
        comfort: 4,
        fit: '',
        notes: agentNote,
        image_path: itemId,
        image_path_2: secondBlob ? `${itemId}_back` : null,
        needs_polish: true,
        in_laundry: false,
        favorite: false,
        wear_count: 0,
        wears_since_wash: 0,
        max_wears: 2
      };
      state.imageUrls[itemId] = URL.createObjectURL(chosenBlob);
      if (secondBlob) state.imageUrls[`${itemId}_back`] = URL.createObjectURL(secondBlob);
      state.items.unshift(demoItem);
      renderAll();
      closeModal('add-modal');
      showToast(secondBlob ? '🪄 2 фото в очереди на разбор и ретушь (демо)' : '🪄 Вещь в очереди на разбор и ретушь (демо)');
      return;
    }

    const imagePath = await uploadItemImage(state.user.id, itemId, chosenBlob);
    let imagePath2 = null;
    if (secondBlob) {
      imagePath2 = await uploadItemImage(state.user.id, `${itemId}_back`, secondBlob);
    }

    const created = await createItem({
      id: itemId,
      user_id: state.user.id,
      name: 'В очереди на разбор',
      category: 'top',
      subcategory: '',
      colors: [],
      color_hex: '#C88288',
      styles: [],
      seasons: [],
      warmth: 2,
      occasions: ['универ', 'прогулка'],
      comfort: 4,
      fit: '',
      notes: agentNote,
      image_path: imagePath,
      image_path_2: imagePath2,
      needs_polish: true,
      raw_photo_b64: state.draft.rawForPolish || null,
      raw_photo_2_b64: state.draft.raw2ForPolish || null,
      wears_since_wash: 0,
      max_wears: 2
    });

    // Immediate local object URL so UI updates without extra delay
    state.imageUrls[imagePath] = URL.createObjectURL(chosenBlob);
    if (imagePath2 && secondBlob) state.imageUrls[imagePath2] = URL.createObjectURL(secondBlob);
    state.items.unshift(created);
    renderAll();
    closeModal('add-modal');
    showToast(secondBlob ? '🪄 Оба фото (перед + спинка) в очереди!' : '🪄 В очереди на разбор и ретушь! Можно фоткать следующую');
  } catch (err) {
    showToast('Не удалось сохранить: ' + (err.message || 'ошибка'), 4000);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Отправить в очередь ✨';
  }
});

// -------- ITEM DETAIL MODAL --------

function openItemDetail(itemId) {
  const it = state.items.find((x) => x.id === itemId);
  if (!it) return;
  $('detail-title').textContent = it.name;

  const tags = [
    { t: CAT_LABELS[it.category] || 'Вещь', cls: 'rose' },
    ...(it.subcategory ? [{ t: it.subcategory, cls: '' }] : []),
    ...(it.colors || []).map((c) => ({ t: c, cls: '' })),
    ...(it.styles || []).map((s) => ({ t: s, cls: '' })),
    ...(it.seasons || []).map((s) => ({ t: s, cls: 'sage' })),
    { t: WARMTH_LABELS[it.warmth] || '', cls: '' }
  ].filter((x) => x.t);

  const img1 = getItemImg(it);
  const img2 = getItemImg2(it);
  const has2 = Boolean(img2);

  $('detail-body').innerHTML = `
    <div class="detail-photo-stage">
      <img src="${esc(img1)}" alt="${esc(it.name)}" class="detail-photo" id="det-main-photo" data-active-side="1" />
      ${
        has2
          ? `<div class="detail-side-bar" id="det-side-bar">
              <button type="button" class="photo-side-btn active" data-det-side="1">Перед</button>
              <button type="button" class="photo-side-btn" data-det-side="2">Спинка / деталь</button>
            </div>`
          : ''
      }
    </div>
    <div class="tag-list" style="margin-bottom:10px">
      ${tags.map((x) => `<span class="soft-tag ${x.cls}">${esc(x.t)}</span>`).join('')}
    </div>
    ${it.notes ? `<p class="muted-sm">💡 ${esc(it.notes)}</p>` : ''}
    ${(() => {
      const maxW = Number(it.max_wears ?? 2);
      const curW = Number(it.wears_since_wash || 0);
      const left = Math.max(0, maxW - curW);
      if (maxW <= 0) {
        return `<div class="detail-wear-box">
          <div><strong>Всего надевала: ${it.wear_count || 0} раз</strong><span>Не требует авто-стирки</span></div>
          <button type="button" class="btn btn-soft btn-sm" id="det-wear-plus">+1 носка</button>
        </div>`;
      }
      return `<div class="detail-wear-box">
        <div>
          <strong>До стирки: ${curW} из ${maxW} ${it.in_laundry ? '(уже в стирке 🧺)' : `· осталось ${left}`}</strong>
          <span>Всего надевала: ${it.wear_count || 0} раз${it.needs_polish ? ' · 🪄 в очереди' : it.polished_image_data ? ' · 💎 ретушь готова' : ''}</span>
        </div>
        ${!it.in_laundry ? `<button type="button" class="btn btn-primary btn-sm" id="det-wear-plus">👗 +1 носка</button>` : ''}
      </div>`;
    })()}

    <div class="detail-actions">
      <button type="button" class="btn ${it.in_laundry ? 'btn-sage' : 'btn-soft'} btn-sm" id="det-laundry-btn">
        ${it.in_laundry ? '✨ Вернуть из стирки' : '🧺 В стирку'}
      </button>
      <button type="button" class="btn btn-soft btn-sm" id="det-fav-btn">
        ${it.favorite ? '⭐ В любимых' : '☆ В любимые'}
      </button>
    </div>

    <button type="button" class="btn btn-soft btn-sm full-w" id="det-add-photo2-btn" style="margin-bottom:8px">
      ${has2 ? '📷 Заменить 2-е фото (спинка)' : '📷 Добавить 2-е фото (спинка / деталь)'}
    </button>

    <button type="button" class="btn btn-soft btn-sm full-w" id="det-polish-btn" style="margin-bottom:8px">
      ${it.needs_polish ? '🪄 Уже в очереди на разбор и ретушь (убрать)' : '🪄 Отправить в очередь на разбор и ретушь'}
    </button>

    ${
      !it.in_laundry
        ? `<button type="button" class="btn btn-primary btn-md full-w" id="det-anchor-btn" style="margin-bottom:10px">✨ Собрать образ с этой вещью</button>`
        : ''
    }

    <details class="tweak-details">
      <summary>Редактировать карточку</summary>
      <div class="tweak-form">
        <label class="field-label">
          <span>Название</span>
          <input type="text" id="det-edit-name" value="${esc(it.name)}" />
        </label>
        <div class="two-col">
          <label class="field-label">
            <span>Категория</span>
            <select id="det-edit-cat">
              ${Object.entries(CAT_LABELS)
                .map(([k, v]) => `<option value="${k}" ${it.category === k ? 'selected' : ''}>${v}</option>`)
                .join('')}
            </select>
          </label>
          <label class="field-label">
            <span>Теплота (1–5)</span>
            <select id="det-edit-warmth">
              ${[1, 2, 3, 4, 5]
                .map((w) => `<option value="${w}" ${it.warmth === w ? 'selected' : ''}>${WARMTH_LABELS[w]}</option>`)
                .join('')}
            </select>
          </label>
        </div>
        <div class="two-col">
          <label class="field-label">
            <span>Цвета (через запятую)</span>
            <input type="text" id="det-edit-colors" value="${esc((it.colors || []).join(', '))}" placeholder="молочный, бежевый" />
          </label>
          <label class="field-label">
            <span>Носок до стирки</span>
            <select id="det-edit-maxwears">
              ${[
                [1, '1 раз (база/лонгслив/рубашка/приталенное)'],
                [2, '2 раза (свободное платье)'],
                [3, '3 раза'],
                [5, '5 раз (кардиган/зипка/свитер/брюки)'],
                [10, '10 раз (джинсы)'],
                [15, '15 раз (пиджак)'],
                [0, 'Не стирать (куртка/обувь/сумка)']
              ]
                .map(([val, lbl]) => `<option value="${val}" ${Number(it.max_wears ?? 2) === val ? 'selected' : ''}>${lbl}</option>`)
                .join('')}
            </select>
          </label>
        </div>
        <label class="field-label">
          <span>Заметка</span>
          <input type="text" id="det-edit-notes" value="${esc(it.notes || '')}" />
        </label>
        <button type="button" class="btn btn-primary btn-sm" id="det-save-edit">Сохранить изменения</button>
      </div>
    </details>

    <button type="button" class="btn btn-danger-soft btn-sm full-w" id="det-delete-btn">Удалить вещь из шкафа</button>
  `;

  // 2-photo switcher (tap photo or toggle buttons)
  const switchDetailSide = (side) => {
    if (!has2) return;
    const photoEl = $('det-main-photo');
    if (!photoEl) return;
    photoEl.src = side === 2 ? img2 : img1;
    photoEl.dataset.activeSide = String(side);
    document.querySelectorAll('#det-side-bar [data-det-side]').forEach((b) =>
      b.classList.toggle('active', Number(b.dataset.detSide) === side)
    );
  };
  $('det-main-photo')?.addEventListener('click', () => {
    if (!has2) return;
    const cur = Number($('det-main-photo').dataset.activeSide || 1);
    switchDetailSide(cur === 1 ? 2 : 1);
  });
  $('det-side-bar')?.addEventListener('click', (e) => {
    const b = e.target.closest('[data-det-side]');
    if (b) switchDetailSide(Number(b.dataset.detSide));
  });

  $('det-add-photo2-btn')?.addEventListener('click', () => {
    const inp = $('input-detail-photo2');
    inp.value = '';
    inp.onchange = async (ev) => {
      const file = ev.target.files?.[0];
      if (!file) return;
      const btn = $('det-add-photo2-btn');
      btn.disabled = true;
      btn.textContent = 'Загружаю 2-е фото...';
      try {
        const comp = await compressPhoto(file, 960, 0.85);
        const polished = await softPolishOriginal(comp.blob);
        if (state.isDemo) {
          const k = `${it.id}_back`;
          state.imageUrls[k] = URL.createObjectURL(polished);
          it.image_path_2 = k;
          it.polished_image_data_2 = null;
          it.needs_polish = true;
          renderAll();
          openItemDetail(it.id);
          showToast('📷 2-е фото добавлено (демо)!');
          return;
        }
        const path2 = await uploadItemImage(state.user.id, `${it.id}_back`, polished);
        const updated = await updateItem(it.id, {
          image_path_2: path2,
          polished_image_data_2: null,
          raw_photo_2_b64: comp.base64,
          needs_polish: true
        });
        state.imageUrls[path2] = URL.createObjectURL(polished);
        Object.assign(it, updated);
        renderAll();
        openItemDetail(it.id);
        showToast('📷 2-е фото добавлено и встало в очередь на ретушь!');
      } catch (err) {
        showToast('Ошибка загрузки 2-го фото: ' + (err.message || 'ошибка'), 3500);
        btn.disabled = false;
      }
    };
    inp.click();
  });

  $('det-wear-plus')?.addEventListener('click', async () => {
    const btn = $('det-wear-plus');
    btn.disabled = true;
    const nowIso = new Date().toISOString();
    const maxW = Number(it.max_wears ?? 2);
    const nextWearCount = (it.wear_count || 0) + 1;
    const nextSinceWash = (it.wears_since_wash || 0) + 1;
    const shouldWash = maxW > 0 && nextSinceWash >= maxW;

    it.wear_count = nextWearCount;
    it.wears_since_wash = nextSinceWash;
    it.last_worn_at = nowIso;
    if (shouldWash) {
      it.in_laundry = true;
      it.laundry_since = nowIso;
    }
    renderAll();
    openItemDetail(it.id);
    showToast(
      shouldWash
        ? `🧺 «${it.name}» достигла ${nextSinceWash}/${maxW} и сама уехала в стирку!`
        : `👗 Отметила носку (${nextSinceWash}/${maxW > 0 ? maxW : '∞'})`
    );
    if (state.isDemo) return;
    try {
      const patch = {
        wear_count: nextWearCount,
        wears_since_wash: nextSinceWash,
        last_worn_at: nowIso
      };
      if (shouldWash) {
        patch.in_laundry = true;
        patch.laundry_since = nowIso;
      }
      await updateItem(it.id, patch);
    } catch (err) {
      showToast('Ошибка: ' + err.message);
    }
  });

  $('det-laundry-btn').addEventListener('click', async () => {
    await handleToggleLaundry(it.id);
    openItemDetail(it.id);
  });

  $('det-fav-btn').addEventListener('click', async () => {
    it.favorite = !it.favorite;
    renderAll();
    openItemDetail(it.id);
    if (state.isDemo) return;
    try {
      await updateItem(it.id, { favorite: it.favorite });
    } catch (err) {
      showToast('Ошибка: ' + err.message);
    }
  });

  $('det-polish-btn')?.addEventListener('click', async () => {
    const btn = $('det-polish-btn');
    const next = !it.needs_polish;
    btn.disabled = true;
    try {
      if (state.isDemo) {
        it.needs_polish = next;
        renderAll();
        openItemDetail(it.id);
        return;
      }
      const patch = { needs_polish: next };
      if (next) {
        // Stage current image as raw_photo_b64 so Nano Banana can polish older items too!
        const imgUrl = getItemImg(it);
        if (imgUrl) {
          const resp = await fetch(imgUrl);
          const blob = await resp.blob();
          const comp = await compressPhoto(blob, 900, 0.84);
          patch.raw_photo_b64 = comp.base64;
        }
      } else {
        patch.raw_photo_b64 = null;
      }
      const updated = await updateItem(it.id, patch);
      Object.assign(it, updated);
      renderAll();
      openItemDetail(it.id);
      showToast(next ? '🪄 Вещь встала в очередь на ИИ-ретушь!' : 'Убрала из очереди на ретушь');
    } catch (err) {
      showToast('Ошибка: ' + err.message);
      btn.disabled = false;
    }
  });

  $('det-anchor-btn')?.addEventListener('click', () => {
    state.anchorItemId = it.id;
    renderTodayMeta();
    closeModal('item-modal');
    switchTab('today');
    showToast(`Выбрала «${it.name}» основой — жми «Подобрать» ✨`);
  });

  $('det-save-edit').addEventListener('click', async () => {
    const colorsArr = $('det-edit-colors')
      .value.split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const patch = {
      name: $('det-edit-name').value.trim() || it.name,
      category: $('det-edit-cat').value,
      warmth: Number($('det-edit-warmth').value) || it.warmth,
      colors: colorsArr,
      max_wears: Number($('det-edit-maxwears').value),
      notes: $('det-edit-notes').value.trim()
    };
    if (state.isDemo) {
      Object.assign(it, patch);
      renderAll();
      openItemDetail(it.id);
      showToast('Обновила карточку ✨');
      return;
    }
    try {
      const updated = await updateItem(it.id, patch);
      Object.assign(it, updated);
      renderAll();
      openItemDetail(it.id);
      showToast('Обновила карточку ✨');
    } catch (err) {
      showToast('Ошибка: ' + err.message);
    }
  });

  $('det-delete-btn').addEventListener('click', async () => {
    if (!confirm(`Точно удалить «${it.name}» из шкафа?`)) return;
    try {
      await deleteItem(it);
      state.items = state.items.filter((x) => x.id !== it.id);
      if (state.anchorItemId === it.id) state.anchorItemId = null;
      renderAll();
      closeModal('item-modal');
      showToast('Вещь удалена');
    } catch (err) {
      showToast('Ошибка удаления: ' + err.message);
    }
  });

  openModal('item-modal');
}

// -------- SETTINGS & CITY --------

function openSettings() {
  $('settings-city-input').value = state.profile?.city || 'Бат-Ям';
  $('settings-email').textContent = state.user?.email || '';
  renderAiStatus();
  openModal('settings-modal');
}

$('settings-btn').addEventListener('click', openSettings);
$('ai-status-pill').addEventListener('click', () => {
  const qCount = state.items.filter((i) => i.needs_polish).length;
  if (qCount > 0) {
    state.closetSub = 'polish';
    document.querySelectorAll('[data-sub]').forEach((b) =>
      b.classList.toggle('active', b.dataset.sub === 'polish')
    );
    switchTab('closet');
    renderCloset();
  } else {
    openSettings();
  }
});
$('city-btn').addEventListener('click', openSettings);

$('settings-city-save').addEventListener('click', async () => {
  const q = $('settings-city-input').value.trim();
  if (!q) return;
  try {
    const hit = await searchCity(q);
    if (!hit) {
      showToast('Город не найден — попробуй на английском или рядом');
      return;
    }
    state.profile = {
      ...(state.profile || { user_id: state.user.id, preferred_stores: ['ASOS'], wishlist: [] }),
      city: hit.city,
      lat: hit.lat,
      lon: hit.lon
    };
    await upsertProfile(state.profile);
    await loadWeather();
    showToast(`📍 Город обновлён: ${hit.city}`);
  } catch (err) {
    showToast('Ошибка: ' + err.message);
  }
});

$('settings-geo-btn').addEventListener('click', async () => {
  try {
    const pos = await getBrowserLocation();
    state.profile = {
      ...(state.profile || { user_id: state.user.id, preferred_stores: ['ASOS'], wishlist: [] }),
      city: 'Моё местоположение',
      lat: pos.lat,
      lon: pos.lon
    };
    await upsertProfile(state.profile);
    await loadWeather();
    showToast('📍 Погода по твоей геолокации!');
  } catch {
    showToast('Не удалось получить геолокацию (проверь доступ в Safari)');
  }
});

$('logout-btn').addEventListener('click', async () => {
  if (state.isDemo) {
    state.isDemo = false;
    state.items = [];
    state.outfitHistory = [];
    state.outfitIndex = -1;
    state.swapTried = {};
    closeModal('settings-modal');
    $('main-app').classList.add('hidden');
    $('auth-view').classList.remove('hidden');
    return;
  }
  await signOut();
  closeModal('settings-modal');
});

// -------- DEMO PREVIEW MODE --------

function makeDemoGarmentSvg(bgAccent, label, shapePath) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 500">
    <defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#FAF7F3"/><stop offset="100%" stop-color="#F1EAE1"/></linearGradient></defs>
    <rect width="400" height="500" fill="url(#g)"/>
    <ellipse cx="200" cy="400" rx="115" ry="18" fill="rgba(72,54,44,0.08)"/>
    <g fill="${bgAccent}" stroke="rgba(52,42,38,0.22)" stroke-width="5" stroke-linejoin="round">${shapePath}</g>
    <text x="200" y="458" text-anchor="middle" font-family="sans-serif" font-size="16" fill="#8C7B72">${label}</text>
  </svg>`;
  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
}

function enterDemoMode() {
  state.isDemo = true;
  state.user = { id: 'demo-user', email: 'Демо-режим (войди, чтобы сохранять свои фото)' };
  state.profile = { user_id: 'demo-user', city: 'Бат-Ям', lat: 32.0171, lon: 34.7454, preferred_stores: ['ASOS'], wishlist: [] };
  state.hasAiKey = false;
  state.aiChecked = true;

  const teePath = '<path d="M135 120 L170 110 Q200 132 230 110 L265 120 L315 168 L286 212 L258 192 L258 365 L142 365 L142 192 L114 212 L85 168 Z"/>';
  const jeansPath = '<path d="M138 115 L262 115 L278 380 L216 380 L200 228 L184 380 L122 380 Z"/>';
  const cardiPath = '<path d="M128 115 L176 112 L200 198 L224 112 L272 115 L322 185 L292 285 L262 272 L262 372 L138 372 L138 272 L108 285 L78 185 Z"/>';
  const shoePath = '<path d="M95 275 Q140 245 190 250 L235 288 L305 296 Q320 315 305 335 L95 335 Q80 315 95 275 Z"/>';
  const dressPath = '<path d="M158 110 L185 110 Q200 135 215 110 L242 110 L256 185 L295 375 L105 375 L144 185 Z"/>';

  state.items = [
    { id: 'demo-1', name: 'Молочная базовая футболка', category: 'top', subcategory: 'футболка', colors: ['молочный'], color_hex: '#F6F1E7', styles: ['база', 'кэжуал'], seasons: ['лето', 'весна', 'осень'], warmth: 2, occasions: ['универ', 'прогулка'], comfort: 5, fit: 'свободный', notes: 'Дружит с любыми джинсами и кардиганом', image_path: 'demo-1', in_laundry: false, favorite: true, wear_count: 4, wears_since_wash: 0, max_wears: 1 },
    { id: 'demo-2', name: 'Прямые голубые джинсы', category: 'bottom', subcategory: 'джинсы', colors: ['голубой', 'деним'], color_hex: '#89A6C4', styles: ['база', 'универ'], seasons: ['весна', 'осень', 'зима'], warmth: 3, occasions: ['универ', 'прогулка'], comfort: 4, fit: 'прямой', notes: 'Универсальная посадка на каждый день', image_path: 'demo-2', in_laundry: false, favorite: true, wear_count: 6, wears_since_wash: 2, max_wears: 5 },
    { id: 'demo-3', name: 'Шалфейный кардиган оверсайз', category: 'outerwear', subcategory: 'кардиган', colors: ['шалфей'], color_hex: '#97B09B', styles: ['уютный', 'кэжуал'], seasons: ['весна', 'осень', 'зима'], warmth: 3, occasions: ['универ', 'прогулка'], comfort: 5, fit: 'оверсайз', notes: 'Спасает от вечернего ветра', image_path: 'demo-3', in_laundry: false, favorite: false, wear_count: 3, wears_since_wash: 1, max_wears: 3 },
    { id: 'demo-4', name: 'Кремовые кеды', category: 'shoes', subcategory: 'кеды', colors: ['кремовый'], color_hex: '#EDE4D7', styles: ['база', 'удобно'], seasons: ['лето', 'весна', 'осень'], warmth: 2, occasions: ['универ', 'прогулка'], comfort: 5, fit: 'стандарт', notes: 'Можно ходить целый день без усталости', image_path: 'demo-4', in_laundry: false, favorite: true, wear_count: 9, wears_since_wash: 0, max_wears: 0 },
    { id: 'demo-5', name: 'Пыльно-розовое платье миди', category: 'dress', subcategory: 'платье', colors: ['пыльно-розовый'], color_hex: '#D6A4A8', styles: ['романтичный'], seasons: ['лето', 'весна'], warmth: 1, occasions: ['свидание', 'выход'], comfort: 4, fit: 'приталенный', notes: 'Красиво с кедами или кардиганом', image_path: 'demo-5', in_laundry: true, laundry_since: new Date(Date.now() - 86400000).toISOString(), favorite: true, wear_count: 2, wears_since_wash: 2, max_wears: 2 }
  ];

  state.imageUrls = {
    'demo-1': makeDemoGarmentSvg('#F6F1E7', 'пример · база', teePath),
    'demo-2': makeDemoGarmentSvg('#89A6C4', 'пример · деним', jeansPath),
    'demo-3': makeDemoGarmentSvg('#97B09B', 'пример · слой', cardiPath),
    'demo-4': makeDemoGarmentSvg('#EDE4D7', 'пример · обувь', shoePath),
    'demo-5': makeDemoGarmentSvg('#D6A4A8', 'пример · платье', dressPath)
  };

  state.stylistNote = 'Днём мягкое солнце, а вечером поддувает — лёгкая база + кардиган идеальны на пары.';
  state.outfitHistory = [
    {
      title: 'Уютный кэжуал в универ',
      item_ids: ['demo-1', 'demo-2', 'demo-3', 'demo-4'],
      vibe_tags: ['удобно', 'многослойно', 'универ'],
      constraint_badges: [],
      weather_fit: 'Днём комфортно в футболке, вечером накинешь шалфейный кардиган',
      why_it_works: 'Молочный + деним + мягкий шалфей выглядят как готовая карточка с Pinterest, и в этом реально удобно сидеть на лекциях.',
      styling_tip: 'Нажми ↻ на любой вещи, чтобы заменить только её.'
    }
  ];
  state.outfitIndex = 0;

  $('boot-screen').classList.add('hidden');
  $('auth-view').classList.add('hidden');
  $('main-app').classList.remove('hidden');
  renderAiStatus();
  renderAll();
  loadWeather();
}

$('demo-mode-btn')?.addEventListener('click', enterDemoMode);

// -------- INIT --------

async function handleUserSession(user) {
  state.user = user;
  $('boot-screen').classList.add('hidden');
  if (user) {
    state.isDemo = false;
    $('auth-view').classList.add('hidden');
    $('main-app').classList.remove('hidden');
    await loadAllData();
  } else {
    $('main-app').classList.add('hidden');
    $('auth-view').classList.remove('hidden');
  }
}

(async function init() {
  try {
    if (new URLSearchParams(location.search).get('demo') === '1') {
      enterDemoMode();
      return;
    }
    const user = await getCurrentUser();
    await handleUserSession(user);
    onAuthChange((u) => {
      if (u?.id !== state.user?.id) handleUserSession(u);
    });
  } catch (err) {
    console.error(err);
    $('boot-screen').classList.add('hidden');
    $('auth-view').classList.remove('hidden');
  }
})();
