'use strict';
// Runs the real agent code against a stand-in for vmrun and vmware-vdiskmanager that
// creates the same kinds of files. This does not replace a check on real VMware.
const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { AppError } = require('../../shared/rules');
const files = require('../files');
const { createVmware, runTool } = require('../vmware');
const { createAgent } = require('../server');
const { createApp } = require('../../backend/app');
const { createAgentProvider } = require('../../backend/providers/agent');

let dir;
let config;
let tools;
let vmware;

const descriptor = (gb, parent = 'ffffffff') =>
  `# Disk DescriptorFile\nversion=1\nCID=1234abcd\nparentCID=${parent}\ncreateType="twoGbMaxExtentSparse"\nRW ${gb * 2097152} SPARSE "x-s001.vmdk"\n`;

function writeSparseDisk(file, gb) {
  const buffer = Buffer.alloc(2048);
  buffer.write('KDMV', 0, 'latin1');
  buffer.writeBigUInt64LE(BigInt(gb * 2097152), 12);
  buffer.writeBigUInt64LE(1n, 28);
  buffer.writeBigUInt64LE(1n, 36);
  buffer.write('# Disk DescriptorFile\nparentCID=ffffffff\n', 512, 'latin1');
  fs.writeFileSync(file, buffer);
}

function writeIso(file, label) {
  const buffer = Buffer.alloc(17 * 2048, ' ');
  buffer.writeUInt8(1, 16 * 2048);
  buffer.write('CD001', 16 * 2048 + 1, 'latin1');
  buffer.write(label, 16 * 2048 + 40, 'latin1');
  fs.writeFileSync(file, buffer);
}

function fakeTools() {
  const running = new Set();
  const state = { running, calls: [], fail: null, guestTools: 'running', vmcli: true };
  state.run = async (exe, args) => {
    const name = path.basename(exe);
    state.calls.push([name, ...args]);
    if (name === 'vmcli.exe') {
      if (!state.vmcli) throw new AppError(503, 'VMWARE_NOT_FOUND', 'missing');
      return `running: ${state.guestTools === 'running'}\r\nrunningStatus: ${state.guestTools}\r\nvmSupportStatus: not_running\r\n`;
    }
    if (name === 'vmware-vdiskmanager.exe') {
      const file = args.at(-1);
      if (args[0] === '-c') writeSparseDisk(file, parseInt(args[2], 10));
      else if (args[0] === '-x') fs.writeFileSync(file, descriptor(parseInt(args[1], 10)));
      return '';
    }
    const [command, vmx, ...rest] = args.slice(2);
    if (state.fail === command) {
      if (command === 'clone') fs.mkdirSync(path.dirname(rest[0]), { recursive: true });
      throw new AppError(502, 'VMWARE_ERROR', 'VMware reported: test failure');
    }
    if (command === 'list') return `Total running VMs: ${running.size}\r\n${[...running].join('\r\n')}\r\n`;
    if (command === 'clone') {
      const [target, type] = rest;
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, fs.readFileSync(vmx, 'latin1').replace('template.vmdk', 'clone.vmdk'), 'latin1');
      fs.writeFileSync(path.join(path.dirname(target), 'clone.vmdk'), descriptor(20, type === 'linked' ? 'abcd1234' : undefined));
    } else if (command === 'start') {
      running.add(vmx);
      await files.updateVmx(vmx, { 'checkpoint.vmState': '' });
    } else if (command === 'stop') running.delete(vmx);
    else if (command === 'suspend') {
      running.delete(vmx);
      await files.updateVmx(vmx, { 'checkpoint.vmState': 'x.vmss' });
    } else if (command === 'deleteVM') {
      for (const file of fs.readdirSync(path.dirname(vmx))) {
        if (/\.(vmx|vmdk)$/.test(file)) fs.rmSync(path.join(path.dirname(vmx), file));
      }
    } else if (command !== 'reset') throw new Error(`unexpected ${command}`);
    return '';
  };
  return state;
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vmp agent-')); // the space is deliberate
  const template = path.join(dir, 'template');
  fs.mkdirSync(template);
  fs.writeFileSync(path.join(template, 't.vmx'),
    '.encoding = "windows-1252"\r\ndisplayName = "t"\r\nguestOS = "ubuntu-64"\r\nannotation = "caf\xe9"\r\nnumvcpus = "2"\r\ncpuid.coresPerSocket = "2"\r\nmemsize = "4096"\r\nscsi0:0.present = "TRUE"\r\nscsi0:0.fileName = "template.vmdk"\r\n', 'latin1');
  fs.writeFileSync(path.join(template, 'template.vmdk'), descriptor(20));
  fs.writeFileSync(path.join(template, 't.vmsd'), 'snapshot.numSnapshots = "1"\nsnapshot0.displayName = "base"\n');
  writeIso(path.join(dir, 'ubuntu.iso'), 'Ubuntu-Server 22.04.5 LTS amd64');
  config = {
    vmwareDir: path.join(dir, 'vmware'), vmRoot: path.join(dir, 'vms'), startMode: 'auto', lockWaitMs: 1,
    templateVmx: path.join(template, 't.vmx'), templateSnapshot: 'base', isoPath: path.join(dir, 'ubuntu.iso'),
  };
  tools = fakeTools();
  vmware = createVmware(config, tools.run);
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const spec = (over = {}) => ({ name: 'demo-vm', cpu: 3, memoryMb: 2048, diskGb: 20, source: 'template', ...over });
const vmFile = (name = 'demo-vm') => path.join(config.vmRoot, name, `${name}.vmx`);
const called = (command) => tools.calls.filter((c) => c.includes(command));

test('template with the same disk size makes a linked clone', async () => {
  const vm = await vmware.create(spec());
  assert.deepEqual(vm, { name: 'demo-vm', guestOs: 'Ubuntu 22.04 LTS', cpu: 3, memoryMb: 2048, diskGb: 20, state: 'poweredOff' });
  assert.deepEqual(called('clone')[0],
    ['vmrun.exe', '-T', 'ws', 'clone', config.templateVmx, vmFile(), 'linked', '-snapshot=base', '-cloneName=demo-vm']);
  const text = fs.readFileSync(vmFile(), 'latin1');
  assert.match(text, /cpuid\.coresPerSocket = "3"/);
  assert.match(text, /caf\xe9/);
  assert.equal(text.match(/numvcpus/g).length, 1);
  await assert.rejects(vmware.update('demo-vm', { diskGb: 40 }), { code: 'DISK_FIXED' });
});

test('a larger disk makes a full clone and enlarges it', async () => {
  assert.equal((await vmware.create(spec({ diskGb: 40 }))).diskGb, 40);
  assert.ok(called('clone')[0].includes('full'));
  assert.equal((await vmware.update('demo-vm', { diskGb: 50 })).diskGb, 50);
  await assert.rejects(vmware.create(spec({ name: 'small', diskGb: 10 })), { code: 'DISK_TOO_SMALL' });
});

test('the installation image makes a new VM that opens in a window', async () => {
  const vm = await vmware.create(spec({ source: 'iso', diskGb: 25 }));
  assert.equal(vm.diskGb, 25);
  const vmx = await files.readVmx(vmFile());
  assert.equal(vmx.get('sata0:1.fileName'), config.isoPath);
  assert.equal(vmx.get('guestOS'), 'ubuntu-64');
  await vmware.power('demo-vm', 'start');
  assert.equal(called('start')[0].at(-1), 'gui');
});

test('only Ubuntu 22.04 images are accepted', async () => {
  writeIso(config.isoPath, 'Ubuntu 24.04 LTS amd64');
  assert.equal((await vmware.health()).sources.iso, false);
  await assert.rejects(vmware.create(spec({ source: 'iso' })), { code: 'ISO_NOT_READY' });
  assert.deepEqual(fs.readdirSync(config.vmRoot), []);
});

test('power actions, states and editing', async () => {
  await vmware.create(spec());
  assert.equal((await vmware.power('DEMO-VM', 'start')).state, 'poweredOn');
  assert.equal(called('start')[0].at(-1), 'nogui');
  await assert.rejects(vmware.update('demo-vm', { cpu: 1 }), { code: 'VM_NOT_POWERED_OFF' });
  await assert.rejects(vmware.remove('demo-vm', 'demo-vm'), { code: 'WRONG_STATE' });
  assert.equal((await vmware.power('demo-vm', 'reboot')).state, 'poweredOn');
  assert.equal((await vmware.power('demo-vm', 'suspend')).state, 'suspended');
  await assert.rejects(vmware.update('demo-vm', { cpu: 1 }), { code: 'VM_NOT_POWERED_OFF' });
  await vmware.power('demo-vm', 'start');
  assert.equal((await vmware.power('demo-vm', 'shutdown')).state, 'poweredOff');
  assert.equal(called('stop')[0].at(-1), 'soft');
  const vm = await vmware.update('demo-vm', { cpu: 1, memoryMb: 3072 });
  assert.deepEqual([vm.cpu, vm.memoryMb], [1, 3072]);
});

test('a clean stop is refused at once when VMware Tools is not running', async () => {
  await vmware.create(spec());
  await vmware.power('demo-vm', 'start');
  tools.guestTools = 'not_running';
  for (const action of ['shutdown', 'reboot']) {
    await assert.rejects(vmware.power('demo-vm', action), { code: 'TOOLS_NOT_RUNNING' });
  }
  assert.equal(called('stop').length + called('reset').length, 0);
  assert.equal((await vmware.power('demo-vm', 'poweroff')).state, 'poweredOff');
  // Older VMware versions have no vmcli. vmrun then decides.
  await vmware.power('demo-vm', 'start');
  tools.vmcli = false;
  assert.equal((await vmware.power('demo-vm', 'shutdown')).state, 'poweredOff');
});

test('delete removes the VM but keeps files it does not know', async () => {
  await vmware.create(spec());
  await assert.rejects(vmware.remove('demo-vm', 'nope'), { code: 'CONFIRMATION_REQUIRED' });
  await vmware.remove('demo-vm', 'demo-vm');
  assert.equal(fs.existsSync(path.dirname(vmFile())), false);

  await vmware.create(spec());
  fs.writeFileSync(path.join(path.dirname(vmFile()), 'notes.txt'), 'mine');
  assert.match((await vmware.remove('demo-vm', 'demo-vm')).warning, /other files/);
  assert.ok(fs.existsSync(path.join(path.dirname(vmFile()), 'notes.txt')));
  assert.deepEqual(await vmware.list(), []);
});

test('a VM open in VMware is not changed', async () => {
  await vmware.create(spec());
  fs.mkdirSync(`${vmFile()}.lck`);
  await assert.rejects(vmware.update('demo-vm', { cpu: 1 }), { code: 'VM_LOCKED' });
  await assert.rejects(vmware.remove('demo-vm', 'demo-vm'), { code: 'VM_LOCKED' });
});

test('VMs made by hand are ignored and never overwritten', async () => {
  fs.mkdirSync(path.join(config.vmRoot, 'my-own'), { recursive: true });
  fs.writeFileSync(vmFile('my-own'), 'displayName = "my-own"');
  assert.deepEqual(await vmware.list(), []);
  await assert.rejects(vmware.remove('my-own', 'my-own'), { code: 'VM_NOT_FOUND' });
  await assert.rejects(vmware.create(spec({ name: 'my-own' })), { code: 'NAME_TAKEN' });
  assert.ok(fs.existsSync(vmFile('my-own')));
});

test('a failed creation leaves nothing behind', async () => {
  tools.fail = 'clone';
  await assert.rejects(vmware.create(spec()), { code: 'VMWARE_ERROR' });
  assert.equal(fs.existsSync(path.dirname(vmFile())), false);
  tools.fail = null;
  await vmware.create(spec());
});

test('the same VM cannot be changed twice at once', async () => {
  const results = await Promise.allSettled([vmware.create(spec()), vmware.create(spec())]);
  assert.deepEqual(results.map((r) => r.status), ['fulfilled', 'rejected']);
  assert.equal(results[1].reason.code, 'VM_BUSY');
});

test('the template must have its snapshot and be powered off', async () => {
  tools.running.add(config.templateVmx);
  await assert.rejects(vmware.create(spec()), { code: 'TEMPLATE_RUNNING' });
  fs.rmSync(path.join(dir, 'template', 't.vmsd'));
  await assert.rejects(vmware.create(spec()), { code: 'TEMPLATE_NOT_READY' });
});

test('real process errors are translated', async () => {
  await assert.rejects(createVmware(config).list(), { code: 'VMWARE_NOT_FOUND' });
});

test('a window that stays open does not block the command that opened it', async () => {
  // Like "vmrun start ... gui": the command ends, but its child keeps the output open.
  const script = `require('node:child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 6000)'],
    { stdio: 'inherit', detached: true }).unref(); console.log('started'); process.exit(0);`;
  const begin = Date.now();
  assert.match(await runTool(process.execPath, ['-e', script]), /started/);
  assert.ok(Date.now() - begin < 5000);
});

test('a failed or stuck command gives a clear error', async () => {
  await assert.rejects(runTool(process.execPath, ['-e', 'console.log("Error: The VMware Tools are not running"); process.exit(1)']),
    { code: 'TOOLS_NOT_RUNNING' });
  await assert.rejects(runTool(process.execPath, ['-e', 'console.log("Error: broken"); process.exit(1)']),
    { code: 'VMWARE_ERROR', message: 'VMware reported: broken' });
  await assert.rejects(runTool(process.execPath, ['-e', 'setTimeout(() => {}, 9000)'], 300), { code: 'VMWARE_TIMEOUT' });
});

test('backend and agent work together over HTTP, and the token is required', async () => {
  const token = 't'.repeat(32);
  const agent = createAgent(vmware, token);
  await new Promise((resolve) => { agent.listen(0, '127.0.0.1', resolve); });
  const url = `http://127.0.0.1:${agent.address().port}`;
  const backend = createApp(createAgentProvider({ url, token }));
  await new Promise((resolve) => { backend.listen(0, '127.0.0.1', resolve); });
  const api = `http://127.0.0.1:${backend.address().port}/api`;
  const send = (method, route, body) => fetch(api + route, {
    method, body: JSON.stringify(body), headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'vm-platform' },
  });
  try {
    assert.equal((await fetch(`${url}/vms`)).status, 401);
    await assert.rejects(createAgentProvider({ url, token: 'wrong' }).list(), { code: 'AGENT_UNAUTHORIZED' });
    assert.equal((await send('POST', '/vms', spec())).status, 201);
    assert.equal((await send('POST', '/vms/demo-vm/power', { action: 'start' })).status, 200);
    assert.equal((await (await fetch(`${api}/vms`)).json()).vms[0].state, 'poweredOn');
    assert.equal((await send('DELETE', '/vms/demo-vm', { confirmName: 'demo-vm' })).status, 409);
    await send('POST', '/vms/demo-vm/power', { action: 'poweroff' });
    assert.equal((await send('DELETE', '/vms/demo-vm', { confirmName: 'demo-vm' })).status, 200);
    assert.deepEqual((await (await fetch(`${api}/health`)).json()).sources, { template: true, iso: true });
  } finally {
    backend.close();
    agent.close();
  }
});
