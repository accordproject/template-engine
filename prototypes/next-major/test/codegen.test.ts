/**
 * The types generator (src/tooling/codegen.ts) over models and templates
 * that are not the engine's own.
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { baseModelFiles, modelsFor } from '@accordproject/template-engine';
import { REPO_ROOT, repoModelFiles, repoPath } from '../src/engine/models.js';
import { generateTypes } from '../src/tooling/codegen.js';

const root = repoPath('out', 'codegen-elsewhere');
afterAll(() => rmSync(root, { recursive: true, force: true }));

const stockApi = `namespace org.test.stock.api@1.0.0
import org.accordproject.runtime@1.0.0.{Fact}
concept StockLevel extends Fact {
  o Integer quantity
}
`;
const orderModel = `namespace org.test.order@1.0.0
import org.accordproject.templatedata@1.0.0.{TemplateData}
concept OrderData extends TemplateData {
  o String item
}
`;

const write = (path: string, text: string) => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
};

describe('the types generator', () => {
  it('gives the engine its own types module, byte for byte', () => {
    const text = generateTypes({ models: modelsFor(repoModelFiles()), root: REPO_ROOT, engineImport: { factories: '../engine/factories.js', self: '../engine/self.js' } });
    expect(text).toBe(readFileSync(repoPath('src/generated/types.ts'), 'utf8'));
  });

  it('generates for another repository: its models, its templates and its way of importing the engine', () => {
    write('contracts/order/package.json', JSON.stringify({
      name: 'order', version: '1.0.0',
      accordproject: {
        implements: [], slots: {},
        reads: { stock: { interface: 'org.test.stock.api@1.0.0', fact: 'StockLevel', optional: true } },
        documents: { terms: { template: { hash: 'UNPINNED', name: 'order', version: '1.0.0' } } },
      },
    }));
    write('contracts/order/model/model.cto', orderModel);
    const models = modelsFor([...baseModelFiles(), { path: 'interfaces/stock.cto', cto: stockApi }, { path: 'contracts/order/model/model.cto', cto: orderModel }]);
    const options = { models, root, engineImport: { factories: 'the-engine/factories', self: 'the-engine' } };

    const text = generateTypes({ ...options, templates: 'contracts/*/package.json' });
    expect(text).toContain("registerSupertypes } from 'the-engine/factories';");
    expect(text).toContain("TextDocumentHandle } from 'the-engine';");
    expect(text).toContain('export interface IOrderData');
    expect(text).toMatch(/export type OrderFacts = \{\n  readonly stock: org_test_stock_api_v1_0_0\.IStockLevel \| undefined;/);
    expect(text).toContain('export type OrderDocuments = {');

    const without = generateTypes(options);
    expect(without).toContain('export interface IOrderData');
    expect(without).not.toMatch(/OrderFacts|OrderDocuments/);
  });
});
