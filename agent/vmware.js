'use strict';
// Drives VMware Workstation with its own command-line tools, vmrun and vmware-vdiskmanager.
const fs = require('node:fs/promises');
const path = require('node:path');
const { spawn } = require('node:child_process');
const rules = require('../shared/rules');
const files = require('./files');

const { AppError } = rules;
// Only folders holding this file are managed, so VMs made by hand are never touched.
const MARKER = 'vm-platform.json';

function runTool(exe, args, timeout = 15 * 60 * 1000) {
  return new Promise((resolve, reject) => {
    // spawn passes arguments directly, without a shell, so names cannot inject commands.
    const child = spawn(exe, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; child.kill(); }, timeout);
    for (const stream of [child.stdout, child.stderr]) {
      stream.setEncoding('utf8').on('data', (text) => { output += text; });
    }
    child.on('error', (err) => {
      clearTimeout(timer);
      if (err.code === 'ENOENT') {
        return reject(new AppError(503, 'VMWARE_NOT_FOUND', 'VMware Workstation was not found. Install it, or set VMWARE_DIR in .env.'));
      }
      reject(new AppError(502, 'VMWARE_ERROR', `VMware could not be started: ${err.message}`));
    });
    let grace;
    const finish = (code) => {
      clearTimeout(timer);
      clearTimeout(grace);
      child.stdout.destroy();
      child.stderr.destroy();
      if (timedOut) return reject(new AppError(504, 'VMWARE_TIMEOUT', 'VMware took too long to finish the operation.'));
      if (code === 0) return resolve(output);
      if (/tools are not running/i.test(output)) return reject(toolsNotRunning());
      reject(new AppError(502, 'VMWARE_ERROR', `VMware reported: ${output.trim().split(/\r?\n/)[0].replace(/^Error:\s*/, '') || `exit code ${code}`}`));
    };
    // "vmrun start ... gui" leaves a VMware window open that keeps vmrun's output open too, so "close"
    // may never come. Once vmrun itself has ended, wait only briefly for the rest of its output.
    child.on('close', finish);
    child.on('exit', (code) => { grace = setTimeout(finish, 1000, code); });
  });
}

const toolsNotRunning = () => new AppError(409, 'TOOLS_NOT_RUNNING',
  'VMware Tools is not running in this VM, so it cannot shut down or reboot cleanly. Wait for Ubuntu to finish starting, install open-vm-tools in it, or use Power off.');

const exists = (file) => fs.access(file).then(() => true, () => false);
const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

function createVmware(config, run = runTool) {
  const vmrun = (...args) => run(path.join(config.vmwareDir, 'vmrun.exe'), ['-T', 'ws', ...args]);
  // A clean stop normally takes seconds. Give up after a few minutes, so that Power off can be used.
  const vmrunSoft = (command, vmxFile) =>
    run(path.join(config.vmwareDir, 'vmrun.exe'), ['-T', 'ws', command, vmxFile, 'soft'], 3 * 60 * 1000);
  const vdisk = (...args) => run(path.join(config.vmwareDir, 'vmware-vdiskmanager.exe'), args);
  const root = path.resolve(config.vmRoot);
  const busy = new Set();

  async function exclusive(name, work) {
    const key = name.toLowerCase();
    if (busy.has(key)) throw new AppError(409, 'VM_BUSY', `Another operation on "${name}" is still running. Wait for it to finish.`);
    busy.add(key);
    try { return await work(); } finally { busy.delete(key); }
  }

  const samePath = (p) => path.resolve(p).toLowerCase();
  async function runningVms() {
    const out = await vmrun('list');
    return new Set(out.split(/\r?\n/).slice(1).filter(Boolean).map((line) => samePath(line.trim())));
  }

  async function managedNames() {
    let entries;
    try { entries = await fs.readdir(root, { withFileTypes: true }); } catch (err) {
      if (err.code === 'ENOENT') return [];
      throw err;
    }
    const names = [];
    for (const entry of entries) {
      if (entry.isDirectory() && await exists(path.join(root, entry.name, MARKER))) names.push(entry.name);
    }
    return names;
  }

  async function describe(name, running) {
    const dir = path.join(root, name);
    const vmxFile = path.join(dir, `${name}.vmx`);
    const vm = { name, guestOs: rules.GUEST_OS, cpu: null, memoryMb: null, diskGb: null, state: 'poweredOff' };
    let linked = false;
    let source = null;
    if (running.has(samePath(vmxFile))) vm.state = 'poweredOn';
    try {
      source = JSON.parse(await fs.readFile(path.join(dir, MARKER), 'utf8')).source;
      const vmx = await files.readVmx(vmxFile);
      vm.cpu = Number(vmx.get('numvcpus') || 1);
      vm.memoryMb = Number(vmx.get('memsize')) || null;
      if (vm.state === 'poweredOff' && vmx.get('checkpoint.vmState')) vm.state = 'suspended';
      const disk = files.findDisk(vmx, vmxFile);
      if (disk) {
        const info = await files.readDisk(disk);
        vm.diskGb = info.sizeGb;
        linked = info.linked;
      }
    } catch (err) {
      console.error(`[agent] could not read all details of ${name}: ${err.message}`);
    }
    return { vm, dir, vmxFile, linked, source };
  }

  async function find(name) {
    const match = (await managedNames()).find((n) => n.toLowerCase() === name.toLowerCase());
    if (!match) throw new AppError(404, 'VM_NOT_FOUND', `There is no VM named "${name}".`);
    return describe(match, await runningVms());
  }

  // VMware keeps a lock while the VM runs or is open in its window. Changing files then loses data.
  async function assertUnlocked({ vm, vmxFile }) {
    for (let i = 0; i < 10; i += 1) {
      if (!await exists(`${vmxFile}.lck`)) return;
      await sleep(config.lockWaitMs ?? 500);
    }
    throw new AppError(409, 'VM_LOCKED', `"${vm.name}" is open in VMware Workstation. Close its tab there, then try again.`);
  }

  // Without VMware Tools, a clean stop makes vmrun wait for minutes, so check first.
  async function assertToolsRunning(vmxFile) {
    // "vmrun checkToolsState" keeps answering "installed" long after the tools have started, so ask vmcli.
    // If vmcli gives no answer (it is missing before Workstation 17), let vmrun try.
    const status = await run(path.join(config.vmwareDir, 'vmcli.exe'), [vmxFile, 'Tools', 'Query'], 30 * 1000).catch(() => null);
    if (status !== null && !/^runningStatus:\s*running\s*$/m.test(status)) throw toolsNotRunning();
  }

  async function templateInfo() {
    if (!config.templateVmx || !await exists(config.templateVmx)) return null;
    const vmx = await files.readVmx(config.templateVmx);
    const disk = files.findDisk(vmx, config.templateVmx);
    if (!disk || !/^ubuntu/i.test(vmx.get('guestOS') || '')) return null;
    if (!(await files.snapshotNames(config.templateVmx)).includes(config.templateSnapshot)) return null;
    return { diskGb: (await files.readDisk(disk)).sizeGb };
  }

  async function isoReady() {
    if (!config.isoPath || !await exists(config.isoPath)) return false;
    return /^Ubuntu\b.*\b22\.04/i.test(await files.readIsoLabel(config.isoPath) || '');
  }

  async function createFromTemplate(spec, vmxFile) {
    const template = await templateInfo();
    if (!template) {
      throw new AppError(409, 'TEMPLATE_NOT_READY',
        `The Ubuntu 22.04 template is not ready. Check TEMPLATE_VMX and its "${config.templateSnapshot}" snapshot, or use the installation image.`);
    }
    if (spec.diskGb < template.diskGb) {
      const message = `The template disk is ${template.diskGb} GB, so choose at least that size.`;
      throw new AppError(400, 'DISK_TOO_SMALL', message, { diskGb: message });
    }
    if ((await runningVms()).has(samePath(config.templateVmx))) {
      throw new AppError(409, 'TEMPLATE_RUNNING', 'The template VM is powered on. Shut it down before creating VMs from it.');
    }
    // A linked clone is fast and small, but VMware cannot enlarge its disk.
    const larger = spec.diskGb > template.diskGb;
    await vmrun('clone', config.templateVmx, vmxFile, larger ? 'full' : 'linked',
      `-snapshot=${config.templateSnapshot}`, `-cloneName=${spec.name}`);
    if (larger) {
      const disk = files.findDisk(await files.readVmx(vmxFile), vmxFile);
      await vdisk('-x', `${spec.diskGb}GB`, disk);
    }
    await files.updateVmx(vmxFile, {
      displayName: spec.name, numvcpus: spec.cpu, 'cpuid.coresPerSocket': spec.cpu, memsize: spec.memoryMb,
    });
  }

  async function createFromIso(spec, vmxFile) {
    if (!await isoReady()) {
      throw new AppError(409, 'ISO_NOT_READY', 'The installation image was not found or is not Ubuntu 22.04. Check ISO_PATH in .env.');
    }
    const dir = path.dirname(vmxFile);
    await fs.mkdir(dir, { recursive: true });
    const disk = `${spec.name}.vmdk`;
    await vdisk('-c', '-s', `${spec.diskGb}GB`, '-a', 'lsilogic', '-t', '0', path.join(dir, disk));
    await fs.writeFile(vmxFile, files.newVmx({ ...spec, disk, iso: path.resolve(config.isoPath) }), 'utf8');
  }

  return {
    async health() {
      const template = await templateInfo();
      return {
        mode: 'vmware',
        ready: await exists(path.join(config.vmwareDir, 'vmrun.exe')),
        sources: { template: Boolean(template), iso: await isoReady() },
        templateDiskGb: template ? template.diskGb : null,
      };
    },

    async list() {
      const names = await managedNames();
      const running = await runningVms();
      return (await Promise.all(names.map((name) => describe(name, running)))).map((x) => x.vm);
    },

    create: (spec) => exclusive(spec.name, async () => {
      const dir = path.join(root, spec.name);
      if (await exists(dir)) {
        const message = `A VM or folder named "${spec.name}" already exists. Choose another name.`;
        throw new AppError(409, 'NAME_TAKEN', message, { name: message });
      }
      const vmxFile = path.join(dir, `${spec.name}.vmx`);
      await fs.mkdir(root, { recursive: true });
      try {
        await (spec.source === 'iso' ? createFromIso : createFromTemplate)(spec, vmxFile);
        await fs.writeFile(path.join(dir, MARKER),
          JSON.stringify({ guestOs: rules.GUEST_OS, source: spec.source, createdAt: new Date().toISOString() }, null, 2));
      } catch (err) {
        // The folder did not exist before this call, so everything in it is ours to remove.
        await fs.rm(dir, { recursive: true, force: true }).catch((e) => console.error(`[agent] cleanup failed: ${e.message}`));
        throw err;
      }
      return (await find(spec.name)).vm;
    }),

    update: (name, changes) => exclusive(name, async () => {
      const item = await find(name);
      rules.assertEditable(item.vm, changes);
      await assertUnlocked(item);
      if (changes.diskGb !== undefined && changes.diskGb !== item.vm.diskGb) {
        if (item.linked || (await files.snapshotNames(item.vmxFile)).length) {
          const message = 'VMware cannot enlarge this disk, because the VM is a linked clone or has snapshots. Create a new VM with a larger disk instead.';
          throw new AppError(409, 'DISK_FIXED', message, { diskGb: message });
        }
        await vdisk('-x', `${changes.diskGb}GB`, files.findDisk(await files.readVmx(item.vmxFile), item.vmxFile));
      }
      const settings = {};
      if (changes.cpu !== undefined) Object.assign(settings, { numvcpus: changes.cpu, 'cpuid.coresPerSocket': changes.cpu });
      if (changes.memoryMb !== undefined) settings.memsize = changes.memoryMb;
      if (Object.keys(settings).length) await files.updateVmx(item.vmxFile, settings);
      return (await find(name)).vm;
    }),

    power: (name, action) => exclusive(name, async () => {
      const { vm, vmxFile, source } = await find(name);
      rules.assertPowerAction(action, vm);
      if (action === 'shutdown' || action === 'reboot') await assertToolsRunning(vmxFile);
      // A VM made from the ISO needs its screen, so that Ubuntu can be installed in it.
      const window = config.startMode === 'auto' ? (source === 'iso' ? 'gui' : 'nogui') : config.startMode;
      await {
        start: () => vmrun('start', vmxFile, window),
        shutdown: () => vmrunSoft('stop', vmxFile),
        reboot: () => vmrunSoft('reset', vmxFile),
        poweroff: () => vmrun('stop', vmxFile, 'hard'),
        suspend: () => vmrun('suspend', vmxFile, 'hard'),
      }[action]();
      return (await find(name)).vm;
    }),

    remove: (name, confirmName) => exclusive(name, async () => {
      const item = await find(name);
      rules.assertDeletable(item.vm, confirmName);
      await assertUnlocked(item);
      await vmrun('deleteVM', item.vmxFile);
      // vmrun removes the VM's files. Clear our marker and VMware's leftovers, but nothing else.
      for (const entry of await fs.readdir(item.dir).catch(() => [])) {
        if (entry === MARKER || /\.(log|nvram|vmxf|vmsd|scoreboard|lck)$/i.test(entry)) {
          await fs.rm(path.join(item.dir, entry), { recursive: true, force: true });
        }
      }
      const left = await fs.readdir(item.dir).catch(() => []);
      if (!left.length) await fs.rmdir(item.dir).catch(() => {});
      return {
        deleted: item.vm.name,
        ...(left.length ? { warning: `The VM was deleted, but other files were left in ${item.dir}.` } : {}),
      };
    }),
  };
}

module.exports = { createVmware, runTool };
