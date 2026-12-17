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
import { fetchWeather, searchCity, getBrowserLocation } from './weather.js';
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
  generatedOutfits: [],
  stylistNote: '',
  weather: null,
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

async function loadWeather() {
  const lat = state.profile?.lat ?? 32.0171;
  const lon = state.profile?.lon ?? 34.7454;
  const city = state.profile?.city || 'Бат-Ям';
  $('weather-city').textContent = city;
  try {
    const w = await fetchWeather(lat, lon, city);
    state.weather = w;
    $('weather-city').textContent = w.city;
    $('weather-desc').textContent = `${w.label} · ощущается как ${w.feelsLike}°`;
    $('weather-icon').textContent = w.icon;
    $('weather-temp').textContent = `${w.nowTemp}°`;
    $('wt-morning').textContent = `${w.morningTemp}°`;
    $('wt-day').textContent = `${w.dayTemp}°`;
    $('wt-evening').textContent = `${w.eveningTemp}°`;
    $('weather-advice').textContent = `✨ ${w.advice}`;
  } catch {
    $('weather-desc').textContent = 'Не удалось обновить погоду';
  }
}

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

// Smart color + weather + occasion stylist (100% local, instant, zero paid APIs!)
const NEUTRAL_COLOR_HINTS = [
  'бел', 'молоч', 'крем', 'беж', 'чёрн', 'черн', 'сер', 'графит',
  'деним', 'голуб', 'синий', 'тёмно-син', 'коричн', 'шоколад', 'хаки', 'песоч', 'слонов', 'айвори', 'экрю'
];

function isNeutralItem(item) {
  const cols = (item?.colors || []).map((c) => c.toLowerCase());
  if (!cols.length) return true;
  return cols.some((c) => NEUTRAL_COLOR_HINTS.some((n) => c.includes(n)));
}

function colorHarmonyScore(a, b) {
  if (!a || !b) return 1;
  const na = isNeutralItem(a);
  const nb = isNeutralItem(b);
  if (na && nb) return 3; // classic clean neutral combo
  if (na || nb) return 4; // neutral + accent color = Pinterest gold
  const ca = (a.colors || [])[0]?.toLowerCase() || '';
  const cb = (b.colors || [])[0]?.toLowerCase() || '';
  if (ca && ca === cb) return 3; // monochrome look
  return 1;
}

function targetWarmthForWeather(w) {
  const day = w?.dayTemp ?? 21;
  if (day >= 26) return 1;
  if (day >= 20) return 2;
  if (day >= 14) return 3;
  if (day >= 8) return 4;
  return 5;
}

function scoreItemForToday(item, targetW, occasion, moodWords) {
  let s = 10;
  const diff = Math.abs((item.warmth || 2) - targetW);
  s -= diff * 2.5;
  if ((item.occasions || []).includes(occasion)) s += 4;
  if (item.favorite) s += 1.5;
  if ((item.wears_since_wash || 0) === 0) s += 1;
  if (moodWords.length) {
    const hay = [item.name, ...(item.styles || []), ...(item.colors || []), item.fit, item.notes]
      .join(' ')
      .toLowerCase();
    for (const w of moodWords) {
      if (hay.includes(w)) s += 5;
    }
  }
  return s + Math.random() * 2;
}

function buildSmartOutfits(cleanItems) {
  const anchor = cleanItems.find((i) => i.id === state.anchorItemId);
  const targetW = targetWarmthForWeather(state.weather);
  const dayTemp = state.weather?.dayTemp ?? 21;
  const eveTemp = state.weather?.eveningTemp ?? dayTemp;
  const rainProb = state.weather?.rainProb ?? 0;
  const needOuter = eveTemp <= 19 || dayTemp <= 18 || rainProb >= 40;
  const moodRaw = $('mood-input').value.trim().toLowerCase();
  const moodWords = moodRaw.split(/[\s,]+/).filter((w) => w.length >= 3);

  const byScore = (arr) =>
    arr
      .map((it) => ({ it, sc: scoreItemForToday(it, targetW, state.occasion, moodWords) }))
      .sort((a, b) => b.sc - a.sc)
      .map((x) => x.it);

  const tops = byScore(cleanItems.filter((i) => i.category === 'top'));
  const bottoms = byScore(cleanItems.filter((i) => i.category === 'bottom'));
  const dresses = byScore(cleanItems.filter((i) => i.category === 'dress'));
  const outers = byScore(cleanItems.filter((i) => i.category === 'outerwear'));
  const shoes = byScore(cleanItems.filter((i) => i.category === 'shoes'));
  const bags = byScore(cleanItems.filter((i) => i.category === 'bag'));

  const outfits = [];
  const usedKeys = new Set();
  const titles = [
    `Идеально на ${state.occasion}`,
    'Уютный вариант на день',
    'Свежее сочетание из шкафа'
  ];

  const pickBestPaired = (pool, baseItems, fallbackIdx) => {
    if (!pool.length) return null;
    const ranked = pool
      .map((cand) => ({
        cand,
        h: baseItems.reduce((acc, b) => acc + colorHarmonyScore(cand, b), 0) + Math.random()
      }))
      .sort((a, b) => b.h - a.h);
    return ranked[fallbackIdx % ranked.length]?.cand || ranked[0].cand;
  };

  for (let k = 0; k < 3; k++) {
    const pieces = [];
    if (anchor) pieces.push(anchor);

    if (anchor?.category === 'dress') {
      // dress is main
    } else if (!anchor && k === 2 && dresses.length) {
      pieces.push(dresses[0]);
    } else {
      if (!anchor || anchor.category !== 'top') {
        const t = tops[k % Math.max(1, tops.length)];
        if (t && !pieces.includes(t)) pieces.push(t);
      }
      if (!anchor || anchor.category !== 'bottom') {
        const b = pickBestPaired(bottoms, pieces, k);
        if (b && !pieces.includes(b)) pieces.push(b);
      }
    }

    if (needOuter && outers.length) {
      const o = pickBestPaired(outers, pieces, k);
      if (o && !pieces.includes(o)) pieces.push(o);
    }
    if (shoes.length) {
      const s = pickBestPaired(shoes, pieces, k);
      if (s && !pieces.includes(s)) pieces.push(s);
    }
    if (bags.length) {
      const bg = pickBestPaired(bags, pieces, k);
      if (bg && !pieces.includes(bg)) pieces.push(bg);
    }

    const ids = pieces.map((p) => p.id);
    const key = [...ids].sort().join('|');
    if (ids.length && !usedKeys.has(key)) {
      usedKeys.add(key);
      const allColors = [...new Set(pieces.flatMap((p) => p.colors || []))].slice(0, 4);
      const colorText = allColors.length
        ? `Палитра: ${allColors.join(' + ')} — гармонично и без лишнего шума.`
        : 'Собрано из твоих чистых вещей под повод и погоду.';
      outfits.push({
        title: titles[outfits.length] || 'Образ на день',
        item_ids: ids,
        vibe_tags: [state.occasion, needOuter ? 'со слоем на вечер' : 'комфортно', ...(allColors.slice(0, 1))],
        weather_fit: state.weather
          ? `Днём ${dayTemp}°, вечером ${eveTemp}°${rainProb >= 35 ? ` · дождь ${rainProb}%` : ''}${needOuter ? ' — добавили верхний слой' : ''}`
          : 'Подобрано под комфортную погоду',
        why_it_works: colorText,
        styling_tip: needOuter
          ? 'Если днём станет жарко — верхний слой легко снять или накинуть на плечи.'
          : 'Хочешь супер-кастомный образ? Просто напиши мне в чат — я подберу вручную ✨'
      });
    }
  }
  return outfits;
}

$('generate-outfits-btn').addEventListener('click', () => {
  const cleanItems = state.items.filter((i) => !i.in_laundry);
  if (cleanItems.length < 2) {
    showToast('Добавь хотя бы 2 чистые вещи в шкаф 📷', 3200);
    return;
  }

  const unpolished = cleanItems.filter((i) => i.needs_polish).length;
  state.stylistNote = state.weather
    ? `${state.weather.city}: днём ${state.weather.dayTemp}°, вечером ${state.weather.eveningTemp}° · ${state.weather.advice}.${unpolished > 0 ? ` (${unpolished} вещей ещё в очереди — скажи мне «отполируй шкаф», чтобы я проставила все цвета и сезоны!)` : ''}`
    : 'Собрала свежие сочетания из твоих чистых вещей.';
  state.generatedOutfits = buildSmartOutfits(cleanItems);
  renderOutfits();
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

  if (!state.generatedOutfits.length) {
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
          <p>Выбери повод сверху и нажми «Подобрать аутфиты на день» — я учту погоду и пропущу всё, что сейчас в стирке.</p>
        </div>`;
    }
    return;
  }

  const byId = new Map(state.items.map((i) => [i.id, i]));
  box.innerHTML = state.generatedOutfits
    .map((o, idx) => {
      const pieces = o.item_ids.map((id) => byId.get(id)).filter(Boolean);
      const colsClass = pieces.length === 2 ? 'cols-2' : '';
      return `
        <article class="outfit-card">
          <div class="outfit-head">
            <div>
              <h3 class="outfit-title">${esc(o.title)}</h3>
              <div class="tag-list">
                ${(o.vibe_tags || []).map((t) => `<span class="soft-tag rose">${esc(t)}</span>`).join('')}
              </div>
            </div>
            <span class="micro-badge">#${idx + 1}</span>
          </div>

          <div class="collage-grid ${colsClass}">
            ${pieces
              .map(
                (p) => `
              <div class="collage-item" data-open-item="${esc(p.id)}">
                <img src="${esc(getItemImg(p))}" alt="${esc(p.name)}" loading="lazy" />
                <span class="collage-item-lbl">${esc(p.name)}</span>
              </div>`
              )
              .join('')}
          </div>

          ${o.weather_fit ? `<div class="outfit-weather-line">🌤️ ${esc(o.weather_fit)}</div>` : ''}
          ${o.why_it_works ? `<p class="outfit-why">${esc(o.why_it_works)}</p>` : ''}
          ${o.styling_tip ? `<p class="outfit-tip">💡 ${esc(o.styling_tip)}</p>` : ''}

          <div class="outfit-actions">
            <button type="button" class="btn btn-soft btn-sm flex-1" data-save-outfit="${idx}">💖 В любимые</button>
            <button type="button" class="btn btn-primary btn-sm flex-1" data-wear-outfit="${idx}">✓ Надела сегодня</button>
          </div>
        </article>`;
    })
    .join('');
}

$('outfits-container').addEventListener('click', async (e) => {
  const openTile = e.target.closest('[data-open-item]');
  if (openTile) {
    openItemDetail(openTile.dataset.openItem);
    return;
  }

  const saveBtn = e.target.closest('[data-save-outfit]');
  if (saveBtn) {
    const o = state.generatedOutfits[Number(saveBtn.dataset.saveOutfit)];
    if (!o) return;
    saveBtn.disabled = true;
    try {
      const saved = await saveOutfit({
        user_id: state.user.id,
        title: o.title,
        occasion: state.occasion,
        item_ids: o.item_ids,
        reason: o.why_it_works || '',
        weather_summary: state.weather?.summary || '',
        favorite: true
      });
      state.outfits.unshift(saved);
      renderSavedOutfits();
      showToast('Образ сохранён в любимые 💖');
    } catch (err) {
      showToast('Ошибка сохранения: ' + err.message);
    } finally {
      saveBtn.disabled = false;
    }
    return;
  }

  const wearBtn = e.target.closest('[data-wear-outfit]');
  if (wearBtn) {
    const o = state.generatedOutfits[Number(wearBtn.dataset.wearOutfit)];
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
        const saved = await saveOutfit({
          user_id: state.user.id,
          title: o.title,
          occasion: state.occasion,
          item_ids: o.item_ids,
          reason: o.why_it_works || '',
          weather_summary: state.weather?.summary || '',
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
    .slice(0, 12)
    .map((o) => {
      const pieces = (o.item_ids || []).map((id) => byId.get(id)).filter(Boolean);
      const hasLaundry = pieces.some((p) => p.in_laundry);
      return `
        <div class="saved-outfit-row">
          <div class="saved-thumbs">
            ${pieces.slice(0, 4).map((p) => `<img src="${esc(getItemImg(p))}" alt="" loading="lazy" />`).join('')}
          </div>
          <div class="saved-info">
            <strong>${esc(o.title)}</strong>
            <span>${esc(o.occasion)}${hasLaundry ? ' · 🧺 часть в стирке' : ' · ✨ всё чистое'}</span>
          </div>
          <button type="button" class="icon-mini" data-del-outfit="${esc(o.id)}" title="Удалить">✕</button>
        </div>`;
    })
    .join('');
}

$('saved-outfits-list').addEventListener('click', async (e) => {
  const del = e.target.closest('[data-del-outfit]');
  if (!del) return;
  const id = del.dataset.delOutfit;
  try {
    await deleteOutfit(id);
    state.outfits = state.outfits.filter((o) => o.id !== id);
    renderSavedOutfits();
    showToast('Убрала из любимых');
  } catch (err) {
    showToast('Ошибка: ' + err.message);
  }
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
                [1, '1 раз (футболка/майка)'],
                [2, '2 раза (рубашка/платье)'],
                [3, '3 раза (худи/свитер)'],
                [4, '4 раза'],
                [5, '5 раз (джинсы/брюки)'],
                [10, '10 раз'],
                [15, '15 раз (куртка/пальто)'],
                [0, 'Не стирать (обувь/сумка)']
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
    state.generatedOutfits = [];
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
  state.generatedOutfits = [
    {
      title: 'Уютный кэжуал в универ',
      item_ids: ['demo-1', 'demo-2', 'demo-3', 'demo-4'],
      vibe_tags: ['удобно', 'многослойно', 'в универ'],
      weather_fit: 'Днём комфортно в футболке, вечером накинешь шалфейный кардиган',
      why_it_works: 'Молочный + деним + мягкий шалфей выглядят как готовая карточка с Pinterest, и в этом реально удобно сидеть на лекциях.',
      styling_tip: 'Заправь край футболки спереди и оставь кардиган расстёгнутым'
    }
  ];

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
