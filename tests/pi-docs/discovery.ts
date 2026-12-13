import { loadCustomAgents } from './node_modules/@ladbabynpm/picc-subagents/src/custom-agents.ts';
import { resolve } from 'node:path';
import { writeFileSync } from 'node:fs';
import assert from 'node:assert/strict';

export default function (pi) {
  pi.registerCommand('doc-discovery', {
    description: 'Parse project agent metadata without running those agents',
    handler: async () => {
      const names = ['kunglao-worker','kunglao-init-worker','kunglao-redteam','kunglao-settler','verdict-scorer'];
      const installed = loadCustomAgents(resolve('definitions'));
      const empty = loadCustomAgents(resolve('empty'));
      for (const name of names) {
        assert.equal(installed.get(name)?.source,'project',name);
        assert(installed.get(name)?.systemPrompt.trim(),name);
      }
      writeFileSync('discovery.json', JSON.stringify({project:names, empty:names.filter(n=>empty.has(n))},null,2));
    },
  });
}
