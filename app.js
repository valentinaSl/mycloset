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

// Register PWA Service Worker
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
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
  anchorItemId: null,
  closetCat: 'all',
  closetSub: 'all',
  closetQuery: '',
  ideasMode: 'capsule_gaps',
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
  { key: 'молочный', stems: ['молоч', 'крем'] },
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
    // Never two items of same primary slot
    if (ex.category === candidate.category && candidate.category !== 'outerwear') return true;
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
    // Never sport fitted zip + blazer
    if ((isZipUp(ex) && isBlazer(candidate)) || (isZipUp(candidate) && isBlazer(ex))) return true;
    // Never bulky zip-up + fitted coat unless coat over thin cardigan/blazer (already safe since coat + midLayer allowed only if needed)
    if (isZipUp(ex) && isTrueCoatOrJacket(candidate) && (ex.fit === 'оверсайз' || ex.fit === 'свободный')) return true;
    if (isZipUp(candidate) && isTrueCoatOrJacket(ex) && (candidate.fit === 'оверсайз' || candidate.fit === 'свободный')) return true;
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
    wantColors: new Set(),
    wantStyles: new Set(),
    wantWarmer: false,
    wantLighter: false,
    badges: []
  };

  if (!raw) return c;

  // Step 1: Extract ALL negated clauses FIRST and strip them so negated nouns never trigger positive matches!
  let posText = raw;
  const negPattern = /(?:^|[\s,;.!?])(?:без|не\s+хочу|не\s+надо|не\s+нужн[аоы]?|не\s+надева\w*|убери|убрать|кроме|никак(?:их|ого|ой|ую)?|только\s+не)\s+([^,.;!?]+)/g;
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
    if (/шарф|аксессуар/.test(negAll)) { c.forbidAccessory = true; c.badges.push('без шарфа'); }
    if (/оверсайз/.test(negAll)) { c.forbidOversize = true; c.badges.push('без оверсайза'); }
    for (const col of COLOR_DICTIONARY) {
      if (col.stems.some((st) => negAll.includes(st.replace(/ё/g, 'е')))) {
        c.forbidColors.add(col.key);
        c.badges.push(`без ${col.key}`);
      }
    }
  }

  // Implicit flat-shoe comfort phrases
  if (/много\s+ходит|удобн\w*\s+обув|на\s+плоск|плоск\w*\s+ход|без\s+усталост/.test(raw)) {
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

  if (!c.forbidBag) {
    if (/айпад|ipad|больш\w*\s+сумк|вместительн|шоппер|рюкзак|тоут|с\s+ноут/.test(posText)) {
      c.requireBigBag = true;
      c.requireBag = true;
      c.badges.push('вместительная сумка');
    } else if (/маленьк\w*\s+сум|мини-сум|сумочк|багет|клатч/.test(posText)) {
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
  if (c.forbidAccessory && item.category === 'accessory') return false;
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
      // DATE / GOING OUT: avoid huge canvas grocery shoppers unless user asked
      if ((occasion === 'свидание' || occasion === 'выход') && /шоппер/.test((item.subcategory || '').toLowerCase())) {
        return false;
      }
      // SPORT: no mini gold-clasp evening bags
      if (occasion === 'спорт' && vol === 'small') return false;
    }
  }

  // 3. Real weather hard cutoffs (Israel climate)
  const effTemp = weatherSlice.effTemp ?? 20;
  const rainProb = weatherSlice.rainProb ?? 0;
  const isRainy = rainProb >= 45;
  const isHeavyRain = rainProb >= 70;

  // NEVER shorts when it's cool (< 21°C) or rainy (unless user literally typed "хочу шорты" or occasion is home/sport indoors)
  if (isShorts(item) && !c.requireShorts && occasion !== 'дом' && occasion !== 'спорт') {
    if (effTemp < 21 || isRainy) return false;
  }

  // NEVER winter coats/heavy sweaters/rain boots in hot dry weather (>= 25°C)
  if (effTemp >= 25 && !isRainy) {
    if (isTrueCoatOrJacket(item) && !c.requireJacket) return false;
    if (isHeavyTop(item) && !c.requireSweater) return false;
    if (isRainBoots(item) && !c.requireRainBoots) return false;
    if ((item.warmth || 2) >= 4 && item.category !== 'bag' && item.category !== 'shoes') return false;
  }

  // Rain boots only make sense when rain >= 35% (unless user explicitly asked)
  if (isRainBoots(item) && !c.requireRainBoots && rainProb < 35) {
    return false;
  }

  // In cold/rainy weather (<= 16°C or rain >= 60%), avoid freezing thin spaghetti-strap summer tops/dresses when warm alternatives exist
  if ((effTemp <= 16 || isHeavyRain) && occasion !== 'дом') {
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

function scoreCandidate(item, baseItems, c, slice, occasion, jitter = 1.6) {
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

  // Occasion match
  if ((item.occasions || []).includes(occasion)) s += 5;
  else s -= 2;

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
    const dict = COLOR_DICTIONARY.find((d) => d.key === col);
    if (dict && dict.stems.some((st) => hay.includes(st.replace(/ё/g, 'е')))) s += 10;
  }
  for (const st of c.wantStyles) {
    if ((item.styles || []).includes(st) || item.fit === st || hay.includes(st)) s += 6;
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
  const bag = byCat('bag');

  const occTitles = {
    универ: ['На пары — удобно и стильно', 'Учебный образ на день', 'Собранный лук в универ'],
    прогулка: ['На прогулку — легко и уютно', 'Свободный городской образ', 'Комфортный лук на выход'],
    свидание: ['Красивый образ на свидание', 'Эффектный вечерний лук', 'Нежный и собранный вариант'],
    выход: ['Стильный образ на выход', 'Акцентный вечерний лук', 'Готовый образ без лишнего'],
    спорт: ['Удобный спортивный комплект', 'На тренировку и дела', 'Лёгкий спорт-кэжуал'],
    дом: ['Мягкий домашний уют', 'Максимальный комфорт', 'Расслабленный вариант']
  };
  const pool = occTitles[occasion] || ['Образ на день'];
  const title = pool[Math.floor(Math.random() * pool.length)];

  const tags = [occasion];
  if (slice.rainProb >= 45) tags.push(`💧 дождь ${slice.rainProb}%`);
  else if (hasCoat) tags.push('с курткой');
  else if (hasOuter) tags.push('со слоем');
  if (bag && occasion === 'универ') tags.push('влезет iPad');
  if (allColors[0]) tags.push(allColors[0]);

  const weatherNotes = [slice.shortText];
  if (slice.rainProb >= 70 && hasRainBoots) weatherNotes.push('резиновые сапоги спасут от ливня');
  else if (slice.rainProb >= 45 && hasCoat) weatherNotes.push('верхняя одежда защитит от дождя и ветра');
  else if (needOuter && hasOuter) weatherNotes.push('добавлен тёплый слой');

  const whyParts = [];
  if (allColors.length) whyParts.push(`Палитра: ${allColors.join(' + ')}.`);
  if (bag && occasion === 'универ') whyParts.push(`В «${bag.name}» спокойно поместятся iPad и вода.`);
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

function buildOneSmartOutfit(cleanItems, avoidKeys = new Set()) {
  const slice = getWeatherSlice(state.weather, state.selectedDay, state.selectedSlot);
  const occasion = state.occasion;
  const c = parseMoodConstraints($('mood-input')?.value || '');
  const anchor = cleanItems.find((i) => i.id === state.anchorItemId);

  const effTemp = slice.effTemp ?? 20;
  const rainProb = slice.rainProb ?? 0;
  const isRainy = rainProb >= 45;
  const isHeavyRain = rainProb >= 70;
  const needOuter =
    !c.forbidOuter &&
    occasion !== 'дом' &&
    (effTemp <= 19 ||
      slice.eveningTemp <= 17 ||
      isRainy ||
      c.requireJacket ||
      c.requireBlazer ||
      c.requireCardigan ||
      c.requireZip ||
      c.wantWarmer);
  const mustHaveRealCoat =
    !c.forbidOuter && !c.forbidJacket && occasion !== 'дом' && (effTemp <= 15 || isHeavyRain || c.requireJacket);

  const allowed = cleanItems.filter((it) => it.id === anchor?.id || passesHardConstraints(it, c, slice, occasion));

  const pickBest = (cat, basePieces, extraFilter = null, jitter = 3.2) => {
    let pool = allowed.filter((i) => i.category === cat && !isLayerConflict(basePieces, i));
    if (extraFilter) {
      const strict = pool.filter(extraFilter);
      if (strict.length) pool = strict;
    }
    if (!pool.length) return null;
    const ranked = pool
      .map((it) => ({ it, sc: scoreCandidate(it, basePieces, c, slice, occasion, jitter) }))
      .sort((a, b) => b.sc - a.sc);
    return ranked[0]?.it || null;
  };

  let bestCandidate = null;
  for (let attempt = 0; attempt < 18; attempt++) {
    const pieces = [];
    if (anchor) pieces.push(anchor);

    const hasDressPool = allowed.some((i) => i.category === 'dress');
    const useDress =
      anchor?.category === 'dress' ||
      (c.requireDress && hasDressPool && anchor?.category !== 'top' && anchor?.category !== 'bottom') ||
      (!anchor &&
        !c.forbidDress &&
        !c.requireJeans &&
        !c.requireShorts &&
        !c.requireLeggings &&
        !c.requirePants &&
        !c.requireSweater &&
        hasDressPool &&
        (occasion === 'свидание' || occasion === 'выход') &&
        Math.random() < 0.45);

    if (useDress) {
      if (!anchor || anchor.category !== 'dress') {
        const dr = pickBest('dress', pieces);
        if (dr) pieces.push(dr);
      }
    } else {
      // Pick top
      if (!anchor || anchor.category !== 'top') {
        // If anchor is a mid-layer (cardigan/zip/blazer), strictly pick a base non-heavy top!
        const topFilter =
          anchor && isMidLayer(anchor)
            ? (t) => !isHeavyTop(t)
            : c.requireSweater
            ? (t) => isHeavyTop(t)
            : null;
        const t = pickBest('top', pieces, topFilter);
        if (t) pieces.push(t);
      }
      // Pick bottom
      if (!anchor || anchor.category !== 'bottom') {
        let botFilter = null;
        if (c.requireJeans) botFilter = isJeans;
        else if (c.requireShorts) botFilter = isShorts;
        else if (c.requireLeggings) botFilter = isLeggings;
        else if (c.requirePants) botFilter = isPants;
        const b = pickBest('bottom', pieces, botFilter);
        if (b) pieces.push(b);
      }
    }

    // Pick outer layer (NEVER double mid-layers or cardigan over sweater!)
    const hasOuterAlready = pieces.some((p) => p.category === 'outerwear');
    const hasHeavyTopNow = pieces.some(isHeavyTop);
    const hasRealCoatNow = pieces.some(isTrueCoatOrJacket);

    if (needOuter && !hasRealCoatNow) {
      let outerFilter = null;
      if (mustHaveRealCoat || hasHeavyTopNow) {
        // Over a sweater/sweatshirt OR in 15°C / heavy rain: ONLY a true jacket/coat!
        outerFilter = isTrueCoatOrJacket;
      } else if (c.requireBlazer) {
        outerFilter = isBlazer;
      } else if (c.requireCardigan) {
        outerFilter = isCardigan;
      } else if (c.requireZip) {
        outerFilter = isZipUp;
      }

      if (!hasOuterAlready || (mustHaveRealCoat && !hasRealCoatNow)) {
        const o = pickBest('outerwear', pieces, outerFilter);
        // Only add if it actually satisfies the layer rules (never add cardigan on sweater!)
        if (o && (!hasHeavyTopNow || isTrueCoatOrJacket(o)) && (!mustHaveRealCoat || isTrueCoatOrJacket(o) || !hasOuterAlready)) {
          pieces.push(o);
        }
      }
    }

    // Pick shoes (not needed for 'дом' unless anchor is shoes or user explicitly asked)
    const needShoes = occasion !== 'дом' || anchor?.category === 'shoes' || c.requireHeels || c.requireSneakers || c.requireRainBoots;
    if (needShoes && !pieces.some((p) => p.category === 'shoes')) {
      let shoeFilter = null;
      if (c.requireRainBoots) shoeFilter = isRainBoots;
      else if (c.requireHeels) shoeFilter = isHeels;
      else if (c.requireSneakers) shoeFilter = isSneakerOrKeds;
      else if (isHeavyRain) shoeFilter = (sh) => isRainBoots(sh) || (!isCanvasOrMeshShoe(sh) && !/слингбэк/.test(itemHaystack(sh)));
      const sh = pickBest('shoes', pieces, shoeFilter);
      if (sh) pieces.push(sh);
    }

    // Pick bag (STRICTLY 0 bags if forbidBag or 'дом' without explicit requireBag!)
    const needBag = !c.forbidBag && (occasion !== 'дом' || c.requireBag || anchor?.category === 'bag');
    if (needBag && !pieces.some((p) => p.category === 'bag')) {
      let bagFilter = null;
      if (occasion === 'универ' && !c.requireSmallBag) {
        bagFilter = (bg) => getBagVolume(bg) === 'large';
      }
      const bg = pickBest('bag', pieces, bagFilter);
      if (bg) pieces.push(bg);
    }

    // Optional scarf if really cold (<= 14°C) or user asked for scarf
    const needScarf =
      !c.forbidAccessory &&
      occasion !== 'дом' &&
      occasion !== 'спорт' &&
      (c.requireScarf || (effTemp <= 14 && Math.random() < 0.65));
    if (needScarf && !pieces.some((p) => p.category === 'accessory')) {
      const acc = pickBest('accessory', pieces);
      if (acc) pieces.push(acc);
    }

    // Order pieces cleanly: dress / top -> bottom -> outerwear -> shoes -> bag -> accessory
    const catOrder = { dress: 1, top: 2, bottom: 3, outerwear: 4, shoes: 5, bag: 6, accessory: 7 };
    pieces.sort((a, b) => (catOrder[a.category] || 9) - (catOrder[b.category] || 9));

    const key = pieces.map((p) => p.id).sort().join('|');
    if (pieces.length >= 2) {
      bestCandidate = { pieces, key };
      if (!avoidKeys.has(key)) break;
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

  if (resetHistory) {
    state.outfitHistory = [];
    state.outfitIndex = -1;
  }

  const avoidKeys = new Set(state.outfitHistory.map((o) => [...o.item_ids].sort().join('|')));
  const next = buildOneSmartOutfit(cleanItems, avoidKeys);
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

  const others = current.item_ids
    .filter((id) => id !== itemId)
    .map((id) => byId.get(id))
    .filter(Boolean);

  const slice = getWeatherSlice(state.weather, state.selectedDay, state.selectedSlot);
  const occasion = state.occasion;
  const c = parseMoodConstraints($('mood-input')?.value || '');
  const cleanItems = state.items.filter((i) => !i.in_laundry);

  // Find all valid replacements for this exact slot
  let candidates = cleanItems.filter(
    (cand) =>
      cand.id !== itemId &&
      cand.category === target.category &&
      passesHardConstraints(cand, c, slice, occasion) &&
      !isLayerConflict(others, cand)
  );

  // Keep uni bag volume rule when swapping a bag
  if (target.category === 'bag' && occasion === 'универ' && !c.requireSmallBag) {
    const bigOnes = candidates.filter((bg) => getBagVolume(bg) === 'large');
    if (bigOnes.length) candidates = bigOnes;
  }

  // Keep real coat requirement in 15°C / heavy rain if swapping outer over heavy top
  if (target.category === 'outerwear' && others.some(isHeavyTop)) {
    candidates = candidates.filter(isTrueCoatOrJacket);
  }

  if (!candidates.length) {
    showToast(`Другой подходящей вещи (${CAT_LABELS[target.category] || 'этой категории'}) под погоду и пожелания сейчас нет`, 2800);
    return;
  }

  const roleKey = `${target.category}`;
  if (!state.swapTried[roleKey]) state.swapTried[roleKey] = new Set([itemId]);
  state.swapTried[roleKey].add(itemId);

  let fresh = candidates.filter((cand) => !state.swapTried[roleKey].has(cand.id));
  if (!fresh.length) {
    // Full cycle done — start over from best match (excluding current item)
    state.swapTried[roleKey] = new Set([itemId]);
    fresh = candidates;
  }

  const ranked = fresh
    .map((cand) => ({ cand, sc: scoreCandidate(cand, others, c, slice, occasion, 0.6) }))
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
                <span class="collage-role-pill">${esc(CAT_LABELS[p.category] || 'Вещь')}</span>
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
                <span class="collage-role-pill">${esc(CAT_LABELS[p.category] || 'Вещь')}</span>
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

// -------- PINTEREST OUTFIT COLLAGE GENERATOR (1080x1350 PNG) --------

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

function drawRoundedRectPath(ctx, x, y, w, h, r) {
  const rad = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + w, y, x + w, y + h, rad);
  ctx.arcTo(x + w, y + h, x, y + h, rad);
  ctx.arcTo(x, y + h, x, y, rad);
  ctx.arcTo(x, y, x + w, y, rad);
  ctx.closePath();
}

function drawTruncatedText(ctx, text, x, y, maxW) {
  let s = String(text || '');
  if (ctx.measureText(s).width <= maxW) {
    ctx.fillText(s, x, y);
    return;
  }
  while (s.length > 2 && ctx.measureText(s + '…').width > maxW) {
    s = s.slice(0, -1);
  }
  ctx.fillText(s + '…', x, y);
}

function computeCollageRects(n, areaX, areaY, areaW, areaH, gap) {
  const rects = [];
  const rowLayout = (rows) => {
    const rCount = rows.length;
    const rowH = (areaH - gap * (rCount - 1)) / rCount;
    rows.forEach((cols, rIdx) => {
      const cardW = Math.min((areaW - gap * (cols - 1)) / cols, rowH * 0.86);
      const totalRowW = cardW * cols + gap * (cols - 1);
      const startX = areaX + (areaW - totalRowW) / 2;
      const y = areaY + rIdx * (rowH + gap);
      for (let cIdx = 0; cIdx < cols; cIdx++) {
        rects.push({ x: startX + cIdx * (cardW + gap), y, w: cardW, h: rowH });
      }
    });
  };

  if (n === 1) rowLayout([1]);
  else if (n === 2) rowLayout([2]);
  else if (n === 3) rowLayout([2, 1]);
  else if (n === 4) rowLayout([2, 2]);
  else if (n === 5) rowLayout([2, 3]);
  else if (n === 6) rowLayout([3, 3]);
  else if (n === 7) rowLayout([3, 4]);
  else rowLayout([4, Math.min(4, n - 4)]);

  return rects;
}

async function generateOutfitCollageBlob(outfit) {
  const byId = new Map(state.items.map((i) => [i.id, i]));
  const pieces = (outfit.item_ids || []).map((id) => byId.get(id)).filter(Boolean).slice(0, 8);
  if (!pieces.length) throw new Error('В образе нет вещей');

  const W = 1080;
  const H = 1350;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');

  // Editorial warm milk-cream gradient background
  const bg = ctx.createLinearGradient(0, 0, W, H);
  bg.addColorStop(0, '#FDF9F4');
  bg.addColorStop(0.55, '#F8F1E8');
  bg.addColorStop(1, '#F2EAE0');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);

  // Subtle boutique frame
  ctx.strokeStyle = 'rgba(117, 101, 93, 0.14)';
  ctx.lineWidth = 2;
  drawRoundedRectPath(ctx, 28, 28, W - 56, H - 56, 36);
  ctx.stroke();

  // Header: Atelier brand + title + weather/occasion subtitle
  ctx.textAlign = 'center';
  ctx.fillStyle = '#B1686F';
  ctx.font = '600 22px Manrope, -apple-system, sans-serif';
  ctx.fillText('ATELIER  ·  LOOKBOOK', W / 2, 86);

  ctx.fillStyle = '#342A26';
  ctx.font = '600 50px "Cormorant Garamond", Georgia, serif';
  drawTruncatedText(ctx, outfit.title || 'Образ дня', W / 2, 144, W - 130);

  const subLine = [outfit.occasion || state.occasion, outfit.weather_fit || outfit.weather_summary || '']
    .filter(Boolean)
    .join('  ·  ');
  if (subLine) {
    ctx.fillStyle = '#75655D';
    ctx.font = '500 23px Manrope, -apple-system, sans-serif';
    drawTruncatedText(ctx, subLine, W / 2, 186, W - 140);
  }

  // Load all garment images in parallel
  const imgs = await Promise.all(pieces.map((p) => loadCanvasImage(getItemImg(p))));

  // Draw adaptive balanced grid of garment cards
  const rects = computeCollageRects(pieces.length, 64, 222, W - 128, 960, 26);

  pieces.forEach((p, idx) => {
    const r = rects[idx];
    const img = imgs[idx];
    if (!r) return;

    // Soft card shadow
    ctx.save();
    ctx.shadowColor = 'rgba(82, 58, 46, 0.12)';
    ctx.shadowBlur = 24;
    ctx.shadowOffsetY = 10;
    ctx.fillStyle = '#F7F3EE';
    drawRoundedRectPath(ctx, r.x, r.y, r.w, r.h, 24);
    ctx.fill();
    ctx.restore();

    // Clipped image (cover crop)
    ctx.save();
    drawRoundedRectPath(ctx, r.x, r.y, r.w, r.h, 24);
    ctx.clip();
    ctx.fillStyle = '#F7F3EE';
    ctx.fillRect(r.x, r.y, r.w, r.h);

    if (img && img.width && img.height) {
      const scale = Math.max(r.w / img.width, r.h / img.height);
      const dw = img.width * scale;
      const dh = img.height * scale;
      const dx = r.x + (r.w - dw) / 2;
      const dy = r.y + (r.h - dh) / 2;
      ctx.drawImage(img, dx, dy, dw, dh);
    }

    // Bottom frosted caption pill
    const pillH = 48;
    const pillPad = 14;
    ctx.fillStyle = 'rgba(255, 253, 250, 0.9)';
    drawRoundedRectPath(ctx, r.x + pillPad, r.y + r.h - pillH - pillPad, r.w - pillPad * 2, pillH, 14);
    ctx.fill();

    ctx.textAlign = 'center';
    ctx.fillStyle = '#342A26';
    ctx.font = '600 20px Manrope, -apple-system, sans-serif';
    drawTruncatedText(ctx, p.name, r.x + r.w / 2, r.y + r.h - pillPad - 17, r.w - pillPad * 2 - 22);
    ctx.restore();

    // Delicate card border
    ctx.strokeStyle = 'rgba(117, 101, 93, 0.12)';
    ctx.lineWidth = 2;
    drawRoundedRectPath(ctx, r.x, r.y, r.w, r.h, 24);
    ctx.stroke();
  });

  // Footer: color palette swatches + names
  const hexes = [...new Set(pieces.map((p) => p.color_hex).filter(Boolean))].slice(0, 6);
  const colorNames = [...new Set(pieces.flatMap((p) => p.colors || []))].slice(0, 5);
  const footY = 1236;

  if (hexes.length) {
    const dotR = 14;
    const dotGap = 42;
    const startX = W / 2 - ((hexes.length - 1) * dotGap) / 2;
    hexes.forEach((hex, i) => {
      const cx = startX + i * dotGap;
      ctx.beginPath();
      ctx.arc(cx, footY, dotR, 0, Math.PI * 2);
      ctx.fillStyle = hex;
      ctx.fill();
      ctx.lineWidth = 3;
      ctx.strokeStyle = '#FFFFFF';
      ctx.stroke();
      ctx.lineWidth = 1;
      ctx.strokeStyle = 'rgba(117, 101, 93, 0.28)';
      ctx.stroke();
    });
  }

  ctx.textAlign = 'center';
  ctx.fillStyle = '#75655D';
  ctx.font = '500 22px Manrope, -apple-system, sans-serif';
  const paletteTxt = colorNames.length ? `Палитра: ${colorNames.join(' · ')}` : 'Собрано в Atelier';
  drawTruncatedText(ctx, paletteTxt, W / 2, 1288, W - 140);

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

function runShopIdeas(mode, query = '') {
  if (mode === 'search' && query) {
    state.ideasSummary = `Быстрый поиск по запросу «${query}» в ASOS, Google и Pinterest:`;
    state.ideasResults = [
      {
        title: query,
        category: 'top',
        color_hex: '#C88288',
        why_fits_you: 'Открывает прямой поиск в ASOS, Google Shopping и подборку луков в Pinterest — можно сохранить в вишлист.',
        pairs_with_ids: state.items.slice(0, 3).map((i) => i.id),
        asos_url: `https://www.asos.com/search/?q=${encodeURIComponent(query)}`,
        google_url: `https://www.google.com/search?tbm=shop&q=${encodeURIComponent(query)}`,
        pinterest_url: `https://www.pinterest.com/search/pins/?q=${encodeURIComponent(query + ' outfit')}`,
        search_tags: ['поиск']
      }
    ];
    renderIdeas();
    return;
  }

  // Smart local capsule gap analyzer based on actual closet items
  const counts = { top: 0, bottom: 0, dress: 0, outerwear: 0, shoes: 0, bag: 0 };
  state.items.forEach((i) => {
    if (counts[i.category] !== undefined) counts[i.category]++;
  });

  const tops = state.items.filter((i) => i.category === 'top').slice(0, 2).map((i) => i.id);
  const bottoms = state.items.filter((i) => i.category === 'bottom').slice(0, 2).map((i) => i.id);

  const catalog = [
    {
      need: counts.outerwear < 2,
      title: 'Молочный кардиган оверсайз',
      category: 'outerwear',
      color_hex: '#EDE4D7',
      why_fits_you: 'Идеальный второй слой на прохладные вечера — связывает почти любой верх и низ в уютный Pinterest-образ.',
      pairs_with_ids: [...tops, ...bottoms].slice(0, 4),
      q: 'women cream oversized knit cardigan'
    },
    {
      need: counts.bottom < 3,
      title: 'Прямые светло-голубые джинсы',
      category: 'bottom',
      color_hex: '#89A6C4',
      why_fits_you: 'Универсальная база в универ и на прогулку: дружит с футболками, свитшотами и рубашками.',
      pairs_with_ids: tops,
      q: 'women straight leg light blue jeans'
    },
    {
      need: counts.top < 4,
      title: 'Базовая белая плотная футболка',
      category: 'top',
      color_hex: '#F6F3EE',
      why_fits_you: 'Не просвечивает, держит форму и работает и соло в жару, и нижним слоем под кардиган или куртку.',
      pairs_with_ids: bottoms,
      q: 'women white heavyweight cotton basic t-shirt'
    },
    {
      need: counts.shoes < 2,
      title: 'Кремовые минималистичные кеды',
      category: 'shoes',
      color_hex: '#EFE7DC',
      why_fits_you: 'Удобно ходить целый день в универе, сочетаются и с джинсами, и с платьями.',
      pairs_with_ids: [...bottoms, ...tops].slice(0, 3),
      q: 'women cream minimalist leather sneakers'
    },
    {
      need: counts.bag < 2,
      title: 'Мягкая сумка-тоут на плечо (в универ)',
      category: 'bag',
      color_hex: '#C4A68F',
      why_fits_you: 'Вмещает планшет и мелочи, выглядит аккуратно и подходит к любой нейтральной палитре.',
      pairs_with_ids: [...tops, ...bottoms].slice(0, 3),
      q: 'women soft beige shoulder tote bag everyday'
    }
  ];

  const picked = catalog.filter((c) => c.need);
  const finalList = (picked.length ? picked : catalog.slice(0, 3)).map((c) => ({
    title: c.title,
    category: c.category,
    color_hex: c.color_hex,
    why_fits_you: c.why_fits_you,
    pairs_with_ids: c.pairs_with_ids,
    asos_url: `https://www.asos.com/search/?q=${encodeURIComponent(c.q)}`,
    google_url: `https://www.google.com/search?tbm=shop&q=${encodeURIComponent(c.q)}`,
    pinterest_url: `https://www.pinterest.com/search/pins/?q=${encodeURIComponent(c.q + ' outfit')}`,
    search_tags: ['капсула']
  }));

  state.ideasSummary = `Посмотрела баланс твоего шкафа (${state.items.length} вещей) — вот что откроет максимум новых сочетаний на ASOS:`;
  state.ideasResults = finalList;
  renderIdeas();
}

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
            <span class="muted-xs">${esc(CAT_LABELS[idea.category] || 'Идея')}</span>
          </div>
        </div>
        ${
          isWishlist
            ? `<button type="button" class="icon-mini" data-remove-wish="${idx}" title="Убрать">✕</button>`
            : `<button type="button" class="icon-mini" data-toggle-wish="${idx}" title="В вишлист">${saved ? '💖' : '🤍'}</button>`
        }
      </div>
      ${idea.why_fits_you ? `<p class="idea-why">${esc(idea.why_fits_you)}</p>` : ''}
      ${
        pairs.length
          ? `<div class="pair-strip">
              <span class="pair-strip-lbl">Подойдёт к:</span>
              ${pairs
                .slice(0, 4)
                .map((p) => `<img class="pair-mini-thumb" src="${esc(getItemImg(p))}" alt="${esc(p.name)}" title="${esc(p.name)}" />`)
                .join('')}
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
  if (!state.ideasResults.length) {
    listEl.innerHTML = '';
    return;
  }
  listEl.innerHTML = state.ideasResults.map((x, idx) => renderIdeaCardHtml(x, idx, false)).join('');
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
