const el = id => document.getElementById(id);
const routes = ['accounts', 'compose', 'queue', 'results'];
const stateNames = {
  queued: 'Menunggu', running: 'Berjalan', tracking: 'Melanjutkan',
  done: 'Selesai', failed: 'Gagal', interrupted: 'Terputus',
};
const liveStates = new Set(['queued', 'running', 'tracking']);
const connectionNames = {
  demo: 'Simulasi', unset: 'Belum diatur', reachable: 'Terhubung',
  offline: 'Tidak terjangkau', 'model-missing': 'Model belum terlihat',
};
const names = new Map([['relay', 'Muse OpenCode'], ['bridge', 'Muse Bridge'], ['ray', 'Ray']]);
const embedded = document.documentElement.hasAttribute('data-mini-app');
const telegram = embedded ? window.Telegram?.WebApp : null;

let services = [];
let tasks = [];
let summary = [];
let servicesReady = false;
let locked = false;
let submitting = false;
let queueSignature = '';
let pollTimer;

function node(tag, text = '', className = '') {
  const element = document.createElement(tag);
  element.textContent = text;
  if (className) element.className = className;
  return element;
}

function setFeedback(message, error = false) {
  if (locked) return;
  el('feedback').textContent = message;
  el('feedback').classList.toggle('problem', error);
}

function lockPanel(message) {
  if (locked) return;
  locked = true;
  clearTimeout(pollTimer);
  if (el('detail').open) el('detail').close();
  document.querySelector('.navigation').hidden = true;
  for (const route of routes) el(route).hidden = true;
  el('feedback').textContent = message;
  el('feedback').classList.add('problem');
  el('mode').textContent = 'Akses dibatasi';
}

async function api(path, body) {
  const headers = {};
  if (embedded) headers.Authorization = 'tma ' + telegram.initData;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await fetch(path, {
    headers, credentials: embedded ? 'omit' : 'same-origin',
    method: body === undefined ? 'GET' : 'POST', body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await response.json();
  if (embedded && [401, 403].includes(response.status)) lockPanel(data.error);
  if (!response.ok) throw new Error(data.error ?? 'Permintaan gagal.');
  return data;
}

function showRoute() {
  if (locked) return;
  const hash = location.hash.slice(1);
  const current = routes.includes(hash) ? hash : 'accounts';
  for (const route of routes) {
    const active = route === current;
    el(route).hidden = !active;
    const tab = document.querySelector('[data-route="' + route + '"]');
    if (active) tab.setAttribute('aria-current', 'page');
    else tab.removeAttribute('aria-current');
  }
}

function initials(name) {
  return name.split(/\s+/u).slice(-2).map(word => [...word][0]).join('').toUpperCase();
}

function selectedTargets() {
  return [...el('targets').querySelectorAll('input:checked:enabled')].map(input => input.value);
}

function selectionChanged() {
  const count = selectedTargets().length;
  el('submit').disabled = submitting || count === 0 || count > 3;
  el('selection-note').textContent = count > 3 ? 'Pilih maksimal 3 tujuan per pengiriman.'
    : count ? count + ' tujuan dipilih. Setiap tujuan menerima tugas sendiri.' : 'Pilih maksimal 3 tujuan per pengiriman.';
}

function composeFor(id) {
  for (const input of el('targets').querySelectorAll('input')) {
    input.checked = !input.disabled && input.value === id;
  }
  selectionChanged();
  location.hash = 'compose';
  showRoute();
  window.scrollTo(0, 0);
}

function makeServiceCard(item) {
  const card = node('article', '', 'account');
  const header = node('div', '', 'account-head');
  const tone = ['offline', 'model-missing'].includes(item.status) ? ' problem'
    : item.status === 'reachable' ? ' positive' : '';
  header.append(
    node('span', initials(item.name), 'avatar'),
    node('h2', item.name),
    node('span', connectionNames[item.status] ?? item.status, 'badge' + tone),
  );
  const action = node('button', 'Buat tugas', 'secondary');
  action.type = 'button';
  action.disabled = !item.available;
  action.addEventListener('click', () => composeFor(item.id));
  card.append(header, node('p', item.detail), action);
  return card;
}

function renderServices() {
  const accounts = services.filter(item => item.kind === 'account');
  const system = services.filter(item => item.kind !== 'account');
  el('accounts-count').textContent = accounts.length;
  el('accounts-grid').replaceChildren(...(accounts.length
    ? accounts.map(makeServiceCard)
    : [node('p', 'Belum ada akun Muse yang dikonfigurasi.', 'empty')]));
  el('connectors-grid').replaceChildren(...system.map(makeServiceCard));
  const picked = new Set(selectedTargets());

  const choices = [...accounts, ...system].map(item => {
    const block = node('label', '', 'target');
    const input = node('input');
    const label = node('span', item.name);
    const subtitle = node('small', item.detail);
    input.type = 'checkbox';
    input.value = item.id;
    input.disabled = !item.available;
    input.checked = !input.disabled && picked.has(item.id);
    input.addEventListener('change', selectionChanged);
    label.append(subtitle);
    block.append(input, label);
    return block;
  });
  el('targets').replaceChildren(...choices);
  selectionChanged();
}

async function refreshServices() {
  el('refresh').disabled = true;
  try {
    const data = await api('/api/services');
    if (locked) return;
    services = data.services;
    servicesReady = true;
    for (const service of services) names.set(service.id, service.name);
    el('mode').textContent = data.demo ? 'Mode demo' : 'Mode live';
    el('mode').classList.toggle('positive', !data.demo);
    renderServices();
    renderQueue();
  } catch (error) {
    setFeedback(error.message, true);
  } finally {
    el('refresh').disabled = false;
  }
}

function updateFilters() {
  const options = new Set([
    ...services.map(item => item.id),
    ...tasks.map(item => item.engine),
  ]);
  for (const kind of ['queue', 'results']) {
    const select = el(kind + '-filter');
    const previous = select.value;
    select.replaceChildren(new Option('Semua tujuan', ''),
      ...[...options].map(id => new Option(names.get(id) ?? id, id)));
    select.value = options.has(previous) ? previous : '';
  }
}

function taskButton(task) {
  const button = node('button', '', 'task');
  button.type = 'button';
  button.dataset.id = task.id;
  const line = node('div', '', 'task-head');
  const tone = task.state === 'done' ? ' positive'
    : ['failed', 'interrupted'].includes(task.state) ? ' problem' : '';
  line.append(node('strong', names.get(task.engine) ?? task.engine), node('span', stateNames[task.state], 'badge' + tone));
  button.append(line, node('p', task.preview));
  button.addEventListener('click', () => showTask(task.id, true).catch(error => setFeedback(error.message, true)));
  return button;
}

function renderTaskList(view, active) {
  const list = el(view + '-list');
  const filter = el(view + '-filter').value;
  const filtered = tasks.filter(task => liveStates.has(task.state) === active && (!filter || task.engine === filter));
  const focused = document.activeElement?.dataset?.id;
  const buttons = filtered.map(taskButton);
  const empty = active ? 'Belum ada tugas yang aktif.' : 'Belum ada hasil tugas.';
  list.replaceChildren(...(buttons.length ? buttons : [node('p', empty, 'empty')]));
  if (focused) buttons.find(button => button.dataset.id === focused)?.focus();
}

function renderQueue() {
  const totals = new Map(summary.map(row => [row.state, row.total]));
  const active = [...liveStates].reduce((count, state) => count + (totals.get(state) ?? 0), 0);
  el('running-count').textContent = (totals.get('running') ?? 0) + (totals.get('tracking') ?? 0);
  el('done-count').textContent = totals.get('done') ?? 0;
  el('nav-count').hidden = !active;
  el('nav-count').textContent = active;
  updateFilters();
  renderTaskList('queue', true);
  renderTaskList('results', false);
}

async function showTask(id, open = false) {
  const task = await api('/api/tasks/' + id);
  if (locked || (!open && (!el('detail').open || el('detail').dataset.task !== id))) return;
  el('detail').dataset.task = id;
  el('detail-title').textContent = names.get(task.engine) ?? task.engine;
  el('detail-state').textContent = stateNames[task.state] + ' · ' + new Date(task.created).toLocaleString();
  el('detail-prompt').textContent = task.prompt;
  el('detail-result').textContent = task.result ?? 'Hasil belum tersedia.';
  if (open && !el('detail').open) el('detail').showModal();
}

async function refreshQueue() {
  const data = await api('/api/tasks');
  if (locked) return;
  const signature = JSON.stringify(data);
  if (signature === queueSignature) return;
  queueSignature = signature;
  tasks = data.tasks;
  summary = data.summary;
  renderQueue();
  if (el('detail').open) await showTask(el('detail').dataset.task);
}

function queueNextPoll() {
  clearTimeout(pollTimer);
  if (locked || document.hidden) return;
  const active = tasks.some(task => liveStates.has(task.state));
  pollTimer = setTimeout(watch, active ? 2500 : 9000);
}

async function watch() {
  try {
    await refreshQueue();
  } catch (error) {
    setFeedback('Antrean: ' + error.message, true);
  }
  queueNextPoll();
}

el('refresh').addEventListener('click', refreshServices);
el('queue-filter').addEventListener('change', () => renderTaskList('queue', true));
el('results-filter').addEventListener('change', () => renderTaskList('results', false));
el('dispatch').addEventListener('submit', async event => {
  event.preventDefault();
  if (locked || !servicesReady || submitting) return;
  const targets = selectedTargets();
  if (!targets.length || targets.length > 3) return;
  submitting = true;
  selectionChanged();
  try {
    await api('/api/tasks', { prompt: el('prompt').value, engines: targets });
    if (locked) return;
    el('prompt').value = '';
    el('queue-filter').value = '';
    location.hash = 'queue';
    showRoute();
    window.scrollTo(0, 0);
    setFeedback(targets.length + ' tugas masuk antrean.');
    await watch();
  } catch (error) {
    setFeedback(error.message, true);
  } finally {
    submitting = false;
    selectionChanged();
  }
});

window.addEventListener('hashchange', showRoute);
document.addEventListener('visibilitychange', () => {
  clearTimeout(pollTimer);
  if (!locked && !document.hidden && servicesReady) void watch();
});

if (embedded && !telegram?.initData) {
  lockPanel('Buka panel dari tombol Buka Panel di chat bot Telegram.');
} else {
  telegram?.ready();
  telegram?.expand();
  showRoute();
  void refreshServices().then(() => { if (!locked) void watch(); });
}
