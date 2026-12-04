const api = window.planner;

const HOUR = 64;
const DAY_MIN = 1440;
const SNAP = 1;

const EVENT_COLORS = new Set(['lilac', 'mist', 'pine', 'amber']);
const eventColorKey = (color) => EVENT_COLORS.has(color) ? color : 'lilac';

function selectEventColor(id, color) {
  const select = document.getElementById(id);
  select.value = eventColorKey(color);
  select.closest('.event-color-field').dataset.eventColor = select.value;
}

const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
const CN_DAYS = [
  '初一', '初二', '初三', '初四', '初五', '初六', '初七', '初八', '初九', '初十',
  '十一', '十二', '十三', '十四', '十五', '十六', '十七', '十八', '十九', '二十',
  '廿一', '廿二', '廿三', '廿四', '廿五', '廿六', '廿七', '廿八', '廿九', '三十'
];

const state = {
  events: [],
  settings: { notify: true, leadMinutes: 5, launchAtLogin: false },
  viewDate: startOfDay(new Date()),
  view: 'calendar',
  query: '',
  backgrounds: { selected: null, images: [] }
};

let editing = null;
let drag = null;
let draft = null;
let quick = null;
let mpMonth = new Date();

const $ = (id) => document.getElementById(id);
const el = {
  monthLabel: $('monthLabel'),
  lunarMonth: $('lunarMonth'),
  todayDay: $('todayDay'),
  calHead: $('calHead'),
  calBody: $('calBody'),
  calInner: $('calInner'),
  calendarView: $('calendarView'),
  listView: $('listView'),
  modalBackdrop: $('modalBackdrop'),
  modalTitle: $('modalTitle'),
  evTitle: $('evTitle'),
  evDate: $('evDate'),
  evStart: $('evStart'),
  evEnd: $('evEnd'),
  formError: $('formError'),
  deleteBtn: $('deleteBtn'),
  searchBar: $('searchBar'),
  searchInput: $('searchInput'),
  settingsDialog: $('settingsDialog'),
  toast: $('toast')
};

/* ---------- date helpers ---------- */

function startOfDay(date) {
  const d = new Date(date);
  d.setHours(0, 0, 0, 0);
  return d;
}

function addDays(date, days) {
  const d = new Date(date);
  d.setDate(d.getDate() + days);
  return d;
}

function pad(n) {
  return String(n).padStart(2, '0');
}

function iso(date) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function parseISO(value) {
  const [y, m, d] = String(value).split('-').map(Number);
  return new Date(y, m - 1, d);
}

function weekStart(date) {
  const d = startOfDay(date);
  return addDays(d, -d.getDay());
}

function toMin(time) {
  const [h, m] = String(time || '0:0').split(':').map(Number);
  return h * 60 + m;
}

function toTime(min) {
  const safe = Math.max(0, Math.min(DAY_MIN - 1, Math.round(min)));
  return `${pad(Math.floor(safe / 60))}:${pad(safe % 60)}`;
}

function fmtTime(time) {
  const min = toMin(time);
  return `${Math.floor(min / 60)}:${pad(min % 60)}`;
}

function snap(min, step = SNAP) {
  return Math.round(min / step) * step;
}

const MAGNET = 4;

function snapTime(min) {
  const clamped = clamp(min, 0, DAY_MIN - 1);
  const halfHour = Math.round(clamped / 30) * 30;
  if (Math.abs(clamped - halfHour) <= MAGNET) return halfHour;
  return Math.round(clamped);
}

function snapDuration(start, end) {
  const duration = end - start;
  const nearest = Math.round(duration / 30) * 30;
  if (nearest >= 30 && Math.abs(duration - nearest) <= MAGNET) {
    return Math.min(start + nearest, DAY_MIN - 1);
  }
  return end;
}

function clamp(value, low, high) {
  return Math.max(low, Math.min(high, value));
}

function chineseInfo(date) {
  try {
    const parts = new Intl.DateTimeFormat('zh-CN-u-ca-chinese', {
      month: 'long',
      day: 'numeric'
    }).formatToParts(date);
    let month = '';
    let day = 1;
    for (const part of parts) {
      if (part.type === 'month') month = part.value;
      if (part.type === 'day') day = Number(part.value) || 1;
    }
    return { month, day: CN_DAYS[day - 1] || '' };
  } catch {
    return { month: '', day: '' };
  }
}

/* ---------- persistence ---------- */

function saveState() {
  return api.save({ events: state.events, settings: state.settings }).catch((error) => {
    toast(error.message.includes('另一个程序') ? '检测到另一程序改了日程，请重启 Book 后重试' : '日程未保存，请检查数据目录');
    return false;
  });
}

/* ---------- rendering ---------- */

function render() {
  const start = weekStart(state.viewDate);
  const todayISO = iso(new Date());

  el.todayDay.textContent = new Date().getDate();
  el.monthLabel.textContent = `${state.viewDate.getFullYear()}年${state.viewDate.getMonth() + 1}月`;
  const monthInfo = chineseInfo(state.viewDate);
  el.lunarMonth.textContent = monthInfo.month ? `农历${monthInfo.month}` : '';

  renderHead(start, todayISO);
  renderGrid(start, todayISO);
  renderNowLine();

  if (state.view === 'list') renderList(start);
}

function renderHead(start, todayISO) {
  el.calHead.querySelectorAll('.day-head').forEach((node) => node.remove());

  for (let i = 0; i < 7; i += 1) {
    const date = addDays(start, i);
    const info = chineseInfo(date);
    const node = document.createElement('div');
    node.className = 'day-head' + (iso(date) === todayISO ? ' today' : '');
    node.innerHTML = `
      <div class="weekday">${WEEKDAYS[i]}</div>
      <div class="dnum"><span class="dnum-inner">${date.getDate()}</span></div>
      <div class="dlunar">${info.day}</div>
    `;
    el.calHead.appendChild(node);
  }
}

function renderGrid(start, todayISO) {
  el.calInner.innerHTML = '';

  const gutter = document.createElement('div');
  gutter.className = 'gutter';
  for (let h = 1; h < 24; h += 1) {
    const label = document.createElement('div');
    label.className = 'hour-label';
    label.style.top = `${h * HOUR}px`;
    label.textContent = `${h}:00`;
    gutter.appendChild(label);
  }
  el.calInner.appendChild(gutter);

  for (let i = 0; i < 7; i += 1) {
    const date = addDays(start, i);
    const dateISO = iso(date);
    const col = document.createElement('div');
    col.className = 'day-col';
    col.dataset.date = dateISO;
    col.style.height = `${24 * HOUR}px`;

    const dayEvents = state.events
      .filter((ev) => ev.date === dateISO)
      .sort((a, b) => toMin(a.start) - toMin(b.start));

    for (const item of layoutEvents(dayEvents)) {
      col.appendChild(buildBlock(item, todayISO));
    }

    if (dateISO === todayISO) {
      const line = document.createElement('div');
      line.className = 'nowline';
      line.id = 'nowLine';
      col.appendChild(line);
    }

    el.calInner.appendChild(col);
  }
}

function layoutEvents(list) {
  const sorted = [...list].sort(
    (a, b) => toMin(a.start) - toMin(b.start) || toMin(a.end) - toMin(b.end)
  );
  const clusters = [];
  let current = [];
  let clusterEnd = -1;

  for (const ev of sorted) {
    if (current.length && toMin(ev.start) >= clusterEnd) {
      clusters.push(current);
      current = [];
      clusterEnd = -1;
    }
    current.push(ev);
    clusterEnd = Math.max(clusterEnd, toMin(ev.end));
  }
  if (current.length) clusters.push(current);

  const result = [];
  for (const cluster of clusters) {
    const laneEnds = [];
    const placed = [];
    for (const ev of cluster) {
      const s = toMin(ev.start);
      let lane = laneEnds.findIndex((end) => end <= s);
      if (lane === -1) {
        lane = laneEnds.length;
        laneEnds.push(toMin(ev.end));
      } else {
        laneEnds[lane] = toMin(ev.end);
      }
      placed.push({ ev, lane });
    }
    const count = Math.max(1, laneEnds.length);
    for (const item of placed) {
      result.push({
        ev: item.ev,
        left: (item.lane / count) * 100,
        width: 100 / count,
        count
      });
    }
  }
  return result;
}

function buildBlock(item, todayISO) {
  const { ev, left, width, count } = item;
  const startMin = toMin(ev.start);
  const endMin = toMin(ev.end);
  const height = Math.max(16, ((endMin - startMin) / 60) * HOUR - 2);

  const node = document.createElement('div');
  node.className = 'ev';
  if (height < 46) node.classList.add('inline');
  if (state.query && !String(ev.title).toLowerCase().includes(state.query.toLowerCase())) {
    node.classList.add('dim');
  }
  node.dataset.id = ev.id;
  node.style.top = `${(startMin / 60) * HOUR}px`;
  node.style.height = `${height}px`;
  node.style.left = `calc(${left}% + 1px)`;
  node.style.width = `calc(${width}% - ${count > 1 ? 4 : 3}px)`;
  node.dataset.eventColor = eventColorKey(ev.color);

  const title = document.createElement('div');
  title.className = 'ev-title';
  title.textContent = ev.title || '（无标题）';
  node.appendChild(title);

  const time = document.createElement('div');
  time.className = 'ev-time';
  time.textContent = `${fmtTime(ev.start)} - ${fmtTime(ev.end)}`;
  node.appendChild(time);

  const handle = document.createElement('div');
  handle.className = 'ev-resize';
  node.appendChild(handle);

  return node;
}

function renderNowLine() {
  const line = $('nowLine');
  if (!line) return;
  const now = new Date();
  line.style.top = `${((now.getHours() * 60 + now.getMinutes()) / 60) * HOUR}px`;
}

function renderList(start) {
  el.listView.innerHTML = '';
  let total = 0;

  for (let i = 0; i < 7; i += 1) {
    const date = addDays(start, i);
    const dateISO = iso(date);
    const list = state.events
      .filter((ev) => ev.date === dateISO)
      .filter((ev) => !state.query || String(ev.title).toLowerCase().includes(state.query.toLowerCase()))
      .sort((a, b) => toMin(a.start) - toMin(b.start));
    if (!list.length) continue;

    total += list.length;
    const title = document.createElement('div');
    title.className = 'list-day-title';
    title.textContent = `${WEEKDAYS[i]} · ${date.getMonth() + 1}月${date.getDate()}日`;
    el.listView.appendChild(title);

    for (const ev of list) {
      const row = document.createElement('div');
      row.className = 'list-row';
      row.dataset.id = ev.id;

      const dot = document.createElement('span');
      dot.className = 'list-dot';
      dot.dataset.eventColor = eventColorKey(ev.color);
      row.appendChild(dot);

      const time = document.createElement('span');
      time.className = 'list-time';
      time.textContent = `${fmtTime(ev.start)} - ${fmtTime(ev.end)}`;
      row.appendChild(time);

      const text = document.createElement('span');
      text.className = 'list-title';
      text.textContent = ev.title;
      row.appendChild(text);

      row.addEventListener('click', () => showEventDetail(ev, row.getBoundingClientRect()));
      el.listView.appendChild(row);
    }
  }

  if (!total) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    empty.innerHTML = '<b>这一周还没有安排</b><span>切回日历视图，按住空白处拖出一段时间即可新建</span>';
    el.listView.appendChild(empty);
  }
}

/* ---------- interactions ---------- */

function bindEvents() {
  $('todayBtn').addEventListener('click', () => {
    saveQuick();
    state.viewDate = startOfDay(new Date());
    render();
    scrollToNow();
  });
  $('prevBtn').addEventListener('click', () => shiftWeek(-7));
  $('nextBtn').addEventListener('click', () => shiftWeek(7));

  $('viewSwitch').addEventListener('click', (event) => {
    const btn = event.target.closest('button[data-view]');
    if (!btn) return;
    setView(btn.dataset.view);
  });

  $('weekPill').addEventListener('click', (event) => {
    event.stopPropagation();
    toggleMonthPicker($('weekPill'));
  });
  $('monthRow').addEventListener('click', (event) => {
    event.stopPropagation();
    toggleMonthPicker($('monthRow'));
  });
  $('mpPrev').addEventListener('click', (event) => {
    event.stopPropagation();
    mpMonth = new Date(mpMonth.getFullYear(), mpMonth.getMonth() - 1, 1);
    renderMonthPicker();
  });
  $('mpNext').addEventListener('click', (event) => {
    event.stopPropagation();
    mpMonth = new Date(mpMonth.getFullYear(), mpMonth.getMonth() + 1, 1);
    renderMonthPicker();
  });
  $('addBtn').addEventListener('click', () => {
    const now = new Date();
    const base = state.viewDate.getTime() === startOfDay(now).getTime()
      ? clamp(Math.ceil((now.getHours() * 60 + now.getMinutes()) / 30) * 30, 0, DAY_MIN - 60)
      : 9 * 60;
    openEditor(null, {
      date: iso(state.viewDate),
      start: toTime(base),
      end: toTime(Math.min(base + 60, DAY_MIN - 1)),
      color: 'lilac'
    });
  });
  bindSettings();

  $('searchBtn').addEventListener('click', toggleSearch);
  $('searchClose').addEventListener('click', toggleSearch);
  el.searchInput.addEventListener('input', () => {
    state.query = el.searchInput.value.trim();
    render();
  });

  document.addEventListener('click', (event) => {
    if (!event.target.closest('.qc-remind-wrap')) closeRemindMenu();
    if (!event.target.closest('#detailRemindWrap')) closeDetailRemind();
    if (
      !event.target.closest('#monthPicker') &&
      !event.target.closest('#monthRow') &&
      !event.target.closest('#weekPill')
    ) {
      $('monthPicker').hidden = true;
    }
  });

  el.calInner.addEventListener('pointerdown', onBlockPointerDown);
  el.calInner.addEventListener('pointerdown', onDraftStart);
  window.addEventListener('pointermove', onDragMove);
  window.addEventListener('pointerup', onDragEnd);
  window.addEventListener('pointercancel', onDragEnd);

  $('modalClose').addEventListener('click', closeEditor);
  $('cancelBtn').addEventListener('click', closeEditor);
  $('detailCloseBtn').addEventListener('click', closeEditor);
  $('detailEditBtn').addEventListener('click', () => {
    if (!editing) return;
    const ev = state.events.find((item) => item.id === editing.id);
    if (ev) openEditor(ev);
  });
  $('detailDeleteBtn').addEventListener('click', deleteEditing);
  $('detailRemindBtn').addEventListener('click', (event) => {
    event.stopPropagation();
    const menu = $('detailRemindMenu');
    if (!menu.hidden) {
      closeDetailRemind();
      return;
    }
    const rect = $('detailRemindBtn').getBoundingClientRect();
    menu.classList.toggle('up', rect.bottom + 320 > window.innerHeight);
    menu.hidden = false;
    $('detailRemindBtn').classList.add('open');
  });
  $('detailRemindMenu').addEventListener('click', (event) => {
    const option = event.target.closest('button[data-value]');
    if (!option || !editing) return;
    const ev = state.events.find((item) => item.id === editing.id);
    if (!ev) return;
    const raw = option.dataset.value;
    ev.remind = raw === 'none' ? null : Number(raw);
    editing.remind = ev.remind;
    saveState();
    updateDetailRemindUI(ev.remind);
    closeDetailRemind();
    toast('提醒已更新');
  });
  el.modalBackdrop.addEventListener('click', (event) => {
    if (event.target === el.modalBackdrop) closeEditor();
  });
  $('saveBtn').addEventListener('click', saveEditor);
  $('deleteBtn').addEventListener('click', deleteEditing);

  $('qcClose').addEventListener('click', cancelQuick);
  $('qcSave').addEventListener('click', saveQuick);
  $('qcColor').addEventListener('change', () => {
    if (!quick) return;
    const ev = state.events.find((item) => item.id === quick.id);
    if (!ev) return;
    ev.color = eventColorKey($('qcColor').value);
    selectEventColor('qcColor', ev.color);
    const block = el.calInner.querySelector('.ev[data-id="' + CSS.escape(ev.id) + '"]');
    if (block) block.dataset.eventColor = ev.color;
  });
  $('evColor').addEventListener('change', () => {
    if (!editing) return;
    editing.color = eventColorKey($('evColor').value);
    selectEventColor('evColor', editing.color);
  });
  $('qcTitle').addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      saveQuick();
    }
    event.stopPropagation();
  });
  $('qcTimeLine').addEventListener('click', () => {
    const editor = $('qcTimeEditor');
    editor.hidden = !editor.hidden;
  });
  for (const id of ['qcDate', 'qcStart', 'qcEnd']) {
    $(id).addEventListener('change', onQuickTimeChange);
  }
  $('qcRemindBtn').addEventListener('click', (event) => {
    event.stopPropagation();
    toggleRemindMenu();
  });
  $('qcRemindMenu').addEventListener('click', (event) => {
    const option = event.target.closest('button[data-value]');
    if (!option || !quick) return;
    const ev = state.events.find((item) => item.id === quick.id);
    if (!ev) return;
    const raw = option.dataset.value;
    ev.remind = raw === 'none' ? null : Number(raw);
    updateRemindUI(ev.remind);
    closeRemindMenu();
  });


  document.addEventListener('keydown', (event) => {
    if (el.settingsDialog.open) return;
    const typing = /^(INPUT|TEXTAREA)$/.test(document.activeElement.tagName);
    if (event.key === 'Escape') {
      if (!$('qcRemindMenu').hidden) {
        closeRemindMenu();
        return;
      }
      if (!$('detailRemindMenu').hidden) {
        closeDetailRemind();
        return;
      }
      if (!$('monthPicker').hidden) {
        $('monthPicker').hidden = true;
        return;
      }
      if (quick) {
        cancelQuick();
        return;
      }
      if (!el.modalBackdrop.hidden) closeEditor();
      if (!el.searchBar.hidden) toggleSearch();
      return;
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'n') {
      event.preventDefault();
      const now = new Date();
      const d = iso(now);
      openEditor(null, { date: d, start: '09:00', end: '10:00', color: 'lilac' });
      return;
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f') {
      event.preventDefault();
      if (el.searchBar.hidden) toggleSearch();
      el.searchInput.focus();
      return;
    }
    if (typing || !el.modalBackdrop.hidden) return;
    if (event.key === 'ArrowLeft') shiftWeek(-7);
    if (event.key === 'ArrowRight') shiftWeek(7);
  });
}

function shiftWeek(days) {
  saveQuick();
  state.viewDate = addDays(state.viewDate, days);
  render();
}

function setView(view) {
  saveQuick();
  state.view = view;
  el.calendarView.hidden = view !== 'calendar';
  el.listView.hidden = view !== 'list';
  $('viewSwitch').querySelectorAll('button').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.view === view);
  });
  render();
}

function toggleSearch() {
  const show = el.searchBar.hidden;
  el.searchBar.hidden = !show;
  if (show) {
    el.searchInput.focus();
  } else {
    el.searchInput.value = '';
    state.query = '';
    render();
  }
}

function bindSettings() {
  const dialog = el.settingsDialog;
  $('menuBtn').addEventListener('click', () => {
    $('setNotify').checked = !!state.settings.notify;
    $('setLead').value = state.settings.leadMinutes;
    $('backgroundError').hidden = true;
    dialog.showModal();
  });
  $('closeSettings').addEventListener('click', () => dialog.close());
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) dialog.close();
  });

  $('pickBackground').addEventListener('click', () => updateBackground(() => api.pickBackground()));
  $('restoreBackground').addEventListener('click', () => updateBackground(() => api.selectBackground(null)));
  $('backgroundHistory').addEventListener('click', (event) => {
    const button = event.target.closest('[data-background-id]');
    if (button && button.dataset.backgroundId !== state.backgrounds.selected) {
      updateBackground(() => api.selectBackground(button.dataset.backgroundId));
    }
  });

  $('setNotify').addEventListener('change', (event) => {
    state.settings.notify = event.target.checked;
    api.save({ settings: state.settings });
  });
  $('setLead').addEventListener('change', (event) => {
    state.settings.leadMinutes = clamp(Math.round(Number(event.target.value) || 0), 0, 120);
    event.target.value = state.settings.leadMinutes;
    api.save({ settings: state.settings });
  });
}

async function updateBackground(action) {
  const pick = $('pickBackground');
  const restore = $('restoreBackground');
  const history = $('backgroundHistory');
  const error = $('backgroundError');
  if (pick.disabled) return;
  const focusedId = document.activeElement?.dataset.backgroundId;
  pick.disabled = true;
  restore.disabled = true;
  history.inert = true;
  error.textContent = '';
  error.hidden = true;
  try {
    const result = await action();
    if (result) {
      state.backgrounds = result;
      renderBackground();
    }
  } catch (err) {
    const message = err.message.split('Error: ').pop();
    error.textContent = /^[\u3400-\u9fff]/.test(message) ? message :
      '背景更新失败，请确认图片可读取后重试。';
    error.hidden = false;
  } finally {
    history.inert = false;
    pick.disabled = false;
    restore.disabled = !state.backgrounds.selected;
    if (focusedId && el.settingsDialog.open) {
      history.querySelector('[data-background-id="' + focusedId + '"]')?.focus();
    }
  }
}

function renderBackground() {
  const { selected, images } = state.backgrounds;
  const current = images.find((image) => image.id === selected);
  const wallpaper = $('wallpaper');
  wallpaper.hidden = !current;
  if (current) wallpaper.style.setProperty('--wallpaper-image', 'url(' + JSON.stringify(current.src) + ')');
  const preview = $('currentBackground');
  preview.hidden = !current;
  if (current) preview.src = current.src;
  else preview.removeAttribute('src');
  $('backgroundName').textContent = current?.name || '浅紫渐变';
  $('backgroundName').title = $('backgroundName').textContent;
  $('restoreBackground').disabled = !current;
  $('backgroundGallery').hidden = !images.length;
  $('backgroundHistory').replaceChildren(...images.map((image) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'settings-thumbnail';
    button.dataset.backgroundId = image.id;
    button.title = image.name;
    button.setAttribute('aria-label', image.name);
    button.setAttribute('aria-pressed', String(image.id === selected));
    const preview = document.createElement('img');
    preview.alt = '';
    preview.src = image.src;
    const label = document.createElement('span');
    label.textContent = image.name;
    button.append(preview, label);
    return button;
  }));
}

function toggleMonthPicker(anchorEl) {
  const picker = $('monthPicker');
  if (!picker.hidden) {
    picker.hidden = true;
    return;
  }
  saveQuick();
  mpMonth = new Date(state.viewDate.getFullYear(), state.viewDate.getMonth(), 1);
  renderMonthPicker();
  picker.hidden = false;

  const anchor = (anchorEl || $('monthRow')).getBoundingClientRect();
  const width = picker.offsetWidth;
  const height = picker.offsetHeight;
  let left = Math.min(anchor.left, window.innerWidth - width - 16);
  left = Math.max(12, left);
  let top = anchor.bottom + 10;
  if (top + height > window.innerHeight - 12) {
    top = Math.max(70, anchor.top - height - 10);
  }
  picker.style.left = `${left}px`;
  picker.style.top = `${top}px`;
}

function renderMonthPicker() {
  const year = mpMonth.getFullYear();
  const month = mpMonth.getMonth();
  $('mpTitle').textContent = `${year}年${month + 1}月`;

  const grid = $('mpGrid');
  grid.innerHTML = '';
  const firstDay = new Date(year, month, 1);
  const start = addDays(firstDay, -firstDay.getDay());
  const todayISO = iso(new Date());
  const viewISO = iso(state.viewDate);

  for (let i = 0; i < 42; i += 1) {
    const date = addDays(start, i);
    const cell = document.createElement('button');
    cell.type = 'button';
    cell.className = 'mp-cell';
    cell.textContent = date.getDate();
    if (date.getMonth() !== month) cell.classList.add('outside');
    if (iso(date) === viewISO) cell.classList.add('view');
    if (iso(date) === todayISO) cell.classList.add('today');
    cell.addEventListener('click', () => {
      state.viewDate = startOfDay(date);
      $('monthPicker').hidden = true;
      render();
    });
    grid.appendChild(cell);
  }
}

function scrollToNow() {
  const now = new Date();
  scrollToMinute(now.getHours() * 60 + now.getMinutes() - 120);
}

function scrollToMinute(min) {
  el.calBody.scrollTop = clamp((min / 60) * HOUR, 0, 24 * HOUR - el.calBody.clientHeight);
}

/* ---------- drag & resize ---------- */

function onBlockPointerDown(event) {
  if (event.target.closest('.ev-title-input')) return;
  const block = event.target.closest('.ev');
  if (!block || event.button !== 0) return;
  const ev = state.events.find((item) => item.id === block.dataset.id);
  if (!ev) return;
  event.preventDefault();

  const col = block.closest('.day-col');
  drag = {
    ev,
    block,
    mode: event.target.classList.contains('ev-resize') ? 'resize' : 'move',
    x0: event.clientX,
    y0: event.clientY,
    startMin: toMin(ev.start),
    endMin: toMin(ev.end),
    date: ev.date,
    colWidth: col.getBoundingClientRect().width,
    moved: false
  };
  try {
    block.setPointerCapture(event.pointerId);
  } catch {
    // Synthetic pointer events (and some remote sessions) have no capture target.
  }
}

function onDragMove(event) {
  if (draft) {
    moveDraft(event);
    return;
  }
  if (!drag) return;
  const dx = event.clientX - drag.x0;
  const dy = event.clientY - drag.y0;
  if (!drag.moved && Math.hypot(dx, dy) < 4) return;
  drag.moved = true;
  drag.block.classList.add('dragging');

  const delta = Math.round((dy / HOUR) * 60);

  if (drag.mode === 'resize') {
    let end = clamp(drag.endMin + delta, drag.startMin + 1, DAY_MIN - 1);
    end = snapDuration(drag.startMin, snapTime(end));
    if (end <= drag.startMin) end = drag.startMin + 1;
    drag.ev.end = toTime(end);
    const height = Math.max(16, ((end - drag.startMin) / 60) * HOUR - 2);
    drag.block.style.height = `${height}px`;
    drag.block.classList.toggle('inline', height < 46);
    drag.block.querySelector('.ev-time').textContent =
      `${fmtTime(drag.ev.start)} - ${fmtTime(drag.ev.end)}`;
    return;
  }

  const duration = drag.endMin - drag.startMin;
  const start = clamp(snapTime(drag.startMin + delta), 0, DAY_MIN - duration - 1);
  drag.ev.start = toTime(start);
  drag.ev.end = toTime(start + duration);
  drag.block.style.top = `${(start / 60) * HOUR}px`;
  drag.block.querySelector('.ev-time').textContent =
    `${fmtTime(drag.ev.start)} - ${fmtTime(drag.ev.end)}`;

  const week = weekStart(state.viewDate);
  const dayShift = Math.round(dx / drag.colWidth);
  const target = addDays(parseISO(drag.date), dayShift);
  const offset = Math.round((target - week) / 86400000);
  if (offset >= 0 && offset < 7) {
    const targetCol = el.calInner.querySelectorAll('.day-col')[offset];
    if (targetCol && drag.block.parentElement !== targetCol) {
      targetCol.appendChild(drag.block);
    }
    drag.ev.date = iso(target);
  }
}

function onDragEnd() {
  if (draft) {
    finishDraft();
    return;
  }
  if (!drag) return;
  const moved = drag.moved;
  const block = drag.block;
  drag = null;
  if (moved) {
    saveState();
    render();
    if (quick) {
      const current = state.events.find((item) => item.id === quick.id);
      if (current) {
        $('qcTimeText').textContent = quickTimeText(current);
        positionQuick(current.id);
      }
    }
    toast('时间已更新');
  } else {
    const ev = state.events.find((item) => item.id === block.dataset.id);
    if (ev) showEventDetail(ev, block.getBoundingClientRect());
  }
}

/* ---------- drag on empty space to create ---------- */

function minuteAt(column, clientY) {
  const rect = column.getBoundingClientRect();
  return clamp(snapTime(((clientY - rect.top) / HOUR) * 60), 0, DAY_MIN);
}

function onDraftStart(event) {
  if (event.button !== 0) return;
  if (document.activeElement && document.activeElement.classList.contains('ev-title-input')) {
    document.activeElement.blur();
    return;
  }
  if (event.target.closest('.ev')) return;
  const col = event.target.closest('.day-col');
  if (!col) return;

  const start = Math.min(minuteAt(col, event.clientY), DAY_MIN - 1);
  draft = {
    col,
    date: col.dataset.date,
    anchor: start,
    startMin: start,
    endMin: Math.min(start + 1, DAY_MIN),
    x0: event.clientX,
    y0: event.clientY,
    moved: false,
    ghost: null
  };
}

function moveDraft(event) {
  if (!draft.moved && Math.hypot(event.clientX - draft.x0, event.clientY - draft.y0) < 4) {
    return;
  }
  draft.moved = true;

  const current = minuteAt(draft.col, event.clientY);
  let start = Math.min(draft.anchor, current);
  let end = Math.max(draft.anchor, current);
  if (end - start < 1) {
    if (current <= draft.anchor) start = Math.max(0, end - 1);
    else end = Math.min(DAY_MIN, start + 1);
  }
  end = snapDuration(start, end);
  draft.startMin = start;
  draft.endMin = end;

  if (!draft.ghost) {
    draft.ghost = document.createElement('div');
    draft.ghost.className = 'draft';
    draft.col.appendChild(draft.ghost);
  }

  const height = Math.max(8, ((end - start) / 60) * HOUR);
  draft.ghost.style.top = `${(start / 60) * HOUR}px`;
  draft.ghost.style.height = `${height}px`;
  draft.ghost.textContent = `${fmtTime(toTime(start))} - ${fmtTime(toTime(end))}`;
}

function finishDraft() {
  const current = draft;
  draft = null;
  if (current.ghost) current.ghost.remove();
  if (!current.moved || current.endMin - current.startMin < SNAP) return;

  const ev = {
    id: crypto.randomUUID(),
    title: '',
    date: current.date,
    start: toTime(current.startMin),
    end: toTime(current.endMin),
    note: '',
    color: 'lilac',
    remind: clamp(Number(state.settings.leadMinutes) || 0, 0, 120)
  };
  state.events.push(ev);
  render();
  openQuickCreate(ev.id);
}

function quickTimeText(ev) {
  const date = parseISO(ev.date);
  const weekday = `星期${'日一二三四五六'[date.getDay()]}`;
  return `${date.getMonth() + 1}月${date.getDate()}日 (${weekday})  ${fmtTime(ev.start)} - ${fmtTime(ev.end)}`;
}

function positionQuick(id) {
  const block = el.calInner.querySelector(`.ev[data-id="${id}"]`);
  if (!block) return;
  const panel = $('quickCreate');
  const rect = block.getBoundingClientRect();
  const width = panel.offsetWidth;
  const height = panel.offsetHeight;
  let left = rect.left - width - 14;
  if (left < 12) left = rect.right + 14;
  if (left + width > window.innerWidth - 12) {
    left = Math.max(12, window.innerWidth - width - 12);
  }
  let top = Math.min(rect.top, window.innerHeight - height - 12);
  top = Math.max(70, top);
  panel.style.left = `${left}px`;
  panel.style.top = `${top}px`;
}

function openQuickCreate(id) {
  const ev = state.events.find((item) => item.id === id);
  if (!ev) return;
  quick = { id };
  $('qcTitle').value = ev.title || '';
  selectEventColor('qcColor', ev.color);
  $('qcTimeText').textContent = quickTimeText(ev);
  $('qcDate').value = ev.date;
  $('qcStart').value = ev.start;
  $('qcEnd').value = ev.end;
  $('qcTimeEditor').hidden = true;

  const remindValue = ev.remind === undefined ? state.settings.leadMinutes : ev.remind;
  updateRemindUI(remindValue);
  closeRemindMenu();

  $('quickCreate').hidden = false;
  positionQuick(id);
  requestAnimationFrame(() => $('qcTitle').focus());
}

function onQuickTimeChange() {
  if (!quick) return;
  const ev = state.events.find((item) => item.id === quick.id);
  if (!ev) return;

  const date = $('qcDate').value || ev.date;
  const start = $('qcStart').value || ev.start;
  let end = $('qcEnd').value || ev.end;
  if (toMin(end) <= toMin(start)) {
    end = toTime(Math.min(toMin(start) + 30, DAY_MIN - 1));
    $('qcEnd').value = end;
  }
  ev.date = date;
  ev.start = start;
  ev.end = end;
  $('qcTimeText').textContent = quickTimeText(ev);
  render();
  positionQuick(ev.id);
}

function remindText(value) {
  if (value === null) return '不提醒';
  const minutes = Number(value);
  if (minutes === 0) return '活动开始时';
  if (minutes === 60) return '1 小时前';
  if (minutes === 1440) return '1 天前';
  return `${minutes} 分钟前`;
}

function updateRemindUI(value) {
  $('qcRemindLabel').textContent = remindText(value);
  $('qcRemindMenu').querySelectorAll('button[data-value]').forEach((button) => {
    const match = value === null ? button.dataset.value === 'none' : button.dataset.value === String(value);
    button.classList.toggle('selected', match);
  });
}

function toggleRemindMenu() {
  const menu = $('qcRemindMenu');
  if (menu.hidden) {
    menu.hidden = false;
    $('qcRemindBtn').classList.add('open');
  } else {
    closeRemindMenu();
  }
}

function closeRemindMenu() {
  $('qcRemindMenu').hidden = true;
  $('qcRemindBtn').classList.remove('open');
}

function closeDetailRemind() {
  $('detailRemindMenu').hidden = true;
  $('detailRemindBtn').classList.remove('open');
}

function updateDetailRemindUI(value) {
  $('detailRemind').textContent = remindText(value);
  $('detailRemindMenu').querySelectorAll('button[data-value]').forEach((button) => {
    const match =
      value === null ? button.dataset.value === 'none' : button.dataset.value === String(value);
    button.classList.toggle('selected', match);
  });
}

function saveQuick() {
  if (!quick) return;
  const ev = state.events.find((item) => item.id === quick.id);
  const id = quick.id;
  quick = null;
  $('quickCreate').hidden = true;
  closeRemindMenu();
  if (!ev) return;

  ev.title = $('qcTitle').value.trim() || '（无标题）';
  const block = el.calInner.querySelector(`.ev[data-id="${id}"]`);
  const title = block ? block.querySelector('.ev-title') : null;
  if (title) title.textContent = ev.title;
  saveState();
  toast('已添加');
}

function cancelQuick() {
  if (!quick) return;
  const id = quick.id;
  quick = null;
  $('quickCreate').hidden = true;
  closeRemindMenu();
  state.events = state.events.filter((item) => item.id !== id);
  render();
  toast('已取消');
}

/* ---------- editor ---------- */

function showEventDetail(ev, anchor) {
  if (!ev) return;
  editing = {
    id: ev.id,
    title: ev.title,
    date: ev.date,
    start: ev.start,
    end: ev.end,
    note: ev.note || '',
    remind: ev.remind,
    color: ev.color
  };
  const date = parseISO(ev.date);
  const weekday = `星期${'日一二三四五六'[date.getDay()]}`;
  $('detailTitle').textContent = ev.title || '（无标题）';
  const dot = document.querySelector('.detail-dot');
  if (dot) dot.dataset.eventColor = eventColorKey(ev.color);
  $('detailTime').textContent = `${date.getMonth() + 1}月${date.getDate()}日（${weekday}）· ${fmtTime(
    ev.start
  )} - ${fmtTime(ev.end)}`;
  const remindValue = ev.remind === undefined ? state.settings.leadMinutes : ev.remind;
  updateDetailRemindUI(remindValue);
  closeDetailRemind();
  $('eventDetail').hidden = false;
  $('eventEdit').hidden = true;
  el.modalBackdrop.hidden = false;
  el.modalBackdrop.classList.add('detail-mode');

  const card = document.querySelector('.modal');
  card.style.visibility = 'hidden';
  card.style.position = 'fixed';
  card.style.left = '0px';
  card.style.top = '0px';
  requestAnimationFrame(() => {
    const width = card.offsetWidth;
    const height = card.offsetHeight;
    let left;
    let top;
    if (anchor) {
      left = anchor.left - width - 14;
      if (left < 12) left = anchor.right + 14;
      if (left + width > window.innerWidth - 12) {
        left = Math.max(12, window.innerWidth - width - 12);
      }
      top = Math.min(anchor.top - 10, window.innerHeight - height - 12);
      top = Math.max(70, top);
    } else {
      left = (window.innerWidth - width) / 2;
      top = (window.innerHeight - height) / 2;
    }
    card.style.left = `${left}px`;
    card.style.top = `${top}px`;
    card.style.visibility = '';
  });
}

function openEditor(ev, defaults) {
  if (quick) saveQuick();
  const base = ev || defaults;
  if (!base) return;
  el.modalBackdrop.classList.remove('detail-mode');
  closeDetailRemind();
  const card = document.querySelector('.modal');
  card.style.position = '';
  card.style.left = '';
  card.style.top = '';
  card.style.visibility = '';
  $('eventDetail').hidden = true;
  $('eventEdit').hidden = false;
  editing = {
    id: ev ? ev.id : null,
    title: ev ? ev.title : '',
    date: base.date,
    start: base.start,
    end: base.end,
    note: ev ? ev.note || '' : '',
    remind: ev ? ev.remind : undefined,
    color: ev ? ev.color : base.color || 'lilac'
  };

  el.modalTitle.textContent = ev ? '编辑日程' : '新建日程';
  el.evTitle.value = editing.title;
  el.evDate.value = editing.date;
  el.evStart.value = editing.start;
  el.evEnd.value = editing.end;
  selectEventColor('evColor', editing.color);
  el.formError.hidden = true;
  el.deleteBtn.style.visibility = ev ? 'visible' : 'hidden';

  el.modalBackdrop.hidden = false;
  setTimeout(() => el.evTitle.focus(), 0);
}

function closeEditor() {
  el.modalBackdrop.hidden = true;
  el.modalBackdrop.classList.remove('detail-mode');
  closeDetailRemind();
  const card = document.querySelector('.modal');
  card.style.position = '';
  card.style.left = '';
  card.style.top = '';
  card.style.visibility = '';
  $('eventDetail').hidden = true;
  $('eventEdit').hidden = false;
  editing = null;
}

function saveEditor() {
  if (!editing) return;
  const title = el.evTitle.value.trim();
  if (!title) {
    showFormError('请填写标题');
    return;
  }
  if (!el.evDate.value) {
    showFormError('请选择日期');
    return;
  }
  const start = el.evStart.value;
  const end = el.evEnd.value;
  if (!start || !end) {
    showFormError('请填写开始和结束时间');
    return;
  }
  if (toMin(end) <= toMin(start)) {
    showFormError('结束时间需要晚于开始时间');
    return;
  }

  const original = editing.id ? state.events.find((event) => event.id === editing.id) : null;
  const payload = {
    ...original,
    id: editing.id || crypto.randomUUID(),
    title,
    date: el.evDate.value,
    start,
    end,
    note: editing.note,
    remind: editing.remind,
    color: editing.color
  };

  const isEdit = !!editing.id;
  if (editing.id) {
    const index = state.events.findIndex((item) => item.id === editing.id);
    if (index >= 0) state.events[index] = payload;
  } else {
    state.events.push(payload);
  }

  saveState();
  closeEditor();
  state.viewDate = startOfDay(parseISO(payload.date));
  render();
  toast(isEdit ? '已保存' : '已添加');
}

function deleteEditing() {
  if (!editing || !editing.id) return;
  state.events = state.events.filter((item) => item.id !== editing.id);
  saveState();
  closeEditor();
  render();
  toast('已删除');
}

function showFormError(message) {
  el.formError.textContent = message;
  el.formError.hidden = false;
}

/* ---------- misc ---------- */

let toastTimer = null;
function toast(message) {
  el.toast.textContent = message;
  el.toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.toast.hidden = true;
  }, 1800);
}

async function init() {
  const applyTheme = (value) => {
    document.body.dataset.theme = value === 'dusk' ? 'dusk' : 'day';
    document.body.removeAttribute('data-theme-pending');
  };
  api.onTheme(applyTheme);
  const data = await api.load();
  applyTheme(data.theme);
  state.events = Array.isArray(data.events) ? data.events : [];
  state.settings = Object.assign(
    { notify: true, leadMinutes: 5, launchAtLogin: false },
    data.settings || {}
  );
  state.backgrounds = data.backgrounds || state.backgrounds;
  state.viewDate = startOfDay(new Date());

  bindEvents();
  setView('calendar');
  scrollToMinute(7 * 60 + 20);
  setInterval(() => renderNowLine(), 30000);

  api.onOpenDay((date) => {
    state.viewDate = startOfDay(parseISO(date));
    setView('calendar');
    render();
    scrollToNow();
  });

  renderBackground();
  api.ready();

  if (!state.events.length) {
    setTimeout(() => toast('按住空白处拖出一段时间，松手即可创建'), 600);
  }
}

init().catch(() => { document.body.removeAttribute('data-theme-pending'); toast('日程加载失败，未写入任何更改。请检查原日程的数据目录。'); });
