import { joinList } from '../src/TypeScriptRuntime';

describe('joinList', () => {
    const data = ['AB', '12', 'CD'];

    test('respects an explicitly empty separator', () => {
        expect(joinList(data, { separator: '' }, {
            locale: 'en-US'
        })).toBe('AB12CD');
    });

    test('respects a non-empty separator', () => {
        expect(joinList(data, { separator: '-' }))
            .toBe('AB-12-CD');
    });

    test('uses locale formatting when separator is omitted', () => {
        expect(joinList(data, {}, { locale: 'en-US' }))
            .toBe('AB, 12, and CD');
    });
});