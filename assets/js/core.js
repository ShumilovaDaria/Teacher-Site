/* Общие функции сайта и админки: безопасный вывод, кадрирование, загрузка содержимого. */
(function (global) {
  'use strict';

  var CFG = global.SITE_CONFIG || {};
  var DEMO_KEY = 'teacherSite.demoContent';
  var DEFAULT_URL = 'content/default.json';

  function esc(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  // Ссылки: только http(s), mailto, tel и относительные адреса
  function safeUrl(value) {
    var url = String(value == null ? '' : value).trim();
    if (!url) return '';
    if (/[\u0000-\u001f]/.test(url)) return '';
    if (/^(https?:|mailto:|tel:)/i.test(url)) return url;
    if (/^\/\//.test(url) || /^\\/.test(url)) return '';
    if (/^[a-z][a-z0-9+.\-]*:/i.test(url)) return '';
    return url;
  }

  // Для картинок и видео дополнительно разрешены data:image (демо-режим) и blob:
  function safeMediaUrl(value) {
    var url = String(value == null ? '' : value).trim();
    if (/^data:image\/(png|jpe?g|webp|gif);base64,[a-z0-9+\/=]+$/i.test(url)) return url;
    if (/^blob:https?:\/\//i.test(url)) return url;
    return safeUrl(url);
  }

  function clamp(n, min, max, def) {
    n = Number(n);
    if (!isFinite(n)) return def;
    return Math.min(max, Math.max(min, n));
  }

  function normFrame(frame) {
    frame = frame || {};
    return { x: clamp(frame.x, 0, 100, 50), y: clamp(frame.y, 0, 100, 50), z: clamp(frame.z, 1, 4, 1) };
  }

  // Файл не обрезается: точка кадра задаётся object-position, приближение transform: scale
  function frameStyle(frame) {
    var f = normFrame(frame);
    return 'object-position:' + f.x + '% ' + f.y + '%;transform-origin:' + f.x + '% ' + f.y + '%;transform:scale(' + f.z + ')';
  }

  function paragraphs(text) {
    return String(text || '').split(/\n\s*\n/).map(function (p) { return p.trim(); }).filter(Boolean)
      .map(function (p) { return '<p>' + esc(p).replace(/\n/g, '<br>') + '</p>'; }).join('');
  }

  function lines(text) {
    return String(text || '').split('\n').map(function (l) { return l.trim(); }).filter(Boolean);
  }

  function uid(prefix) {
    return (prefix || 'id') + '-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  }

  function clone(obj) { return JSON.parse(JSON.stringify(obj)); }

  function isValidContent(data) {
    return !!(data && typeof data === 'object' && data.hero && Array.isArray(data.sections));
  }

  function mode() {
    if (CFG.supabaseUrl && CFG.supabaseKey) return 'supabase';
    if (CFG.github && CFG.github.owner && CFG.github.repo) return 'github';
    return 'demo';
  }

  function restHeaders() {
    var key = CFG.supabaseKey;
    var headers = { apikey: key, Accept: 'application/json' };
    // Ключ sb_publishable_ не является JWT, поэтому шлём его только в apikey
    if (!/^sb_/.test(key)) headers.Authorization = 'Bearer ' + key;
    return headers;
  }

  function withTimeout(promise, ms) {
    return new Promise(function (resolve, reject) {
      var timer = setTimeout(function () { reject(new Error('timeout')); }, ms);
      promise.then(function (v) { clearTimeout(timer); resolve(v); }, function (e) { clearTimeout(timer); reject(e); });
    });
  }

  function fetchContentFile(url) {
    return fetch(url + '?v=' + Date.now(), { cache: 'no-store' }).then(function (r) {
      if (!r.ok) throw new Error(url + ': ' + r.status);
      return r.json();
    });
  }

  function fetchDefault() { return fetchContentFile(DEFAULT_URL); }

  function loadSnapshot() {
    return withTimeout(fetchContentFile('content/snapshot.json'), CFG.timeoutMs || 5000)
      .then(function (data) {
        if (!isValidContent(data)) throw new Error('empty snapshot');
        return { data: data, source: 'snapshot' };
      });
  }

  function fetchSupabase() {
    var base = String(CFG.supabaseUrl).replace(/\/+$/, '');
    var ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    var req = fetch(base + '/rest/v1/site_content?id=eq.1&select=data', {
      headers: restHeaders(), cache: 'no-store', signal: ctrl ? ctrl.signal : undefined
    }).then(function (r) {
      if (!r.ok) throw new Error('supabase: ' + r.status);
      return r.json();
    }).then(function (rows) {
      var data = rows && rows[0] && rows[0].data;
      if (!isValidContent(data)) throw new Error('empty');
      return data;
    });
    return withTimeout(req, CFG.timeoutMs || 5000).catch(function (e) {
      if (ctrl) ctrl.abort();
      throw e;
    });
  }

  function readDemo() {
    try {
      var raw = global.localStorage.getItem(DEMO_KEY);
      var data = raw ? JSON.parse(raw) : null;
      return isValidContent(data) ? data : null;
    } catch (e) { return null; }
  }

  function writeDemo(data) {
    global.localStorage.setItem(DEMO_KEY, JSON.stringify(data));
  }

  // Сайт: сначала база, при ошибке опубликованная копия или исходное содержимое.
  function loadContent() {
    var m = mode();
    if (m === 'supabase') {
      return fetchSupabase().then(function (data) { return { data: data, source: 'supabase' }; })
        .catch(function () { return loadSnapshot(); })
        .catch(function () { return fetchDefault().then(function (data) { return { data: data, source: 'default' }; }); });
    }
    if (m === 'demo') {
      var demo = readDemo();
      if (demo) return Promise.resolve({ data: demo, source: 'demo' });
    }
    return fetchDefault().then(function (data) { return { data: data, source: 'default' }; });
  }

  // Фон блока: имя цвета сайта или свой цвет #rrggbb
  var BG_PRESETS = { cream: '#fbf5ea', sky: '#8cc4ec', powder: '#f5b6c7', beige: '#e9d2aa', navy: '#1c2a4f' };

  function isHex(v) { return /^#[0-9a-f]{6}$/i.test(v || ''); }

  function isDarkColor(hex) {
    var n = parseInt(hex.slice(1), 16);
    var r = n >> 16 & 255, g = n >> 8 & 255, b = n & 255;
    return (0.299 * r + 0.587 * g + 0.114 * b) < 150;
  }

  // Возвращает класс и стиль для фона; на тёмном фоне текст белый
  function bgStyle(bg, fallback) {
    if (isHex(bg)) {
      return { cls: 'bg-custom' + (isDarkColor(bg) ? ' is-dark' : ''), style: 'background:' + bg.toLowerCase() };
    }
    var name = BG_PRESETS[bg] ? bg : fallback;
    return { cls: 'bg-' + name + (name === 'navy' ? ' is-dark' : ''), style: '' };
  }

  // Цвет внутренней плашки или карточки: имя цвета сайта или #rrggbb; пусто = как в оформлении
  var BOX_PRESETS = { paper: '#fffcf6', cream: '#fbf5ea', sky: '#8cc4ec', powder: '#f5b6c7', beige: '#e9d2aa', navy: '#1c2a4f', gold: '#c39a2b' };

  function boxStyle(value) {
    var hex = isHex(value) ? value.toLowerCase() : BOX_PRESETS[value];
    if (!hex) return { cls: '', style: '' };
    return { cls: isDarkColor(hex) ? ' on-dark' : ' on-light', style: 'background:' + hex };
  }

  // Цвета текста и мелких деталей: [ключ, подпись в админке, исходный цвет]. Ключ = CSS-переменная --t-ключ
  var THEME = [
    ['Текст', [
      ['text', 'Основной текст', '#1c2a4f'],
      ['heading', 'Заголовки', '#1c2a4f'],
      ['muted', 'Второстепенный текст: должность, организация', '#4f5b7a'],
      ['kicker', 'Строка над именем', '#3d8bc9'],
      ['meta', 'Город и годы в карточках', '#3d8bc9'],
      ['date', 'Даты в «Опыте работы»', '#1c2a4f'],
      ['link', 'Ссылки в карточках («Смотреть документ»)', '#3d8bc9'],
      ['contactk', 'Подписи в контактах («Телефон», «E-mail»)', '#e6c766']
    ]],
    ['Детали', [
      ['hbar', 'Черта под заголовками', '#c39a2b'],
      ['epibar', 'Полоса у эпиграфа', '#c39a2b'],
      ['epitext', 'Текст эпиграфа', '#1c2a4f'],
      ['epiauthor', 'Автор эпиграфа', '#c39a2b'],
      ['dot', 'Точки в списках', '#c39a2b'],
      ['tlline', 'Линия над «Опытом работы»', '#1c2a4f'],
      ['tldiv', 'Линии между местами работы', '#dcd8d3'],
      ['num', 'Кружки с номерами («Ученикам», «Родителям»)', '#c39a2b'],
      ['numtext', 'Цифры в кружках', '#1c2a4f'],
      ['cardbar', 'Полоска на карточке достижения без скана', '#c39a2b'],
      ['tag0', 'Метка первой категории («Профессиональные»)', '#8cc4ec'],
      ['tag1', 'Метка второй категории («Спортивные»)', '#f5b6c7'],
      ['tag2', 'Метка третьей категории', '#e9d2aa'],
      ['tagtext', 'Текст меток', '#1c2a4f'],
      ['aboutring', 'Рамка фото в «Обо мне»', '#f5b6c7'],
      ['play', 'Кнопка запуска на видео', '#1c2a4f']
    ]],
    ['Кнопки, меню и подвал', [
      ['btn', 'Основная кнопка', '#1c2a4f'],
      ['btntext', 'Текст на кнопке', '#ffffff'],
      ['btnalt', 'Контурная кнопка', '#1c2a4f'],
      ['chip', 'Фильтры достижений и вкладки альбомов', '#1c2a4f'],
      ['topbar', 'Фон верхнего меню', '#fbf5ea'],
      ['nav', 'Текст верхнего меню', '#1c2a4f'],
      ['footer', 'Фон подвала', '#1c2a4f'],
      ['footertext', 'Текст подвала', '#c9ccd4']
    ]]
  ];

  // CSS-переменные для выбранных цветов; берутся только коды #rrggbb
  function themeVars(theme) {
    var out = [];
    theme = theme || {};
    THEME.forEach(function (g) {
      g[1].forEach(function (t) { if (isHex(theme[t[0]])) out.push(['--t-' + t[0], theme[t[0]].toLowerCase()]); });
    });
    return out;
  }

  // Стандартные блоки сайта
  var SECTION_TYPES = {
    about: 'Обо мне',
    education: 'Образование',
    experience: 'Опыт работы',
    courses: 'Повышение квалификации',
    achievements: 'Достижения',
    gallery: 'Фотографии',
    materials: 'Материалы',
    contacts: 'Контакты',
    custom: 'Свой блок'
  };

  global.Site = {
    config: CFG,
    esc: esc,
    safeUrl: safeUrl,
    safeMediaUrl: safeMediaUrl,
    normFrame: normFrame,
    frameStyle: frameStyle,
    paragraphs: paragraphs,
    lines: lines,
    uid: uid,
    clone: clone,
    isValidContent: isValidContent,
    mode: mode,
    restHeaders: restHeaders,
    withTimeout: withTimeout,
    fetchDefault: fetchDefault,
    readDemo: readDemo,
    writeDemo: writeDemo,
    loadContent: loadContent,
    SECTION_TYPES: SECTION_TYPES,
    BG_PRESETS: BG_PRESETS,
    isHex: isHex,
    isDarkColor: isDarkColor,
    bgStyle: bgStyle,
    BOX_PRESETS: BOX_PRESETS,
    THEME: THEME,
    themeVars: themeVars,
    boxStyle: boxStyle,
    DEMO_KEY: DEMO_KEY
  };
})(window);
