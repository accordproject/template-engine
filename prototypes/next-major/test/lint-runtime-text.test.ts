/**
 * The runtime text lint (scripts/lint-runtime-text.ts): template runtime
 * code builds no strings from data (decision 7, widened by decision 14 to
 * names and any other value), except ids, map keys and Fault messages.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { lintRuntimeText, lintTemplate, lintTemplates } from '../scripts/lint-runtime-text.js';
import { repoPath } from '../src/engine/models.js';

describe('runtime text lint (decisions 7 and 14)', () => {
  it('every template passes', () => {
    expect(lintTemplates()).toEqual([]);
  });

  it('finds templates wherever the glob says they are', () => {
    const root = repoPath('out', 'lint-elsewhere');
    const logic = join(root, 'templates', 'one', 'logic');
    mkdirSync(logic, { recursive: true });
    writeFileSync(join(root, 'templates', 'one', 'package.json'), '{}');
    writeFileSync(join(logic, 'logic.ts'), 'const a = `For ${name}`;\n');
    try {
      expect(lintTemplates(root, 'templates/*/package.json').map((f) => f.file)).toEqual(['templates/one/logic/logic.ts']);
      expect(lintTemplates(root)).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('flags strings built from formatted dates and amounts', () => {
    const src = `
      const a = refuse(\`Exceeds the limit of \${gbp(limit)}\`);
      const b = 'Due on ' + longDate(self.now);
      const c = \`Sent at \${self.now.toISOString()}\`;
      const d = 'Rate ' + (rate / 100).toFixed(2) + '%';
      const e = \`At \${new Intl.DateTimeFormat('en-GB').format(x)}\`;
      const ok1 = 'Out of stock';
      const ok3 = { reason: 'Exceeds the daily limit', limit };
    `;
    const found = lintRuntimeText(src, 'x.ts');
    expect(found.map((f) => [f.line, f.formatter])).toEqual([[2, 'gbp'], [3, 'longDate'], [4, 'toISOString'], [5, 'toFixed'], [6, 'Intl.DateTimeFormat']]);
  });

  it('flags strings built from names and any other value, by template literal, + or concat', () => {
    const src = `
      const a = NotAParty.create({ reason: \`\${approver.displayName} is not a party\` });
      reasons.push(\`\${data.grantee.displayName} claims an adjustment\`);
      const b = { description: 'Royalty for ' + period };
      const c = 'Order for '.concat(reference);
      const d = { reference: \`Release of \${orderId}\` };
      const ok = 'A fixed ' + 'reason';
    `;
    expect(lintRuntimeText(src, 'x.ts').map((f) => [f.line, f.value])).toEqual([
      [2, 'approver.displayName'], [3, 'data.grantee.displayName'], [4, 'period'], [5, 'reference'], [6, 'orderId'],
    ]);
  });

  it('exempts ids and keys, map keys and Fault messages, by a narrow rule', () => {
    const src = `
      const order = { orderId: \`\${workId}/order/\${id}\`, lineId: \`\${orderId}/release\`, key: \`\${a}:\${b}\`, ref: \`\${po}/1\` };
      const approvalId = \`\${order.requestRef}/release\`;
      next.effectId = \`\${x}/\${y}\`;
      const consentApprovalIdOf = (instanceId: string): string => \`\${instanceId}/consent\`;
      function requestKey(a: string) { return \`\${a}/request\`; }
      state.byId[\`\${a}/\${b}\`] = 1;
      seen.get(\`\${a}/\${b}\`);
      throw new Error(\`No order \${orderId}\`);
      const otherHoldId = flag ? \`\${a}/x\` : \`\${a}/y\`;
      const label = { name: \`\${a}/x\` };
    `;
    expect(lintRuntimeText(src, 'x.ts').map((f) => f.line)).toEqual([11]);
  });

  it("lints logic.ts and the helpers it reaches, not a text template's helpers or a helper only formulas use", () => {
    mkdirSync(join(repoPath(), 'out'), { recursive: true });
    const dir = mkdtempSync(join(repoPath(), 'out', 'lint-'));
    const template = (name: string, files: Record<string, string>) => {
      for (const [p, text] of Object.entries(files)) {
        mkdirSync(join(dir, name, 'logic'), { recursive: true });
        writeFileSync(join(dir, name, p), text);
      }
      return join(dir, name);
    };
    const runtime = template('runtime', {
      'logic/logic.ts': "import { used } from './helpers.js';\nexport default used;\n",
      'logic/helpers.ts': [
        'const inner = (n: string) => `Hello ${n}`;',
        'export const used = (n: string) => inner(n);',
        'export const formulaOnly = (n: string) => `Dear ${n}`;',
      ].join('\n'),
    });
    expect(lintTemplate(runtime, dir).map((f) => [f.file, f.line])).toEqual([['runtime/logic/helpers.ts', 1]]);
    const text = template('text', { 'logic/helpers.ts': 'export const f = (n: string) => `Dear ${n}`;\n' });
    expect(lintTemplate(text, dir)).toEqual([]);
    rmSync(dir, { recursive: true });
  });
});
