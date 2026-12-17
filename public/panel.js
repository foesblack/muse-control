const el = id => document.getElementById(id);
const states = {
  queued: 'Menunggu', running: 'Berjalan', tracking: 'Melanjutkan', done: 'Selesai',
  failed: 'Gagal', interrupted: 'Terputus',
};
const connections = {
  demo: 'Simulasi', unset: 'Belum diatur', reachable: 'Terhubung', offline: 'Tidak terjangkau',
  'model-missing': 'Model belum terlihat',
};
const names = { relay: 'Muse OpenCode', bridge: 'Muse Bridge', ray: 'Ray' };
let queueSignature = '';
const embedded = document.documentElement.hasAttribute('data-mini-app');
const telegram = embedded ? window.Telegram?.WebApp : null;
let accessDenied = false;

function node(tag, text, className) {
  const element = document.createElement(tag);
  element.textContent = text;
  if (className) element.className = className;
  return element;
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
  if (embedded && [401, 403].includes(response.status)) {
    lockPanel(data.error);
  }
  if (!response.ok) throw new Error(data.error ?? 'Permintaan gagal.');
  return data;
}

function lockPanel(message) {
  accessDenied = true;
  if (el('detail').open) el('detail').close();
  document.querySelector('main').replaceChildren(node('p', message, 'empty'));
  el('mode').textContent = 'Akses dibatasi';
}

function feedback(text, error = false) {
  if (accessDenied) return;
  el('feedback').textContent = text;
  el('feedback').classList.toggle('problem', error);
}

async function services() {
  el('refresh').disabled = true;
  const saved = [...el('targets').querySelectorAll('input:checked')].map(input => input.value);
  const first = el('targets').childElementCount === 0;
  try {
    const data = await api('/api/services');
    if (accessDenied) return;
    el('mode').textContent = data.demo ? 'Mode demo' : 'Mode live';
    el('services').replaceChildren();
    el('targets').replaceChildren();
    for (const item of data.services) {
      const card = node('article', '', 'service');
      const line = node('div', '', 'section-line');
      const tone = ['offline', 'model-missing'].includes(item.status) ? ' problem' : '';
      line.append(node('strong', item.name), node('span', connections[item.status], 'badge' + tone));
      card.append(line, node('p', item.detail + ' · ' + item.limit + ' paralel'));
      el('services').append(card);

      const option = node('label', '');
      const input = node('input', '');
      input.type = 'checkbox';
      input.value = item.id;
      input.disabled = !item.available;
      input.checked = item.available && (saved.includes(item.id) || (first && item.id === 'relay'));
      option.append(input, document.createTextNode(item.name));
      el('targets').append(option);
    }
    el('submit').disabled = !data.services.some(item => item.available);
  } catch (error) {
    if (!accessDenied) feedback(error.message, true);
  } finally {
    if (!accessDenied) el('refresh').disabled = false;
  }
}

async function showTask(id, open = false) {
  const task = await api('/api/tasks/' + id);
  if (accessDenied) return;
  if (!open && (!el('detail').open || el('detail').dataset.task !== id)) return;
  el('detail').dataset.task = id;
  el('detail-title').textContent = names[task.engine];
  el('detail-state').textContent = states[task.state] + ' · ' + new Date(task.created).toLocaleString();
  el('detail-prompt').textContent = task.prompt;
  el('detail-result').textContent = task.result ?? 'Hasil belum tersedia.';
  if (open && !el('detail').open) el('detail').showModal();
}

async function refreshQueue() {
  const data = await api('/api/tasks');
  if (accessDenied) return;
  const signature = JSON.stringify(data);
  if (signature === queueSignature) return;
  queueSignature = signature;

  const active = data.summary.filter(row => ['queued', 'running', 'tracking'].includes(row.state))
    .reduce((total, row) => total + row.total, 0);
  el('summary').textContent = active + ' aktif';
  const rows = data.tasks.map(task => {
    const button = node('button', '', 'task');
    button.type = 'button';
    button.dataset.id = task.id;
    const line = node('div', '', 'section-line');
    const tone = ['failed', 'interrupted'].includes(task.state) ? ' problem' : '';
    line.append(node('strong', names[task.engine]), node('span', states[task.state], 'badge' + tone));
    button.append(line, node('p', task.preview));
    button.onclick = () => showTask(task.id, true).catch(error => feedback(error.message, true));
    return button;
  });
  const focused = document.activeElement?.dataset?.id;
  el('tasks').replaceChildren(...(rows.length ? rows : [node('p', 'Belum ada tugas.', 'empty')]));
  if (focused) rows.find(row => row.dataset.id === focused)?.focus();
  if (el('detail').open) await showTask(el('detail').dataset.task);
}

el('refresh').onclick = services;
el('dispatch').onsubmit = async event => {
  event.preventDefault();
  const prompt = el('prompt').value;
  const targets = [...el('targets').querySelectorAll('input:checked')].map(input => input.value);
  el('submit').disabled = true;
  try {
    await api('/api/tasks', { prompt, engines: targets });
    if (accessDenied) return;
    el('prompt').value = '';
    feedback(targets.length + ' tugas masuk antrean.');
    await refreshQueue();
  } catch (error) {
    if (!accessDenied) feedback(error.message, true);
  } finally {
    if (!accessDenied) el('submit').disabled = false;
  }
};

async function watch() {
  try {
    await refreshQueue();
  } catch (error) {
    if (!accessDenied) feedback('Antrean: ' + error.message, true);
  }
  if (!accessDenied) setTimeout(watch, 1500);
}
if (embedded && !telegram?.initData) {
  lockPanel('Buka panel dari tombol Buka Panel di chat bot Telegram.');
} else {
  telegram?.ready();
  telegram?.expand();
  void services().then(() => { if (!accessDenied) void watch(); });
}
