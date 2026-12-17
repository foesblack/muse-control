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

function node(tag, text, className) {
  const element = document.createElement(tag);
  element.textContent = text;
  if (className) element.className = className;
  return element;
}

async function api(path, body) {
  const response = await fetch(path, body === undefined ? {} : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error ?? 'Permintaan gagal.');
  return data;
}

function feedback(text, error = false) {
  el('feedback').textContent = text;
  el('feedback').classList.toggle('problem', error);
}

async function services() {
  el('refresh').disabled = true;
  const saved = [...el('targets').querySelectorAll('input:checked')].map(input => input.value);
  const first = el('targets').childElementCount === 0;
  try {
    const data = await api('/api/services');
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
    feedback(error.message, true);
  } finally {
    el('refresh').disabled = false;
  }
}

async function showTask(id, open = false) {
  const task = await api('/api/tasks/' + id);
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
    el('prompt').value = '';
    feedback(targets.length + ' tugas masuk antrean.');
    await refreshQueue();
  } catch (error) {
    feedback(error.message, true);
  } finally {
    el('submit').disabled = false;
  }
};

async function watch() {
  try {
    await refreshQueue();
  } catch (error) {
    feedback('Antrean: ' + error.message, true);
  }
  setTimeout(watch, 1500);
}
void services();
void watch();
