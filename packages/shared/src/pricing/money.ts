// Cents-based money math to avoid float drift. All amounts are stored as
// strings in Postgres NUMERIC(12,2) and converted to bigint cents inside
// the pure pricing functions.

export type MoneyCents = bigint;

export function toCents(value: string | number): MoneyCents {
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error(`invalid money value: ${value}`);
    return BigInt(Math.round(value * 100));
  }
  const trimmed = value.trim();
  const negative = trimmed.startsWith('-');
  const body = negative ? trimmed.slice(1) : trimmed;
  const parts = body.split('.');
  if (parts.length > 2) {
    throw new Error(`invalid money string: ${value}`);
  }
  const whole = parts[0];
  const frac = parts[1] ?? '';
  if (!whole || !/^\d+$/.test(whole) || (frac && !/^\d+$/.test(frac))) {
    throw new Error(`invalid money string: ${value}`);
  }
  const padded = (frac + '00').slice(0, 2);
  const cents = BigInt(whole) * 100n + BigInt(padded);
  return negative ? -cents : cents;
}

export function fromCents(cents: MoneyCents): string {
  const negative = cents < 0n;
  const abs = negative ? -cents : cents;
  const whole = abs / 100n;
  const frac = abs % 100n;
  const fracStr = frac.toString().padStart(2, '0');
  return `${negative ? '-' : ''}${whole.toString()}.${fracStr}`;
}

export function maxCents(a: MoneyCents, b: MoneyCents): MoneyCents {
  return a > b ? a : b;
}
