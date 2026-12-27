import { createStore } from './store.js';
import { haptic } from './haptics.js';

// Отклик на каждую кнопку. Кнопку входа не трогаем, чтобы не мешать окну Google.
document.addEventListener('click', e => {
  const button = e.target.closest?.('button');
  if (button && !button.disabled && !button.closest('[data-vibration-ignore]')) haptic('light');
}, true);

const THEMES = {
  onyx: 'Onyx', burgundy: 'Burgundy', midnight: 'Midnight', sapphire: 'Sapphire',
  emerald: 'Emerald', amethyst: 'Amethyst', graphite: 'Graphite', ocean: 'Ocean',
  amber: 'Amber', rose: 'Rose Quartz', pearl: 'Pearl', mint: 'Mint'
};
const MONTHS = ['Январь', 'Февраль', 'Март', 'Апрель', 'Май', 'Июнь', 'Июль', 'Август', 'Сентябрь', 'Октябрь', 'Ноябрь', 'Декабрь'];
const TABS = [
  ['calendar', 'Календарь', 'M7 3v3M17 3v3M4 9h16M5 5h14a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1z'],
  ['notes', 'Заметки', 'M6 3h9l4 4v14H6zM9 11h7M9 15h7'],
  ['inbox', 'Записки', 'M4 6h16v12H4zM4 7l8 6 8-6'],
  ['family', 'Семья', 'M9 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM3 20c0-3.3 2.700-6 6-6s6 2.700 6 6M16 6a3 3 0 0 1 0 5M18 14.500c1.800.9 3 3 3 5.500'],
  ['profile', 'Профиль', 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21c0-4 3.600-6 8-6s8 2 8 6']
];

const root = document.getElementById('app');
const layer = document.getElementById('layer');
let store, state;

const iso = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const today = () => iso(new Date());
const ui = {
  tab: 'calendar', day: today(), month: new Date(new Date().getFullYear(), new Date().getMonth(), 1),
  search: '', filter: 'all', box: 'in', code: '', found: null
};

/* ---------- помощники ---------- */
// Всё строится через DOM, поэтому чужой текст не может выполниться как код.
function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k in el && k !== 'list') el[k] = v;
    else el.setAttribute(k, v);
  }
  el.append(...children.flat().filter(c => c !== null && c !== undefined && c !== false));
  return el;
}
function icon(path) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  const p = document.createElementNS(ns, 'path');
  p.setAttribute('d', path);
  svg.append(p);
  return svg;
}
function toast(text) {
  const t = h('div', { class: 'toast glass' }, text);
  document.body.append(t);
  setTimeout(() => t.remove(), 4000);
}
const ERRORS = {
  'auth/unauthorized-domain': 'Добавьте этот адрес в Firebase → Authentication → Settings → Authorized domains',
  'auth/popup-blocked': 'Браузер заблокировал окно входа — разрешите всплывающие окна',
  'auth/popup-closed-by-user': 'Вход отменён',
  'auth/operation-not-allowed': 'Включите вход через Google в Firebase → Authentication',
  'permission-denied': 'Нет доступа. Проверьте, что в Firebase опубликованы правила из firestore.rules'
};
const explain = e => ERRORS[e?.code] || e?.message || 'Что-то пошло не так';
async function run(action, ok) {
  try { await action(); if (ok) toast(ok); return true; }
  catch (e) { console.error(e); toast(explain(e)); return false; }
}
const safeImage = src => typeof src === 'string' && src.startsWith('data:image/');
const niceDate = s => new Date(s + 'T00:00').toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' });
function avatar(person, big) {
  const cls = big ? 'avatar big' : 'avatar';
  return person.photo?.startsWith('https://')
    ? h('img', { class: cls, src: person.photo, alt: '', referrerPolicy: 'no-referrer' })
    : h('div', { class: cls }, (person.name || '?')[0].toUpperCase());
}
const formatCode = c => c.replace(/(\d{3})(?=\d)/g, '$1-');
const memberName = uid => state.family?.members.find(m => m.uid === uid)?.name;
const others = () => state.family?.members.filter(m => m.uid !== state.user.uid) || [];
const unread = () => state.entries.filter(e => e.to === state.user.uid && !e.read).length;
const byTime = (a, b) => (a.time || '99').localeCompare(b.time || '99') || b.updatedAt - a.updatedAt;
const newest = (a, b) => b.updatedAt - a.updatedAt;

function applyTheme(name) {
  if (!THEMES[name]) name = 'onyx';
  document.documentElement.dataset.theme = name;
  try { localStorage.setItem('calimetki-theme', name); } catch {}
  const bg = getComputedStyle(document.documentElement).getPropertyValue('--bg').trim();
  document.querySelector('meta[name=theme-color]').content = bg;
}

/* ---------- экраны ---------- */
function card(e) {
  const mine = e.owner === state.user.uid;
  const who = e.visibility === 'direct'
    ? (mine ? `Для: ${memberName(e.to) || e.toName}` : `От: ${e.ownerName}`)
    : e.visibility === 'family' ? (mine ? 'Семье' : `Семье · ${e.ownerName}`) : 'Только я';
  const img = e.images?.find(safeImage);
  return h('button', { class: 'card glass' + (e.to === state.user.uid && !e.read ? ' unread' : ''), onclick: () => openEntry(e) },
    h('div', { class: 'card-text' },
      h('strong', {}, e.title || 'Без названия'),
      e.body && h('p', {}, e.body),
      h('small', {}, [e.date && niceDate(e.date), e.time, who].filter(Boolean).join(' · '))),
    img && h('img', { src: img, alt: '' }));
}
const list = (items, empty) => items.length ? items.map(card) : h('div', { class: 'empty' }, empty);

function calendarView() {
  const y = ui.month.getFullYear(), m = ui.month.getMonth();
  const lead = (new Date(y, m, 1).getDay() + 6) % 7;
  const days = new Date(y, m + 1, 0).getDate();
  const marked = new Set(state.entries.map(e => e.date));
  const shift = n => { ui.month = new Date(y, m + n, 1); render(); };
  const cells = [];
  for (let i = 0; i < lead; i++) cells.push(h('span'));
  for (let d = 1; d <= days; d++) {
    const key = iso(new Date(y, m, d));
    const cls = ['day', key === today() && 'today', key === ui.day && 'selected', marked.has(key) && 'marked'].filter(Boolean).join(' ');
    cells.push(h('button', { class: cls, onclick: () => { ui.day = key; render(); } }, String(d)));
  }
  let x0 = null;
  const grid = h('div', {
    class: 'month glass',
    ontouchstart: e => { x0 = e.touches[0].clientX; },
    ontouchend: e => { const dx = e.changedTouches[0].clientX - x0; if (Math.abs(dx) > 60) shift(dx < 0 ? 1 : -1); }
  },
    h('div', { class: 'month-head' },
      h('button', { class: 'round', onclick: () => shift(-1), ariaLabel: 'Предыдущий месяц' }, '‹'),
      h('b', {}, `${MONTHS[m]} ${y}`),
      h('button', { class: 'round', onclick: () => shift(1), ariaLabel: 'Следующий месяц' }, '›')),
    h('div', { class: 'grid' }, ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'].map(w => h('em', {}, w)), cells));
  return [
    grid,
    h('h2', {}, niceDate(ui.day)),
    list(state.entries.filter(e => e.date === ui.day).sort(byTime), 'На этот день пока пусто. Нажмите «+».')
  ];
}

function notesView() {
  const box = h('div', { class: 'stack' });
  const fill = () => {
    const q = ui.search.toLowerCase();
    const items = state.entries
      .filter(e => e.visibility !== 'direct')
      .filter(e => ui.filter === 'all' || (ui.filter === 'mine' ? e.owner === state.user.uid : e.visibility === 'family'))
      .filter(e => (e.title + ' ' + e.body).toLowerCase().includes(q))
      .sort(newest);
    box.replaceChildren(...[list(items, 'Заметок пока нет. Нажмите «+».')].flat());
  };
  fill();
  return [
    h('input', { id: 'search', class: 'glass', type: 'search', placeholder: 'Поиск', value: ui.search, oninput: e => { ui.search = e.target.value; fill(); } }),
    segmented([['all', 'Все'], ['mine', 'Мои'], ['family', 'Семейные']], 'filter'),
    box
  ];
}

function segmented(options, key) {
  return h('div', { class: 'segmented glass' }, options.map(([value, label]) =>
    h('button', { class: ui[key] === value ? 'on' : '', onclick: () => { ui[key] = value; render(); } }, label)));
}

function inboxView() {
  const items = state.entries
    .filter(e => e.visibility === 'direct')
    .filter(e => ui.box === 'in' ? e.to === state.user.uid : e.owner === state.user.uid)
    .sort(newest);
  return [
    segmented([['in', 'Мне'], ['out', 'От меня']], 'box'),
    list(items, others().length ? 'Здесь будут записки друг другу. Нажмите «+».' : 'Сначала добавьте близких во вкладке «Семья».')
  ];
}

function familyView() {
  const uid = state.user.uid;
  const search = async ev => {
    ev.preventDefault();
    const code = ui.code.replace(/\D/g, '');
    if (code.length !== 9) return toast('В коде 9 цифр');
    if (code === state.code) return toast('Это ваш собственный код');
    await run(async () => {
      const person = await store.findByCode(code);
      if (!person) return toast('Никого с таким кодом нет');
      if (state.family?.members.some(m => m.uid === person.uid)) return toast('Уже в вашей семье');
      ui.found = person;
      render();
    });
  };
  const copy = () => run(() => navigator.clipboard.writeText(formatCode(state.code)), 'Код скопирован');
  return [
    state.invites.map(inv => h('div', { class: 'panel glass' },
      h('b', {}, `${inv.fromName} зовёт вас в семью`),
      h('div', { class: 'row' },
        h('button', { class: 'primary', onclick: () => {
          if (others().length && !confirm('Вы выйдете из нынешней семьи. Продолжить?')) return;
          run(() => store.accept(inv), 'Вы в семье');
        } }, 'Принять'),
        h('button', { class: 'ghost', onclick: () => run(() => store.decline(inv)) }, 'Отклонить')))),
    h('div', { class: 'panel glass center' },
      h('small', {}, 'Ваш код дружбы'),
      h('div', { class: 'code' }, formatCode(state.code || '·········')),
      h('button', { class: 'ghost', onclick: copy }, 'Скопировать')),
    h('form', { class: 'panel glass', onsubmit: search },
      h('b', {}, 'Добавить в семью'),
      h('input', { id: 'code', inputMode: 'numeric', autocomplete: 'off', placeholder: '000-000-000', maxLength: 11, value: ui.code, oninput: e => { ui.code = e.target.value; ui.found = null; } }),
      h('button', { class: 'primary' }, 'Найти'),
      ui.found && h('div', { class: 'row between' },
        h('span', {}, ui.found.name),
        h('button', { type: 'button', class: 'primary', onclick: async () => {
          const person = ui.found;
          if (await run(() => store.invite(person), store.mode === 'demo' ? 'Добавлен (демо)' : 'Приглашение отправлено')) {
            ui.found = null; ui.code = ''; render();
          }
        } }, 'Пригласить'))),
    state.family && h('div', { class: 'panel glass' },
      h('b', {}, 'Моя семья'),
      state.family.members.map(m => h('div', { class: 'row between' },
        h('div', { class: 'row' }, avatar(m), h('span', {}, m.uid === uid ? `${m.name} (вы)` : m.name)),
        m.uid !== uid && h('div', { class: 'row' },
          h('button', { class: 'ghost', onclick: () => editEntry({ visibility: 'direct', to: m.uid }) }, 'Написать'),
          state.family.owner === uid && h('button', { class: 'round', ariaLabel: 'Убрать из семьи', onclick: () => confirm(`Убрать «${m.name}» из семьи?`) && run(() => store.removeMember(m.uid)) }, '×')))),
      h('button', { class: 'danger', onclick: () => confirm('Выйти из семьи? Ваши общие записи станут личными.') && run(() => store.leaveFamily()) }, 'Выйти из семьи'))
  ];
}

function profileView() {
  return [
    h('div', { class: 'panel glass center' }, avatar(state.user, true), h('h2', {}, state.user.name), h('small', {}, state.user.email)),
    h('div', { class: 'panel glass' },
      h('b', {}, 'Тема'),
      h('div', { class: 'themes' }, Object.entries(THEMES).map(([id, label]) =>
        h('button', { class: 'theme' + (id === (state.theme || 'onyx') ? ' on' : ''), onclick: () => { applyTheme(id); run(() => store.setTheme(id)); } }, label)))),
    h('div', { class: 'panel glass' },
      h('b', {}, 'Установить на телефон'),
      h('small', {}, 'iPhone: откройте в Safari → «Поделиться» → «На экран Домой».'),
      h('small', {}, 'Android: откройте в Chrome → меню ⋮ → «Установить приложение».')),
    h('button', { class: 'danger glass', onclick: () => run(() => store.signOut()) }, 'Выйти из аккаунта')
  ];
}

function loginView() {
  return h('main', { class: 'login' },
    h('div', { class: 'panel glass center' },
      h('img', { class: 'logo', src: 'icon-192.png', alt: '' }),
      h('h1', {}, 'Calimetki'),
      h('p', {}, 'Календарь и заметки для своих'),
      h('button', { class: 'primary', 'data-vibration-ignore': '', onclick: () => run(() => store.signIn()) },
        store.mode === 'cloud' ? 'Войти через Google' : 'Попробовать (демо)'),
      store.mode === 'demo' && h('small', {}, 'Вход через Google заработает после настройки Firebase (см. README).')));
}

const VIEWS = { calendar: calendarView, notes: notesView, inbox: inboxView, family: familyView, profile: profileView };

let pending;
function render() {
  clearTimeout(pending);
  pending = setTimeout(draw);
}
function draw() {
  if (!store || !state?.ready) return;
  applyTheme(state.theme || localStorage.getItem('calimetki-theme'));
  if (!state.user) { closeLayer(); return root.replaceChildren(loginView()); }
  const focused = document.activeElement?.id;
  const badges = { inbox: unread(), family: state.invites.length };
  const title = TABS.find(t => t[0] === ui.tab)[1];
  root.replaceChildren(...[
    h('main', {},
      h('header', {}, h('h1', {}, title), store.mode === 'demo' && h('span', { class: 'chip glass' }, 'Демо')),
      VIEWS[ui.tab]().flat(2).filter(Boolean)),
    ['calendar', 'notes', 'inbox'].includes(ui.tab) && h('button', { class: 'fab', ariaLabel: 'Создать', onclick: () => editEntry(
      ui.tab === 'calendar' ? { date: ui.day } : ui.tab === 'inbox' ? { visibility: 'direct' } : {}) }, '+'),
    h('nav', { class: 'glass' }, TABS.map(([id, label, path]) =>
      h('button', { class: ui.tab === id ? 'on' : '', onclick: () => { ui.tab = id; render(); scrollTo(0, 0); } },
        icon(path), h('span', {}, label), badges[id] ? h('b', {}, String(badges[id])) : null)))
  ].filter(Boolean));
  if (focused) document.getElementById(focused)?.focus();
}

/* ---------- окно записи ---------- */
function closeLayer() {
  const open = layer.firstChild;
  setTimeout(() => {
    open?.remove();
    if (!layer.firstChild) document.body.classList.remove('locked');
  });
}
function sheet(...content) {
  document.body.classList.add('locked');
  layer.replaceChildren(h('div', { class: 'backdrop' }, h('div', { class: 'sheet glass' }, content)));
}
function zoom(src) {
  const z = h('div', { class: 'zoom', onclick: () => z.remove() }, h('img', { src, alt: '' }));
  document.body.append(z);
}
const photos = images => h('div', { class: 'photos' }, images.filter(safeImage).map(src => h('img', { src, alt: '', onclick: () => zoom(src) })));

function openEntry(e) {
  if (e.owner === state.user.uid) return editEntry(e);
  if (e.to === state.user.uid && !e.read) run(() => store.markRead(e.id));
  sheet(
    h('div', { class: 'row between' }, h('small', {}, `От: ${e.ownerName}`), h('button', { class: 'round', onclick: closeLayer, ariaLabel: 'Закрыть' }, '×')),
    h('h2', {}, e.title || 'Без названия'),
    e.date && h('small', {}, [niceDate(e.date), e.time].filter(Boolean).join(', ')),
    h('p', { class: 'full' }, e.body),
    photos(e.images || []),
    memberName(e.owner) && h('button', { class: 'primary', onclick: () => editEntry({ visibility: 'direct', to: e.owner, title: ('Re: ' + e.title).slice(0, 200) }) }, 'Ответить'));
}

// Уменьшает фото, чтобы оно помещалось в базу.
async function shrink(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    let side = 1280, quality = 0.82, out;
    do {
      const k = Math.min(1, side / Math.max(img.width, img.height));
      const c = h('canvas', { width: Math.round(img.width * k), height: Math.round(img.height * k) });
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      out = c.toDataURL('image/jpeg', quality);
      side *= 0.85; quality = Math.max(0.5, quality - 0.06);
    } while (out.length > 270000);
    return out;
  } catch {
    throw new Error('Не удалось открыть это фото');
  } finally {
    URL.revokeObjectURL(url);
  }
}

function editEntry(source) {
  const e = { title: '', body: '', date: '', time: '', visibility: 'private', to: '', images: [], ...source };
  let images = [...e.images];
  const gallery = h('div', { class: 'photos' });
  const drawPhotos = () => gallery.replaceChildren(...images.filter(safeImage).map(src => h('div', { class: 'thumb' },
    h('img', { src, alt: '', onclick: () => zoom(src) }),
    h('button', { type: 'button', ariaLabel: 'Убрать фото', onclick: () => { images = images.filter(x => x !== src); drawPhotos(); } }, '×'))));
  drawPhotos();

  const title = h('input', { placeholder: 'Название', value: e.title, maxLength: 200 });
  const body = h('textarea', { placeholder: 'Текст…', rows: 5, value: e.body, maxLength: 10000 });
  const date = h('input', { type: 'date', value: e.date });
  const time = h('input', { type: 'time', value: e.time });

  const options = [h('option', { value: 'private' }, 'Только я')];
  if (state.family) options.push(h('option', { value: 'family' }, 'Вся семья'));
  others().forEach(m => options.push(h('option', { value: 'direct:' + m.uid }, `Записка для: ${m.name}`)));
  const audience = h('select', {}, options);
  let wanted = e.visibility === 'direct' ? 'direct:' + (e.to || others()[0]?.uid) : e.visibility;
  audience.value = wanted;
  if (audience.selectedIndex < 0) audience.value = 'private';

  const picker = h('input', { type: 'file', accept: 'image/*', multiple: true, hidden: true, onchange: async () => {
    for (const file of [...picker.files]) {
      if (images.length >= 3) { toast('Можно прикрепить до 3 фото'); break; }
      await run(async () => { images.push(await shrink(file)); drawPhotos(); });
    }
    picker.value = '';
  } });

  const save = h('button', { class: 'primary' }, e.visibility === 'direct' && !e.id ? 'Отправить' : 'Сохранить');
  const submit = async ev => {
    ev.preventDefault();
    if (!title.value.trim() && !body.value.trim() && !images.length) return toast('Напишите что-нибудь');
    const [visibility, to = ''] = audience.value.split(':');
    save.disabled = true;
    const ok = await run(() => store.saveEntry({
      id: e.id, owner: state.user.uid, ownerName: state.user.name,
      title: title.value.trim(), body: body.value.trim(), date: date.value, time: date.value ? time.value : '',
      visibility, to, toName: to ? memberName(to) : '',
      familyId: visibility === 'private' ? '' : state.family.id,
      images, read: visibility === 'direct' && to === e.to ? !!e.read : false,
      updatedAt: Date.now()
    }), visibility === 'direct' && !e.id ? 'Записка отправлена' : 'Сохранено');
    if (ok) { haptic('success'); closeLayer(); } else save.disabled = false;
  };

  sheet(h('form', { onsubmit: submit },
    h('div', { class: 'row between' },
      h('h2', {}, e.id ? 'Изменить' : 'Новая запись'),
      h('button', { type: 'button', class: 'round', onclick: closeLayer, ariaLabel: 'Закрыть' }, '×')),
    title, body,
    h('div', { class: 'two' }, h('label', {}, 'Дата (для календаря)', date), h('label', {}, 'Время', time)),
    h('label', {}, 'Кто увидит', audience),
    gallery,
    h('button', { type: 'button', class: 'ghost', onclick: () => picker.click() }, 'Прикрепить фото'),
    picker,
    save,
    e.id && h('button', { type: 'button', class: 'danger', onclick: async () => {
      if (confirm('Удалить запись?') && await run(() => store.deleteEntry(e.id))) closeLayer();
    } }, 'Удалить')));
}

/* ---------- запуск ---------- */
applyTheme(localStorage.getItem('calimetki-theme'));
createStore((s, error) => {
  state = s;
  if (error) toast(explain(error));
  render();
}).then(s => { store = s; state = s.state; render(); }).catch(e => {
  console.error(e);
  root.replaceChildren(h('main', { class: 'login' }, h('div', { class: 'panel glass center' },
    h('p', {}, 'Не удалось запустить. Проверьте интернет и файл config.js.'),
    h('button', { class: 'primary', onclick: () => location.reload() }, 'Повторить'))));
});
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
