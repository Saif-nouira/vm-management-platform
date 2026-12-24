'use strict';
// Simulated VMs for demos and tests. Nothing here touches VMware.
const fs = require('node:fs');
const path = require('node:path');
const rules = require('../../shared/rules');

function createMockProvider({ file = null } = {}) {
  let vms = [
    { name: 'web-server', guestOs: rules.GUEST_OS, cpu: 2, memoryMb: 2048, diskGb: 25, state: 'poweredOn' },
    { name: 'database', guestOs: rules.GUEST_OS, cpu: 4, memoryMb: 4096, diskGb: 60, state: 'poweredOff' },
    { name: 'test-lab', guestOs: rules.GUEST_OS, cpu: 1, memoryMb: 1024, diskGb: 20, state: 'suspended' },
  ];
  if (file && fs.existsSync(file)) vms = JSON.parse(fs.readFileSync(file, 'utf8'));

  function save() {
    if (!file) return;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(vms, null, 2));
    fs.renameSync(`${file}.tmp`, file);
  }
  function find(name) {
    const vm = vms.find((v) => v.name.toLowerCase() === name.toLowerCase());
    if (!vm) throw new rules.AppError(404, 'VM_NOT_FOUND', `There is no VM named "${name}".`);
    return vm;
  }

  return {
    async health() {
      return { mode: 'mock', ready: true, sources: { template: true, iso: true }, templateDiskGb: 20 };
    },
    async list() { return structuredClone(vms); },
    async create(spec) {
      if (vms.some((v) => v.name.toLowerCase() === spec.name.toLowerCase())) {
        const message = `A VM named "${spec.name}" already exists. Choose another name.`;
        throw new rules.AppError(409, 'NAME_TAKEN', message, { name: message });
      }
      const { source, ...rest } = spec;
      const vm = { ...rest, guestOs: rules.GUEST_OS, state: 'poweredOff' };
      vms.push(vm);
      save();
      return structuredClone(vm);
    },
    async update(name, changes) {
      const vm = find(name);
      rules.assertEditable(vm, changes);
      Object.assign(vm, changes);
      save();
      return structuredClone(vm);
    },
    async power(name, action) {
      const vm = find(name);
      rules.assertPowerAction(action, vm);
      vm.state = { start: 'poweredOn', reboot: 'poweredOn', suspend: 'suspended' }[action] || 'poweredOff';
      save();
      return structuredClone(vm);
    },
    async remove(name, confirmName) {
      const vm = find(name);
      rules.assertDeletable(vm, confirmName);
      vms = vms.filter((v) => v !== vm);
      save();
      return { deleted: vm.name };
    },
  };
}

module.exports = { createMockProvider };
