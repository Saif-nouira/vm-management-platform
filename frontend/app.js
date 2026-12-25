'use strict';

const $ = (id) => document.getElementById(id);
const STATES = { poweredOn: 'Powered on', poweredOff: 'Powered off', suspended: 'Suspended' };
const ACTIONS = {
  start: { label: 'Start', busy: 'Starting…', done: 'started', in: ['poweredOff', 'suspended'] },
  shutdown: { label: 'Shut down', busy: 'Shutting down…', done: 'shut down', in: ['poweredOn'] },
  reboot: { label: 'Reboot', busy: 'Rebooting…', done: 'rebooted', in: ['poweredOn'] },
  suspend: { label: 'Suspend', busy: 'Suspending…', done: 'suspended', in: ['poweredOn'] },
  poweroff: { label: 'Power off', busy: 'Powering off…', done: 'powered off', in: ['poweredOn'] },
};
const FIELDS = ['name', 'cpu', 'memoryMb', 'diskGb', 'source'];

let vms = [];
let health = null;
let editing = null; // the VM being edited, or null when creating
let confirmAction = null;
let lastDrawn = '';
let refreshNumber = 0;
const busy = new Map(); // VM name -> text shown while an operation runs
const creating = new Map(); // VM name -> requested settings

async function api(method, path, body) {
  let res;
  try {
    res = await fetch(`/api${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'vm-platform' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new Error('The platform is not reachable. Check that its containers are running.');
  }
  const data = await res.json().catch(() => null);
  if (res.ok && data) return data;
  const problem = (data && data.error) || { message: `The platform answered with an unexpected error (${res.status}).` };
  throw Object.assign(new Error(problem.message), problem);
}

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

function message(text, bad = false) {
  const box = el('div', { className: `message${bad ? ' bad' : ''}` }, el('span', { textContent: text }));
  box.append(el('button', { type: 'button', textContent: 'Dismiss', onclick: () => box.remove() }));
  $('messages').append(box);
  if (!bad) setTimeout(() => box.remove(), 6000);
}

const formatMemory = (mb) => (mb === null ? 'Unknown' : `${+(mb / 1024).toFixed(2)} GB`);
const formatDisk = (gb) => (gb === null ? 'Unknown' : `${gb} GB`);

function actionButton(vm, key, label, onclick, extra = {}) {
  const button = el('button', { type: 'button', className: 'btn', textContent: label, onclick, ...extra });
  button.dataset.key = `${vm.name}/${key}`;
  button.setAttribute('aria-label', `${label} ${vm.name}`);
  return button;
}

function row(vm) {
  const working = busy.get(vm.name);
  const actions = el('div', { className: 'actions' });
  if (!vm.pending) {
    for (const [key, action] of Object.entries(ACTIONS)) {
      if (!action.in.includes(vm.state)) continue;
      const run = key === 'poweroff' ? () => askPowerOff(vm) : () => power(vm, key);
      actions.append(actionButton(vm, key, action.label, run, { disabled: Boolean(working) }));
    }
    actions.append(actionButton(vm, 'edit', 'Edit', () => openForm(vm), { disabled: Boolean(working) }));
    const on = vm.state === 'poweredOn';
    actions.append(actionButton(vm, 'delete', 'Delete', () => askDelete(vm), {
      disabled: Boolean(working) || on, className: 'btn danger', title: on ? 'Shut the VM down before deleting it' : '',
    }));
  }
  const cell = (label, text) => {
    const td = el('td', { className: 'num', textContent: text });
    td.dataset.label = label;
    return td;
  };
  return el('tr', {},
    el('td', {}, el('div', { className: 'vm-name', textContent: vm.name }), el('div', { className: 'vm-os', textContent: vm.guestOs })),
    el('td', {}, el('span', { className: `state ${working ? 'busy' : vm.state}`, textContent: working || STATES[vm.state] })),
    cell('CPU', vm.cpu === null ? 'Unknown' : `${vm.cpu} ${vm.cpu === 1 ? 'core' : 'cores'}`),
    cell('Memory', formatMemory(vm.memoryMb)),
    cell('Disk', formatDisk(vm.diskGb)),
    el('td', {}, actions));
}

function draw() {
  const known = new Set(vms.map((vm) => vm.name.toLowerCase()));
  const pending = [...creating.values()].filter((vm) => !known.has(vm.name.toLowerCase()));
  const all = [...vms, ...pending].sort((a, b) => a.name.localeCompare(b.name));
  const snapshot = JSON.stringify([all, [...busy]]);
  if (snapshot === lastDrawn) return;
  lastDrawn = snapshot;

  const focused = document.activeElement?.dataset?.key;
  $('rows').replaceChildren(...all.map(row));
  if (focused) document.querySelector(`[data-key="${CSS.escape(focused)}"]`)?.focus();

  const count = (state) => vms.filter((vm) => vm.state === state).length;
  $('summary').textContent = `${vms.length} in total, ${count('poweredOn')} powered on, ${count('suspended')} suspended`;
  $('empty').hidden = all.length > 0;
}

function showNotice(text, bad) {
  $('notice').textContent = text;
  $('notice').hidden = !text;
  $('notice').classList.toggle('bad', Boolean(bad));
}

async function refresh() {
  const number = ++refreshNumber;
  try {
    const [newHealth, list] = await Promise.all([api('GET', '/health'), api('GET', '/vms')]);
    if (number !== refreshNumber) return; // a newer refresh has started
    health = newHealth;
    vms = list.vms;
    draw();
    if (health.mode === 'mock') showNotice('Demo mode: these virtual machines are simulated. Nothing is changed in VMware.');
    else if (!health.ready) showNotice('VMware Workstation was not found on the host. Install it, or set VMWARE_DIR in .env.', true);
    else showNotice('');
  } catch (err) {
    if (number !== refreshNumber) return;
    showNotice(err.message, true);
    if (!vms.length) $('summary').textContent = 'The list could not be loaded';
  }
  $('new-vm').disabled = !health;
}

async function whileBusy(name, text, work) {
  for (const old of document.querySelectorAll('.message.bad')) old.remove();
  busy.set(name, text);
  draw();
  try { return await work(); } finally {
    busy.delete(name);
    await refresh();
    draw();
  }
}

async function power(vm, key) {
  const action = ACTIONS[key];
  try {
    await whileBusy(vm.name, action.busy, () => api('POST', `/vms/${encodeURIComponent(vm.name)}/power`, { action: key }));
    message(`“${vm.name}” was ${action.done}.`);
  } catch (err) { message(err.message, true); }
}

// --- Create and edit form ---

function showErrors(fields = {}, general = '') {
  for (const key of FIELDS) {
    $(`e-${key}`).textContent = fields[key] || '';
    if (key !== 'source') $(`f-${key}`).setAttribute('aria-invalid', String(Boolean(fields[key])));
  }
  $('vm-error').textContent = general;
  $('vm-error').hidden = !general;
  const first = FIELDS.find((key) => fields[key] && key !== 'source');
  if (first) $(`f-${first}`).focus();
}

function updateDiskHint() {
  const { diskGb } = health.limits;
  const source = $('vm-form').elements.source.value;
  const cloned = !editing && source === 'template' && health.templateDiskGb;
  const min = editing ? editing.diskGb ?? diskGb.min
    : cloned ? Math.max(diskGb.min, Math.ceil(health.templateDiskGb)) : diskGb.min;
  $('h-diskGb').textContent = `${min} to ${diskGb.max}`
    + (editing ? '. It can only grow.' : cloned ? `. More than ${min} takes several minutes.` : '');
  if (!editing && Number($('f-diskGb').value) < min) $('f-diskGb').value = min;
}

function openForm(vm = null) {
  editing = vm;
  const form = $('vm-form');
  form.reset();
  showErrors();
  const { limits, sources } = health;
  const locked = Boolean(vm) && vm.state !== 'poweredOff';

  $('vm-title').textContent = vm ? `Edit ${vm.name}` : 'Create VM';
  $('vm-submit').textContent = vm ? 'Save changes' : 'Create VM';
  $('name-field').hidden = Boolean(vm);
  $('source-field').hidden = Boolean(vm);
  $('h-cpu').textContent = `${limits.cpu.min} to ${limits.cpu.max}`;
  $('h-memoryMb').textContent = `${limits.memoryMb.min / 1024} to ${limits.memoryMb.max / 1024}`;
  $('f-cpu').value = vm ? vm.cpu ?? '' : 2;
  $('f-memoryMb').value = vm ? (vm.memoryMb === null ? '' : vm.memoryMb / 1024) : 2;
  $('f-diskGb').value = vm ? vm.diskGb ?? '' : 20;

  for (const radio of form.elements.source) {
    radio.disabled = !sources[radio.value];
    radio.checked = false;
  }
  const available = ['template', 'iso'].find((key) => sources[key]);
  if (available) form.elements.source.value = available;
  $('e-source').textContent = !vm && !available
    ? 'Neither the template nor the installation image is ready. Follow docs/vmware-setup.md.' : '';

  $('vm-info').hidden = !vm;
  $('vm-info').textContent = locked
    ? `CPU, memory and disk are fixed while the VM is ${STATES[vm.state].toLowerCase()}. ${vm.state === 'suspended' ? 'Start it, then shut it down' : 'Shut it down'} to change them.`
    : 'The name is fixed after creation. After a disk is enlarged, extend the partition inside Ubuntu to use the new space.';
  for (const key of ['cpu', 'memoryMb', 'diskGb']) $(`f-${key}`).disabled = locked;
  $('vm-submit').disabled = locked || (!vm && !available);
  updateDiskHint();
  $('vm-dialog').showModal();
}

function readForm() {
  const number = (key) => ($(`f-${key}`).value.trim() === '' ? null : Number($(`f-${key}`).value));
  const memory = number('memoryMb');
  return { cpu: number('cpu'), memoryMb: memory === null ? null : memory * 1024, diskGb: number('diskGb') };
}

function checkForm(values) {
  const errors = {};
  const { limits } = health;
  if (values.name !== undefined && !/^[A-Za-z][A-Za-z0-9-]{1,38}[A-Za-z0-9]$/.test(values.name)) {
    errors.name = 'Use 3 to 40 letters, digits or hyphens. Start with a letter and do not end with a hyphen.';
  }
  const range = (key, scale, unit) => {
    const { min, max, step = 1 } = limits[key];
    if (values[key] === undefined) return;
    if (values[key] === null || values[key] < min || values[key] > max) errors[key] = `Enter a value from ${min / scale} to ${max / scale}${unit}.`;
    else if (values[key] % step !== 0) errors[key] = scale === 1 ? 'Enter a whole number.' : 'Use steps of 0.5 GB.';
  };
  range('cpu', 1, '');
  range('memoryMb', 1024, ' GB');
  range('diskGb', 1, ' GB');
  return errors;
}

async function submitForm(event) {
  event.preventDefault();
  const vm = editing;
  let values = readForm();
  if (vm) {
    values = Object.fromEntries(Object.entries(values).filter(([key, value]) => value !== vm[key]));
    if (!Object.keys(values).length) return showErrors({}, 'Nothing has changed yet.');
  } else {
    values = { name: $('f-name').value.trim(), ...values, source: $('vm-form').elements.source.value };
  }
  const errors = checkForm(values);
  if (Object.keys(errors).length) return showErrors(errors);
  showErrors();

  const name = vm ? vm.name : values.name;
  $('vm-submit').disabled = true;
  if (!vm) creating.set(name, { ...values, guestOs: health.guestOs, state: 'poweredOff', pending: true });
  try {
    await whileBusy(name, vm ? 'Saving…' : 'Creating…', async () => {
      try {
        await (vm ? api('PATCH', `/vms/${encodeURIComponent(name)}`, values) : api('POST', '/vms', values));
      } finally { creating.delete(name); }
    });
    if (editing === vm) $('vm-dialog').close();
    message(vm ? `“${name}” was updated.` : `“${name}” was created. Start it when you are ready.`);
  } catch (err) {
    if ($('vm-dialog').open && editing === vm) showErrors(err.fields, err.fields ? '' : err.message);
    else message(err.message, true);
  } finally { $('vm-submit').disabled = false; }
}

// --- Confirmation ---

function confirm({ title, text, button, typed, action }) {
  $('confirm-title').textContent = title;
  $('confirm-text').textContent = text;
  $('confirm-submit').textContent = button;
  $('confirm-name').textContent = typed || '';
  $('confirm-field').hidden = !typed;
  $('f-confirm').value = '';
  $('confirm-submit').disabled = Boolean(typed);
  $('f-confirm').oninput = () => { $('confirm-submit').disabled = $('f-confirm').value !== typed; };
  confirmAction = action;
  $('confirm-dialog').showModal();
}

function askPowerOff(vm) {
  confirm({
    title: `Power off ${vm.name}?`,
    text: 'This is like unplugging a computer. Unsaved work in the VM is lost. Use “Shut down” when you can.',
    button: 'Power off',
    action: () => power(vm, 'poweroff'),
  });
}

function askDelete(vm) {
  confirm({
    title: `Delete ${vm.name}?`,
    text: 'The VM and its disk are deleted permanently. This cannot be undone.',
    button: 'Delete VM',
    typed: vm.name,
    action: async () => {
      try {
        const result = await whileBusy(vm.name, 'Deleting…',
          () => api('DELETE', `/vms/${encodeURIComponent(vm.name)}`, { confirmName: vm.name }));
        message(result.warning || `“${vm.name}” was deleted.`);
      } catch (err) { message(err.message, true); }
    },
  });
}

$('new-vm').onclick = () => openForm();
$('vm-form').onsubmit = submitForm;
$('vm-form').elements.source.forEach((radio) => { radio.onchange = updateDiskHint; });
$('confirm-form').onsubmit = (event) => {
  event.preventDefault();
  if ($('confirm-submit').disabled) return;
  $('confirm-dialog').close();
  confirmAction();
};
document.querySelectorAll('[data-close]').forEach((button) => { button.onclick = () => button.closest('dialog').close(); });

$('new-vm').disabled = true;
refresh();
setInterval(() => { if (!document.hidden && !busy.size) refresh(); }, 5000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
