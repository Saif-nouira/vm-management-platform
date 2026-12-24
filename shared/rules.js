'use strict';
// Rules shared by the backend and the VMware agent. Both check every request,
// so the agent stays safe even if something other than the backend calls it.

class AppError extends Error {
  constructor(status, code, message, fields) {
    super(message);
    this.status = status;
    this.code = code;
    if (fields) this.fields = fields;
  }
}

const GUEST_OS = 'Ubuntu 22.04 LTS';
const NAME_PATTERN = /^[A-Za-z][A-Za-z0-9-]{1,38}[A-Za-z0-9]$/;
// Windows refuses these as folder names, and each VM gets its own folder.
const RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/i;

function intFromEnv(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1) throw new Error(`${name} must be a positive whole number (got "${raw}")`);
  return n;
}

function getLimits() {
  return {
    cpu: { min: 1, max: intFromEnv('MAX_CPU', 8) },
    memoryMb: { min: 1024, max: intFromEnv('MAX_MEMORY_MB', 16384), step: 4 },
    diskGb: { min: 10, max: intFromEnv('MAX_DISK_GB', 200) },
  };
}

function nameError(name) {
  if (typeof name !== 'string' || name === '') return 'Enter a name.';
  if (!NAME_PATTERN.test(name)) {
    return 'Use 3 to 40 letters, digits or hyphens. Start with a letter and do not end with a hyphen.';
  }
  if (RESERVED.test(name)) return 'Windows reserves this name. Choose another one.';
  return null;
}

function assertName(name) {
  const message = nameError(name);
  if (message) throw new AppError(400, 'INVALID_NAME', message, { name: message });
  return name;
}

function numberError(value, limit, unit) {
  if (typeof value !== 'number' || !Number.isInteger(value)) return 'Enter a whole number.';
  if (value < limit.min || value > limit.max) return `Enter a value from ${limit.min} to ${limit.max}${unit}.`;
  if (limit.step && value % limit.step !== 0) return `Enter a multiple of ${limit.step}${unit}.`;
  return null;
}

const UNITS = { cpu: '', memoryMb: ' MB', diskGb: ' GB' };

function checkNumbers(body, keys, fields) {
  const limits = getLimits();
  const out = {};
  for (const key of keys) {
    const message = numberError(body[key], limits[key], UNITS[key]);
    if (message) fields[key] = message;
    else out[key] = body[key];
  }
  return out;
}

function assertObject(body) {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    throw new AppError(400, 'INVALID_BODY', 'The request body must be a JSON object.');
  }
}

function failIfInvalid(fields) {
  if (Object.keys(fields).length) {
    throw new AppError(400, 'VALIDATION_FAILED', 'Some values are not valid. Correct them and try again.', fields);
  }
}

function validateCreate(body) {
  assertObject(body);
  const fields = {};
  const message = nameError(body.name);
  if (message) fields.name = message;
  const numbers = checkNumbers(body, ['cpu', 'memoryMb', 'diskGb'], fields);
  const source = body.source === undefined ? 'template' : body.source;
  if (source !== 'template' && source !== 'iso') fields.source = 'Choose the template or the installation image.';
  failIfInvalid(fields);
  return { name: body.name, ...numbers, source };
}

function validateUpdate(body) {
  assertObject(body);
  const allowed = ['cpu', 'memoryMb', 'diskGb'];
  const fields = {};
  for (const key of Object.keys(body)) {
    if (!allowed.includes(key)) fields[key] = 'This setting cannot be changed.';
  }
  const present = allowed.filter((key) => body[key] !== undefined);
  const numbers = checkNumbers(body, present, fields);
  failIfInvalid(fields);
  if (!present.length) throw new AppError(400, 'NO_CHANGES', 'Send at least one setting to change.');
  return numbers;
}

// Which power actions make sense in which state.
const POWER_ACTIONS = {
  start: ['poweredOff', 'suspended'],
  shutdown: ['poweredOn'],
  reboot: ['poweredOn'],
  poweroff: ['poweredOn'],
  suspend: ['poweredOn'],
};
const STATE_LABELS = { poweredOn: 'powered on', poweredOff: 'powered off', suspended: 'suspended' };

function assertPowerAction(action, vm) {
  if (typeof action !== 'string' || !Object.hasOwn(POWER_ACTIONS, action)) {
    throw new AppError(400, 'INVALID_ACTION', `Unknown power action. Use one of: ${Object.keys(POWER_ACTIONS).join(', ')}.`);
  }
  if (vm && !POWER_ACTIONS[action].includes(vm.state)) {
    throw new AppError(409, 'WRONG_STATE', `"${vm.name}" is ${STATE_LABELS[vm.state]}, so "${action}" is not possible.`);
  }
}

function assertEditable(vm, changes) {
  if (vm.state !== 'poweredOff') {
    throw new AppError(409, 'VM_NOT_POWERED_OFF',
      `"${vm.name}" is ${STATE_LABELS[vm.state]}. CPU, memory and disk can only be changed while it is powered off.`);
  }
  if (changes.diskGb !== undefined && vm.diskGb !== null && changes.diskGb < vm.diskGb) {
    const message = `The disk is ${vm.diskGb} GB. VMware can make a disk larger, but not smaller.`;
    throw new AppError(400, 'DISK_SHRINK', message, { diskGb: message });
  }
}

function assertDeletable(vm, confirmName) {
  if (confirmName !== vm.name) {
    throw new AppError(400, 'CONFIRMATION_REQUIRED', `Type the exact name "${vm.name}" to confirm the deletion.`);
  }
  if (vm.state === 'poweredOn') {
    throw new AppError(409, 'WRONG_STATE', `"${vm.name}" is powered on. Shut it down before deleting it.`);
  }
}

module.exports = {
  AppError, GUEST_OS, getLimits, assertName, validateCreate, validateUpdate,
  assertPowerAction, assertEditable, assertDeletable, POWER_ACTIONS,
};
