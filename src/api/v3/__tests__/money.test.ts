/**
 * Tool prices ↔ the minor units of API v3. A wrong number of decimals changes
 * a price 10 or 100 times, so every row runs both ways.
 */
import { isoExponent, MoneyInputError } from '../../money.js';
import { majorFromMinor, minorFromMajor } from '../money.js';

describe('isoExponent', () => {
  it.each([
    ['EUR', 2],
    ['JPY', 0],
    // `currencyExponent` caps this one at the two decimals Altegio stores.
    ['KWD', 3],
    ['CLF', 4],
  ])('%s counts %i decimals', (currency, exponent) => {
    expect(isoExponent(currency)).toBe(exponent);
  });
});

describe('prices in major units and in minor units', () => {
  it.each([
    ['EUR', 550.5, 55050],
    ['EUR', 1.15, 115],
    ['EUR', 500, 50000],
    ['EUR', 0.29, 29],
    ['JPY', 500, 500],
    ['KWD', 1.5, 1500],
    ['KWD', 1.25, 1250],
    ['KWD', 500, 500000],
    ['EUR', 0, 0],
    ['JPY', 0, 0],
    ['KWD', 0, 0],
    // The largest amount API v3 takes.
    ['EUR', 999_999_999_999.99, 99_999_999_999_999],
  ])('%s %d is %d minor units', (currency, major, minor) => {
    expect(minorFromMajor(major, currency, 'price_min')).toBe(minor);
    expect(majorFromMinor(minor, currency)).toBe(major);
  });

  it.each(['EUR', 'JPY', 'KWD'])('%s keeps an open bound open', (currency) => {
    expect(minorFromMajor(null, currency, 'price_max')).toBeNull();
    expect(majorFromMinor(null, currency)).toBeNull();
  });

  it.each([
    ['JPY', 10.5, 'whole numbers'],
    // Altegio stores two decimals, so v3 takes only multiples of 10 here.
    ['KWD', 1.255, 'at most 2 decimals'],
    ['EUR', 1.005, 'at most 2 decimals'],
  ])('refuses %s %d instead of rounding it', (currency, major, allowed) => {
    const convert = () => minorFromMajor(major, currency, 'price_min');
    expect(convert).toThrow(MoneyInputError);
    expect(convert).toThrow(`price_min ${major}`);
    expect(convert).toThrow(allowed);
  });

  it('reads an amount Altegio could not have taken as it is', () => {
    expect(majorFromMinor(1255, 'KWD')).toBe(1.255);
  });

  it.each(['', 'E', 'EURO', 'jpy', ' EUR', '€'])(
    'does not guess the decimals of the currency "%s"',
    (currency) => {
      expect(() => minorFromMajor(500, currency, 'price_min')).toThrow(
        /currency/
      );
      expect(() => majorFromMinor(500, currency)).toThrow(/currency/);
    }
  );

  it('refuses a currency that is missing from the answer', () => {
    const missing = undefined as unknown as string;
    expect(() => minorFromMajor(500, missing, 'price_min')).toThrow(/currency/);
    expect(() => majorFromMinor(500, missing)).toThrow(/currency/);
  });

  it('refuses an amount too large to count exactly', () => {
    expect(() => minorFromMajor(1e14, 'EUR', 'price_min')).toThrow(
      MoneyInputError
    );
    expect(() => majorFromMinor(2 ** 53, 'EUR')).toThrow(/price/);
  });

  it.each([10.5, NaN, '500'])('refuses %p as minor units', (minor) => {
    expect(() => majorFromMinor(minor as number, 'EUR')).toThrow(/price/);
  });
});
