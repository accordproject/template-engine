import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import os from 'os';
import path from 'path';
import { Template } from '@accordproject/cicero-core';
import { TemplateArchiveProcessor } from '../src';

const namespace = 'org.example@0.0.1';
const executionTime = '2026-01-01T00:00:00.000Z';
const requestTime = '2025-12-31T19:00:00-05:00';
const data = {
    $class: namespace + '.TemplateModel',
    $identifier: 'billing-test',
    clauseId: 'billing-test',
    name: 'Synthetic billing',
};
const baseRequest = { $class: namespace + '.ChargeRequest', $timestamp: requestTime };
const rate = { $class: namespace + '.Rate' };

describe('trigger request defaults (#281)', () => {
    let directory: string;
    let processor: TemplateArchiveProcessor;
    let state: object;

    beforeAll(async () => {
        directory = mkdtempSync(path.join(os.tmpdir(), 'template-engine-request-defaults-'));
        const fixture = path.join(directory, 'template');
        cpSync('test/archives/inherited-init', fixture, { recursive: true });
        writeFileSync(path.join(fixture, 'model', 'model.cto'), model);
        writeFileSync(path.join(fixture, 'logic', 'logic.ts'), logic);
        processor = new TemplateArchiveProcessor(await Template.fromDirectory(fixture, { offline: true }));
        ({ state } = await processor.init(data, executionTime));
    });

    afterAll(() => {
        rmSync(directory, { recursive: true, force: true });
    });

    test.each([
        ['omitted defaults', baseRequest],
        ['explicit defaults', { ...baseRequest, amount: 50, billable: true, currency: 'USD' }],
    ])('produces the default charge, event amount and balance with %s', async (_name, request) => {
        const { result, events, state: nextState } = await processor.trigger(data, request, state, executionTime);
        expect(result).toMatchObject({
            charged: 50,
            memoPresent: false,
        });
        expect(JSON.parse((result as { seen: string }).seen)).toEqual({
            ...baseRequest, amount: 50, billable: true, currency: 'USD',
        });
        expect(events).toMatchObject([{ charged: 50 }]);
        expect(nextState).toMatchObject({ total: 50 });
    });

    test('fills nested scalar and DateTime defaults without mutating input or changing supplied dates', async () => {
        const request = Object.freeze({
            ...baseRequest,
            effectiveAt: requestTime,
            rate: Object.freeze({ ...rate }),
            rates: Object.freeze([Object.freeze({ ...rate }), Object.freeze({ ...rate, units: 0, startsAt: requestTime })]),
            ratesByName: Object.freeze({ standard: Object.freeze({ ...rate }) }),
        });
        const original = structuredClone(request);
        const response = await processor.trigger(data, request, state, executionTime);
        expect(JSON.parse((response.result as { seen: string }).seen)).toEqual({
            ...original,
            amount: 50,
            billable: true,
            currency: 'USD',
            rate: { ...rate, units: 3, startsAt: executionTime },
            rates: [{ ...rate, units: 3, startsAt: executionTime }, { ...rate, units: 0, startsAt: requestTime }],
            ratesByName: { standard: { ...rate, units: 3, startsAt: executionTime } },
        });
        expect(request).toEqual(original);
    });

    test('passes through a request that needs no defaults, including falsy values and empty arrays', async () => {
        const request = Object.freeze({
            ...baseRequest, amount: 0, billable: false, currency: '', memo: '', rates: [],
        });
        const response = await processor.trigger(data, request, state, executionTime);
        expect(response.result).toMatchObject({ charged: 0, frozen: true, seen: JSON.stringify(request) });
    });

    test('preserves explicit null while filling omitted defaults', async () => {
        const request = { ...baseRequest, amount: null, currency: null, memo: null, rate: null };
        const response = await processor.trigger(data, request, state, executionTime);
        expect(response.result).toMatchObject({ charged: 0 });
        expect(JSON.parse((response.result as { seen: string }).seen)).toEqual({ ...request, billable: true });
    });

    test('still rejects an invalid request', async () => {
        await expect(processor.trigger(data, { ...baseRequest, amount: '50' }, state, executionTime))
            .rejects.toThrow('Expected value at path `$.amount` to be of type `Integer`');
    });
});

const model = `
namespace org.example@0.0.1

import org.accordproject.contract@0.2.0.Clause from https://models.accordproject.org/accordproject/contract@0.2.0.cto
import org.accordproject.runtime@0.2.0.{Request,Response,State} from https://models.accordproject.org/accordproject/runtime@0.2.0.cto

@template
asset TemplateModel extends Clause {
  o String name
}

scalar Units extends Integer default=3

abstract concept BaseRate {
  o Units units
}

concept Rate extends BaseRate {
  o DateTime startsAt default="2026-01-01T00:00:00Z"
}

map RatesByName {
  o String
  o Rate
}

transaction ChargeRequest extends Request {
  o Integer amount default=50
  o Boolean billable default=true
  o String currency default="USD" optional
  o String memo optional
  o Rate rate optional
  o Rate[] rates optional
  o RatesByName ratesByName optional
  o DateTime effectiveAt optional
}

transaction ChargeResponse extends Response {
  o Integer charged
  o String seen
  o Boolean frozen
  o Boolean memoPresent
}

event ChargeEvent {
  o Integer charged
}

asset Balance extends State {
  o Integer total
}
`;

const logic = `
import type { ITemplateModel, IChargeRequest, IChargeResponse, IChargeEvent, IBalance } from "./generated/org.example@0.0.1";

// @ts-expect-error TemplateLogic is imported by the runtime
class BillingLogic extends TemplateLogic<ITemplateModel, IBalance> {
    async init(data: ITemplateModel) {
        const state: IBalance = {
            $class: 'org.example@0.0.1.Balance',
            $identifier: data.$identifier,
            total: 0,
        };
        return { state };
    }

    async trigger(_data: ITemplateModel, request: IChargeRequest, prior: IBalance, now: string) {
        const charged = request.billable ? (request.amount ?? 0) : 0;
        const result: IChargeResponse = {
            $class: 'org.example@0.0.1.ChargeResponse',
            $timestamp: now,
            charged,
            seen: JSON.stringify(request),
            frozen: Object.isFrozen(request),
            memoPresent: Object.prototype.hasOwnProperty.call(request, 'memo'),
        };
        const event: IChargeEvent = {
            $class: 'org.example@0.0.1.ChargeEvent',
            $timestamp: now,
            charged,
        };
        const state: IBalance = { ...prior, total: prior.total + charged };
        return { result, events: [event], state };
    }
}

export default BillingLogic;
`;
