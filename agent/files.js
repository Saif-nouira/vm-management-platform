'use strict';
// Reads and writes the VMware files the agent needs: VMX settings, disk headers, ISO labels.
const fs = require('node:fs/promises');
const path = require('node:path');

// latin1 maps every byte to one character, so text we do not touch is saved unchanged
// whatever encoding the VMX file declares.
async function readVmx(file) {
  const lines = (await fs.readFile(file, 'latin1')).split(/\r?\n/);
  const values = new Map();
  for (const line of lines) {
    const m = /^\s*([^#=\s][^=]*?)\s*=\s*"(.*)"\s*$/.exec(line);
    if (m) values.set(m[1].toLowerCase(), m[2]);
  }
  return { lines, get: (key) => values.get(key.toLowerCase()) };
}

async function updateVmx(file, changes) {
  const { lines } = await readVmx(file);
  const wanted = new Map(Object.entries(changes).map(([k, v]) => [k.toLowerCase(), [k, String(v)]]));
  const kept = lines.filter((line) => {
    const m = /^\s*([^#=\s][^=]*?)\s*=/.exec(line);
    return !(m && wanted.has(m[1].toLowerCase()));
  });
  while (kept.length && kept[kept.length - 1].trim() === '') kept.pop();
  for (const [key, value] of wanted.values()) {
    if (/["\r\n]/.test(value)) throw new Error(`Unsafe VMX value for ${key}`);
    kept.push(`${key} = "${value}"`);
  }
  const tmp = `${file}.tmp`;
  await fs.writeFile(tmp, `${kept.join('\r\n')}\r\n`, 'latin1');
  await fs.rename(tmp, file);
}

/** Path of the first virtual disk attached to the VM. */
function findDisk(vmx, vmxFile) {
  for (const line of vmx.lines) {
    const m = /^\s*((?:scsi|sata|nvme|ide)\d+:\d+)\.fileName\s*=\s*"(.+\.vmdk)"\s*$/i.exec(line);
    if (m && (vmx.get(`${m[1]}.present`) || '').toLowerCase() !== 'false') {
      return path.resolve(path.dirname(vmxFile), m[2]);
    }
  }
  return null;
}

async function readAt(file, position, length) {
  const handle = await fs.open(file, 'r');
  try {
    const buffer = Buffer.alloc(length);
    const { bytesRead } = await handle.read(buffer, 0, length, position);
    return buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

/** Size of a VMDK, and whether it depends on a parent disk (a linked clone or snapshot). */
async function readDisk(file) {
  const head = await readAt(file, 0, 64 * 1024);
  let descriptor;
  let sectors = null;
  if (head.toString('latin1', 0, 4) === 'KDMV') {
    sectors = Number(head.readBigUInt64LE(12));
    const offset = Number(head.readBigUInt64LE(28)) * 512;
    const size = Number(head.readBigUInt64LE(36)) * 512;
    descriptor = offset ? (await readAt(file, offset, Math.min(size, 1024 * 1024))).toString('latin1') : '';
  } else {
    descriptor = head.toString('latin1');
    sectors = [...descriptor.matchAll(/^RW\s+(\d+)\s+/gm)].reduce((sum, m) => sum + Number(m[1]), 0);
  }
  const parent = /^parentCID\s*=\s*([0-9a-f]+)/im.exec(descriptor);
  return {
    sizeGb: sectors ? Math.round((sectors * 512 / 1024 ** 3) * 10) / 10 : null,
    linked: Boolean(parent && parent[1].toLowerCase() !== 'ffffffff'),
  };
}

/** The volume label written inside an ISO file, for example "Ubuntu 22.04.5 LTS amd64". */
async function readIsoLabel(file) {
  const sector = await readAt(file, 16 * 2048, 2048);
  if (sector.toString('latin1', 1, 6) !== 'CD001') return null;
  return sector.toString('latin1', 40, 72).trim();
}

async function snapshotNames(vmxFile) {
  let text;
  try { text = await fs.readFile(vmxFile.replace(/\.vmx$/i, '.vmsd'), 'latin1'); } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
  return [...text.matchAll(/^snapshot\d+\.displayName\s*=\s*"(.*)"/gim)].map((m) => m[1]);
}

function newVmx({ name, cpu, memoryMb, disk, iso }) {
  const settings = {
    '.encoding': 'UTF-8',
    'config.version': 8,
    'virtualHW.version': 19,
    'pciBridge0.present': 'TRUE',
    'pciBridge4.present': 'TRUE',
    'pciBridge4.virtualDev': 'pcieRootPort',
    'pciBridge4.functions': 8,
    'vmci0.present': 'TRUE',
    'hpet0.present': 'TRUE',
    displayName: name,
    guestOS: 'ubuntu-64',
    numvcpus: cpu,
    'cpuid.coresPerSocket': cpu,
    memsize: memoryMb,
    'scsi0.present': 'TRUE',
    'scsi0.virtualDev': 'lsilogic',
    'scsi0:0.present': 'TRUE',
    'scsi0:0.fileName': disk,
    'sata0.present': 'TRUE',
    'sata0:1.present': 'TRUE',
    'sata0:1.deviceType': 'cdrom-image',
    'sata0:1.fileName': iso,
    'ethernet0.present': 'TRUE',
    'ethernet0.connectionType': 'nat',
    'ethernet0.virtualDev': 'e1000',
    'ethernet0.addressType': 'generated',
    'usb.present': 'TRUE',
    'ehci.present': 'TRUE',
    'svga.present': 'TRUE',
    'tools.syncTime': 'TRUE',
  };
  return Object.entries(settings).map(([k, v]) => {
    if (/["\r\n]/.test(String(v))) throw new Error(`Unsafe VMX value for ${k}`);
    return `${k} = "${v}"`;
  }).join('\r\n') + '\r\n';
}

module.exports = { readVmx, updateVmx, findDisk, readDisk, readIsoLabel, snapshotNames, newVmx };
