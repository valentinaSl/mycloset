# Atelier — Мой умный шкаф (PWA)

Личное мобильное PWA-приложение в эстетике уютного Pinterest-бутика:
- **✨ Сегодня** — подбор 2–3 аутфитов под реальную погоду (Open-Meteo), повод и настроение, режим «начать с конкретной вещи», сохранённые любимые образы.
- **👗 Шкаф** — 1-тап добавление с камеры iPhone: ИИ сам распознаёт название, категорию, цвет, стиль, сезон и теплоту + превращает домашнее фото в чистый студийный каталог (Gemini Vision + Gemini Image, с авто-резервом локальной вырезки фона).
- **🧺 Стирка** — отдельная корзина стирки; вещи «В стирке» автоматически исключаются из подбора аутфитов, кнопка «Всё постирано» возвращает всё в 1 тап.
- **🛍️ Идеи** — отдельная неназойливая вкладка подбора недостающих вещей в капсулу и поиска по запросу (ASOS, Google Shopping, Pinterest) + вишлист.

## Стек
- Фронтенд: чистый HTML/CSS/ES Modules PWA (`index.html`, `style.css`, `app.js`, `api.js`, `weather.js`, `studio.js`, `sw.js`, `manifest.json`, `icon.svg`) — готово к GitHub Pages.
- Бэкенд: Supabase Auth + Postgres (`wardrobe_items`, `wardrobe_outfits`, `wardrobe_profiles` с RLS) + Private Storage (`wardrobe-images`) + Edge Function `wardrobe-ai` (Gemini API).
