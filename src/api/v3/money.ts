/**
 * Prices of API v3. v3 counts money in integer minor units of ISO 4217 (50000
 * is 500 EUR, 500 JPY is 500, 500 KWD is 500000); tools take and return major
 * units. The two meet here and nowhere else, so a currency that is missing or
 * malformed stops the call: a guessed number of decimals would change the
 * price 10 or 100 times.
 */
import { AltegioApiError } from '../../utils/errors.js';
import {
  isoExponent,
  majorOf,
  moneyInput,
  MoneyInputError,
  moneyOf,
} from '../money.js';

/** The ISO code, or an error: without it an amount has no meaning. */
export function knownCurrency(currency: string): string {
  if (typeof currency === 'string' && /^[A-Z]{3}$/.test(currency)) {
    return currency;
  }
  throw new AltegioApiError(
    'Altegio did not report a valid currency for this location, so prices cannot be converted. Do not guess them; check the currency in the location settings in Altegio.',
    502
  );
}

/** A price v3 reported, in major units; null is an open bound. */
export function majorFromMinor(
  minor: number | null,
  currency: string
): number | null {
  if (minor === null) return null;
  const exponent = isoExponent(knownCurrency(currency));
  if (!Number.isSafeInteger(minor)) {
    throw new AltegioApiError(
      'Altegio reported a price that is not a whole number of minor units, so it cannot be shown.',
      502
    );
  }
  return majorOf({ minor, exponent, currency });
}

/**
 * A price a caller wrote, in the minor units v3 takes. Refused when the
 * currency cannot carry it exactly: 10.5 JPY, or the third decimal of KWD,
 * which Altegio does not store.
 */
export function minorFromMajor(
  major: number | null,
  currency: string,
  field: string
): number | null {
  if (major === null) return null;
  const exponent = isoExponent(knownCurrency(currency));
  moneyInput(major, currency, field);
  const { minor } = moneyOf(major, currency, exponent);
  if (!Number.isSafeInteger(minor)) {
    throw new MoneyInputError(`${field} ${major} is too large.`);
  }
  return minor;
}
