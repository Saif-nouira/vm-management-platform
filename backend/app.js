'use strict';
const rules = require('../shared/rules');
const { createServer } = require('../shared/http');

function createApp(provider) {
  return createServer({
    label: 'backend',
    // Browsers cannot add this header from another site without permission,
    // which stops other web pages from sending commands to this API.
    guard(req) {
      if (req.method !== 'GET' && req.headers['x-requested-with'] !== 'vm-platform') {
        throw new rules.AppError(403, 'HEADER_REQUIRED', 'Send the header "X-Requested-With: vm-platform".');
      }
    },
    routes: {
      'GET /api/live': async () => [200, { ok: true }],
      'GET /api/health': async () => [200, { ...(await provider.health()), limits: rules.getLimits(), guestOs: rules.GUEST_OS }],
      'GET /api/vms': async () => [200, { vms: await provider.list() }],
      'POST /api/vms': async ({ body }) => [201, await provider.create(rules.validateCreate(body))],
      'PATCH /api/vms/:name': async ({ params, body }) =>
        [200, await provider.update(rules.assertName(params.name), rules.validateUpdate(body))],
      'POST /api/vms/:name/power': async ({ params, body }) => {
        rules.assertPowerAction(body && body.action);
        return [200, await provider.power(rules.assertName(params.name), body.action)];
      },
      'DELETE /api/vms/:name': async ({ params, body }) =>
        [200, await provider.remove(rules.assertName(params.name), body && body.confirmName)],
    },
  });
}

module.exports = { createApp };
