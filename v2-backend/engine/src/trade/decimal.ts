export const DECIMAL_PLACES = 8;
export const SCALE = 10n ** BigInt(DECIMAL_PLACES); // 100_000_000n

const DECIMAL_REGEX = /^\d+(\.\d+)?$/;

/**
 * Parses a positive or zero decimal string/number into fixed-point BigInt scaled by 10^8.
 * Rejects scientific notation, negative numbers, NaN, Infinity, or precision > 8 decimals.
 */
export function toScaled(value: string | number): bigint {
  const raw = typeof value === "number" ? formatNumberToDecimalString(value) : value.trim();
  if (!DECIMAL_REGEX.test(raw)) {
    throw new Error(`Invalid decimal value: "${value}"`);
  }

  const [intPart, fracPart = ""] = raw.split(".");
  if (fracPart.length > DECIMAL_PLACES) {
    throw new Error(`Precision exceeds ${DECIMAL_PLACES} decimal places: "${value}"`);
  }

  const paddedFrac = fracPart.padEnd(DECIMAL_PLACES, "0");
  return BigInt(intPart) * SCALE + BigInt(paddedFrac);
}

function formatNumberToDecimalString(value: number): string {
  if (!Number.isFinite(value) || value < 0) {
    throw new Error(`Invalid numeric value: ${value}`);
  }
  // Avoid scientific notation for small numbers and eliminate float noise beyond 8 decimals
  const fixed = value.toFixed(DECIMAL_PLACES);
  return fixed.replace(/\.?0+$/, "") || "0";
}

/**
 * Converts a fixed-point BigInt (scaled by 10^8) to a canonical trimmed decimal string.
 */
export function fromScaled(value: bigint): string {
  const isNegative = value < 0n;
  const abs = isNegative ? -value : value;
  const intPart = abs / SCALE;
  const fracPart = abs % SCALE;

  if (fracPart === 0n) {
    return `${isNegative ? "-" : ""}${intPart.toString()}`;
  }

  const fracStr = fracPart.toString().padStart(DECIMAL_PLACES, "0").replace(/0+$/, "");
  return `${isNegative ? "-" : ""}${intPart.toString()}.${fracStr}`;
}

export function fromScaledNumber(value: bigint): number {
  return Number(fromScaled(value));
}

/**
 * Exact floor multiplication of two 10^8-scaled values: floor((a * b) / 10^8).
 */
export function mulScaledFloor(a: bigint, b: bigint): bigint {
  return (a * b) / SCALE;
}

/**
 * Exact ceiling multiplication of two 10^8-scaled values: ceil((a * b) / 10^8).
 * Used when reserving quote currency so locked funds always cover execution cost.
 */
export function mulScaledCeil(a: bigint, b: bigint): bigint {
  const product = a * b;
  if (product === 0n) return 0n;
  return (product + SCALE - 1n) / SCALE;
}

export function minBigInt(a: bigint, b: bigint): bigint {
  return a < b ? a : b;
}
