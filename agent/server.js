'use strict';
// VMware agent. Runs on the Windows host, because a container cannot start vmrun.exe.
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const crypto = require('node:crypto');
const rules = require('../shared/rules');
const { createServer } = require('../shared/http');
const { createVmware } = require('./vmware');

function createAgent(vmware, token) {
  const digest = (text) => crypto.createHash('sha256').update(text).digest();
  const expected = digest(`Bearer ${token}`);
  return createServer({
    label: 'agent',
    guard(req) {
      if (!crypto.timingSafeEqual(digest(req.headers.authorization || ''), expected)) {
        throw new rules.AppError(401, 'UNAUTHORIZED', 'A valid agent token is required.');
      }
    },
    routes: {
      'GET /health': async () => [200, await vmware.health()],
      'GET /vms': async () => [200, { vms: await vmware.list() }],
      'POST /vms': async ({ body }) => [201, await vmware.create(rules.validateCreate(body))],
      'PATCH /vms/:name': async ({ params, body }) =>
        [200, await vmware.update(rules.assertName(params.name), rules.validateUpdate(body))],
      'POST /vms/:name/power': async ({ params, body }) => {
        rules.assertPowerAction(body && body.action);
        return [200, await vmware.power(rules.assertName(params.name), body.action)];
      },
      'DELETE /vms/:name': async ({ params, body }) =>
        [200, await vmware.remove(rules.assertName(params.name), body && body.confirmName)],
    },
  });
}

function loadConfig(env = process.env) {
  const candidates = [
    'C:\\Program Files\\VMware\\VMware Workstation',
    'C:\\Program Files (x86)\\VMware\\VMware Workstation',
  ];
  const startMode = env.VM_START_MODE || 'auto';
  if (!['auto', 'gui', 'nogui'].includes(startMode)) throw new Error('VM_START_MODE must be auto, gui or nogui');
  return {
    vmwareDir: env.VMWARE_DIR || candidates.find((dir) => fs.existsSync(path.join(dir, 'vmrun.exe'))) || candidates[0],
    vmRoot: env.VM_ROOT || path.join(os.homedir(), 'VM-Platform', 'vms'),
    templateVmx: env.TEMPLATE_VMX || '',
    templateSnapshot: env.TEMPLATE_SNAPSHOT || 'base',
    isoPath: env.ISO_PATH || '',
    startMode,
  };
}

if (require.main === module) {
  const envFile = path.join(__dirname, '..', '.env');
  if (fs.existsSync(envFile)) process.loadEnvFile(envFile);
  const token = process.env.AGENT_TOKEN || '';
  if (token.length < 32) {
    console.error('AGENT_TOKEN is missing or shorter than 32 characters. Run scripts\\setup.ps1 first.');
    process.exit(1);
  }
  rules.getLimits();
  const config = loadConfig();
  const vmware = createVmware(config);
  const port = Number(process.env.AGENT_PORT || 9797);
  // Loopback only: Docker Desktop can reach it, other computers cannot.
  createAgent(vmware, token).listen(port, '127.0.0.1', async () => {
    const health = await vmware.health();
    console.log(`[agent] listening on http://127.0.0.1:${port}`);
    console.log(`[agent] VMware folder: ${config.vmwareDir} (${health.ready ? 'found' : 'NOT FOUND, install VMware Workstation or set VMWARE_DIR'})`);
    console.log(`[agent] VM folder: ${config.vmRoot}`);
    console.log(`[agent] Ubuntu 22.04 template: ${health.sources.template ? 'ready' : 'not ready'}, installation image: ${health.sources.iso ? 'ready' : 'not ready'}`);
  });
}

module.exports = { createAgent, loadConfig };
