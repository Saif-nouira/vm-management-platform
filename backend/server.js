'use strict';
const { createApp } = require('./app');
const { createMockProvider } = require('./providers/mock');
const { createAgentProvider } = require('./providers/agent');
const { getLimits } = require('../shared/rules');

getLimits(); // stop at startup if a limit in the environment is not valid

const mode = process.env.VM_PROVIDER || 'mock';
let provider;
if (mode === 'mock') provider = createMockProvider({ file: process.env.MOCK_DATA_FILE || null });
else if (mode === 'vmware') {
  provider = createAgentProvider({
    url: process.env.AGENT_URL || 'http://host.docker.internal:9797',
    token: process.env.AGENT_TOKEN,
  });
} else throw new Error(`VM_PROVIDER must be "mock" or "vmware" (got "${mode}")`);

const server = createApp(provider);
const port = Number(process.env.PORT || 3000);
server.listen(port, () => console.log(`[backend] listening on ${port}, provider: ${mode}`));
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => { server.close(() => process.exit(0)); server.closeIdleConnections(); });
}
