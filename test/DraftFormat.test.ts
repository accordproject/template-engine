import { getDrafter } from '../src/drafting';
import { TextNumberDraftFormat } from '../src/drafting/DraftFormat';

/* eslint-disable @typescript-eslint/no-explicit-any */

describe('number format', ()=>{
    test('should format integer to number', ()=>{
        const drafter:any=getDrafter('Integer');
        expect(drafter(123)).toBe('123');
    });
    test('should format long to number', ()=>{
        const drafter:any=getDrafter('Long');
        expect(drafter(123)).toBe('123');
    });
    test('should format double to number', ()=>{
        const drafter:any=getDrafter('Integer');
        expect(drafter(123.123)).toBe('123.123');
    });
    test('should format integer to words', ()=>{
        const drafter:any=getDrafter('Integer');
        expect(drafter(123, TextNumberDraftFormat)).toBe('One Hundred Twenty Three');
        expect(drafter(123456, TextNumberDraftFormat)).toBe('One Lakh Twenty Three Thousand Four Hundred Fifty Six');
    });
    test('should group a negative integer without a separator after the sign', ()=>{
        const drafter:any=getDrafter('Integer');
        expect(drafter(-123, '0,0')).toBe('-123');
        expect(drafter(-999, '0,0')).toBe('-999');
        expect(drafter(-123456, '0,0')).toBe('-123,456');
        expect(drafter(-1234, '0,0')).toBe('-1,234');
    });
    test('should group a negative long without a separator after the sign', ()=>{
        const drafter:any=getDrafter('Long');
        expect(drafter(-123456, '0,0')).toBe('-123,456');
    });
    test('should group a negative double without a separator after the sign', ()=>{
        const drafter:any=getDrafter('Double');
        expect(drafter(-123, '0,0.00')).toBe('-123.00');
        expect(drafter(-123456.78, '0,0.00')).toBe('-123,456.78');
        expect(drafter(-1234.5, '0,0.00')).toBe('-1,234.50');
    });
    test('should still group positive numbers', ()=>{
        expect((getDrafter('Integer') as any)(123456, '0,0')).toBe('123,456');
        expect((getDrafter('Double') as any)(123456.78, '0,0.00')).toBe('123,456.78');
    });
    test('should format double with decimal-only formats', ()=>{
        const drafter:any=getDrafter('Double');
        expect(drafter(80, '0.00')).toBe('80.00');
        expect(drafter(60, '0.00')).toBe('60.00');
        expect(drafter(-80.5, '0.00')).toBe('-80.50');
        expect(drafter(1234.5, '0.00')).toBe('1234.50');
        expect(drafter(1234567.891, '0.00')).toBe('1234567.89');
        expect(drafter(1234.5678, '0.000')).toBe('1234.568');
        expect(drafter(0.0725, '0.0000')).toBe('0.0725');
        expect(drafter(80, '0,00')).toBe('80,00');
        expect(drafter(1234.5, '$0.00')).toBe('$1234.50');
        expect(drafter(1234567, '0.0')).toBe('1.234.567');
        expect(drafter(30, '0')).toBe('30');
        expect(drafter(-30, '0')).toBe('-30');
        expect((getDrafter('Integer') as any)(30, '0')).toBe('30');
        expect((getDrafter('Integer') as any)(1234, '0')).toBe('1234');
        expect((getDrafter('Integer') as any)(1234, '0,0.00')).toBe('1,234.00');
        expect((getDrafter('Long') as any)(1234, '0,0.00')).toBe('1,234.00');
        expect((getDrafter('Integer') as any)(1234, '0.00')).toBe('1234.00');
        expect(drafter(1234.5, '0,0.00 (10 days)')).toBe('1,234.50 (10 days)');
        expect(drafter(1234.5, '0,0.00 (0 days)')).toBe('1,234.50 (0 days)');
        expect((getDrafter('Integer') as any)(1234, '0,0.00 (10 days)')).toBe('1,234.00 (10 days)');
        expect((getDrafter('org.accordproject.money@0.3.0.MonetaryAmount') as any)({ doubleValue: 1234.5, currencyCode: 'USD' }, '0,0.00 (10 days)')).toBe('1,234.50 (10 days)');
    });
    test('should format double to words', ()=>{
        const drafter:any=getDrafter('Double');
        expect(drafter(123.045, TextNumberDraftFormat)).toBe('One Hundred Twenty Three Point Zero Four Five');
        expect(drafter(1234.045, TextNumberDraftFormat)).toBe('One Thousand Two Hundred Thirty Four Point Zero Four Five');
    });
});
