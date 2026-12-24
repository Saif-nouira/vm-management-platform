'use strict';
// Forwards operations to the VMware agent running on the Windows host.
const http = require('node:http');
const { AppError } = require('../../shared/rules');

const TIMEOUT_MS = 20 * 60 * 1000; // a full clone can take several minutes

function createAgentProvider({ url, token }) {
  if (!token) throw new Error('AGENT_TOKEN is required when VM_PROVIDER=vmware. Run scripts/setup.ps1 to create it.');

  function call(method, path, body, timeout = TIMEOUT_MS) {
    return new Promise((resolve, reject) => {
      const text = body === undefined ? null : JSON.stringify(body);
      const headers = { Authorization: `Bearer ${token}` };
      if (text !== null) {
        headers['Content-Type'] = 'application/json';
        headers['Content-Length'] = Buffer.byteLength(text);
      }
      const req = http.request(new URL(path, url), { method, headers, timeout }, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('error', reject);
        res.on('end', () => {
          let data;
          try { data = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch {
            return reject(new AppError(502, 'AGENT_BAD_RESPONSE',
              'The VMware agent is not answering correctly. Check that it is running on the Windows host.'));
          }
          if (res.statusCode < 400) return resolve(data);
          if (res.statusCode === 401) {
            return reject(new AppError(502, 'AGENT_UNAUTHORIZED',
              'The VMware agent rejected the token. Use the same AGENT_TOKEN for both, then restart them.'));
          }
          const e = data.error || {};
          reject(new AppError(res.statusCode, e.code || 'AGENT_ERROR', e.message || 'The VMware agent reported an error.', e.fields));
        });
      });
      req.on('timeout', () => req.destroy(new AppError(504, 'AGENT_TIMEOUT',
        'The VMware agent took too long to answer. The operation may still finish, so refresh the list before retrying.')));
      req.on('error', (err) => reject(err instanceof AppError ? err : new AppError(503, 'AGENT_UNREACHABLE',
        'The VMware agent is not reachable. Start it on the Windows host with "npm run agent".')));
      if (text !== null) req.write(text);
      req.end();
    });
  }

  const vmPath = (name) => `/vms/${encodeURIComponent(name)}`;
  return {
    health: () => call('GET', '/health', undefined, 10000),
    list: async () => (await call('GET', '/vms', undefined, 60000)).vms,
    create: (spec) => call('POST', '/vms', spec),
    update: (name, changes) => call('PATCH', vmPath(name), changes),
    power: (name, action) => call('POST', `${vmPath(name)}/power`, { action }),
    remove: (name, confirmName) => call('DELETE', vmPath(name), { confirmName }),
  };
}

module.exports = { createAgentProvider };
