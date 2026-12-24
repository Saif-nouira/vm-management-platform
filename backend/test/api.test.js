'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createApp } = require('../app');
const { createMockProvider } = require('../providers/mock');
const { createAgentProvider } = require('../providers/agent');

let server;
let base;
before(async () => {
  server = createApp(createMockProvider());
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  base = `http://127.0.0.1:${server.address().port}/api`;
});
after(() => server.close());

async function call(method, url, body, headers = {}) {
  const res = await fetch(base + url, {
    method,
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'vm-platform', ...headers },
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}
const spec = (over = {}) => ({ name: 'api-test', cpu: 2, memoryMb: 2048, diskGb: 25, ...over });

test('full life of a VM: create, list, edit, power, delete', async () => {
  const created = await call('POST', '/vms', spec());
  assert.equal(created.status, 201);
  assert.equal(created.body.guestOs, 'Ubuntu 22.04 LTS');
  assert.equal(created.body.state, 'poweredOff');

  assert.ok((await call('GET', '/vms')).body.vms.some((vm) => vm.name === 'api-test'));

  const edited = await call('PATCH', '/vms/api-test', { cpu: 4, memoryMb: 4096, diskGb: 30 });
  assert.deepEqual([edited.body.cpu, edited.body.memoryMb, edited.body.diskGb], [4, 4096, 30]);

  for (const [action, state] of [['start', 'poweredOn'], ['reboot', 'poweredOn'], ['suspend', 'suspended'],
    ['start', 'poweredOn'], ['shutdown', 'poweredOff'], ['start', 'poweredOn'], ['poweroff', 'poweredOff']]) {
    const res = await call('POST', '/vms/api-test/power', { action });
    assert.equal(res.status, 200, action);
    assert.equal(res.body.state, state, action);
  }

  assert.equal((await call('DELETE', '/vms/api-test', { confirmName: 'api-test' })).status, 200);
  assert.equal((await call('PATCH', '/vms/api-test', { cpu: 1 })).status, 404);
});

test('rejects bad names', async () => {
  for (const name of ['', 'ab', '1abc', 'abc-', 'a b c', '../evil', 'a"b', 'x'.repeat(41), 'COM1', 'lpt9', 'été-vm', null, 42]) {
    const res = await call('POST', '/vms', spec({ name }));
    assert.equal(res.status, 400, String(name));
    assert.ok(res.body.error.fields.name, String(name));
  }
});

test('rejects bad resource values and reports every field at once', async () => {
  const res = await call('POST', '/vms', { name: 'ok-name', cpu: 0, memoryMb: '2048', diskGb: 9999 });
  assert.equal(res.status, 400);
  assert.deepEqual(Object.keys(res.body.error.fields).sort(), ['cpu', 'diskGb', 'memoryMb']);
  for (const over of [{ cpu: 1.5 }, { cpu: 99 }, { memoryMb: 2047 }, { memoryMb: 512 }, { diskGb: 1 }, { source: 'windows' }]) {
    assert.equal((await call('POST', '/vms', spec(over))).status, 400, JSON.stringify(over));
  }
});

test('names are unique, whatever the letter case', async () => {
  const res = await call('POST', '/vms', spec({ name: 'DATABASE' }));
  assert.equal(res.status, 409);
  assert.equal(res.body.error.code, 'NAME_TAKEN');
});

test('a running VM cannot be edited or deleted', async () => {
  assert.equal((await call('PATCH', '/vms/web-server', { cpu: 4 })).body.error.code, 'VM_NOT_POWERED_OFF');
  assert.equal((await call('DELETE', '/vms/web-server', { confirmName: 'web-server' })).body.error.code, 'WRONG_STATE');
});

test('deletion needs the exact name', async () => {
  for (const body of [{}, { confirmName: 'Database' }, null]) {
    assert.equal((await call('DELETE', '/vms/database', body)).body.error.code, 'CONFIRMATION_REQUIRED');
  }
});

test('a disk cannot shrink, and unknown settings are refused', async () => {
  assert.equal((await call('PATCH', '/vms/database', { diskGb: 20 })).body.error.code, 'DISK_SHRINK');
  assert.equal((await call('PATCH', '/vms/database', { name: 'other' })).status, 400);
  assert.equal((await call('PATCH', '/vms/database', {})).body.error.code, 'NO_CHANGES');
});

test('power actions must exist and suit the state', async () => {
  assert.equal((await call('POST', '/vms/database/power', { action: 'shutdown' })).status, 409);
  for (const action of ['explode', 'toString', 'constructor', undefined, ['start']]) {
    assert.equal((await call('POST', '/vms/database/power', { action })).body.error.code, 'INVALID_ACTION');
  }
});

test('bad requests get clear errors', async () => {
  assert.equal((await call('POST', '/vms', '{oops')).body.error.code, 'INVALID_JSON');
  assert.equal((await call('POST', '/vms', '[]')).body.error.code, 'INVALID_BODY');
  assert.equal((await call('POST', '/vms', spec({ name: 'x'.repeat(20000) }))).status, 413);
  assert.equal((await call('POST', '/vms', 'a=1', { 'Content-Type': 'text/plain' })).status, 415);
  assert.equal((await call('POST', '/vms', spec(), { 'X-Requested-With': '' })).status, 403);
  assert.equal((await call('GET', '/nothing')).status, 404);
  assert.equal((await call('PUT', '/vms', {})).status, 405);
});

test('simulated VMs survive a restart', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vmp-mock-'));
  const file = path.join(dir, 'vms.json');
  await createMockProvider({ file }).create({ ...spec({ name: 'kept' }), source: 'iso' });
  assert.ok((await createMockProvider({ file }).list()).some((vm) => vm.name === 'kept'));
  fs.rmSync(dir, { recursive: true });
});

test('a missing agent gives a clear error', async () => {
  const provider = createAgentProvider({ url: 'http://127.0.0.1:1', token: 'x' });
  await assert.rejects(provider.list(), { code: 'AGENT_UNREACHABLE', status: 503 });
  assert.throws(() => createAgentProvider({ url: 'http://127.0.0.1:1', token: '' }), /AGENT_TOKEN/);
});
