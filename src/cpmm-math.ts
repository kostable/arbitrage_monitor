import Decimal from 'decimal.js';

/**
 * Constant-product output for a single swap, including the pool's swap fee.
 *
 *   amountOut = (amountIn * (1 - fee) * reserveOut) /
 *               (reserveIn + amountIn * (1 - fee))
 *
 * All inputs are Decimals in human units (after dividing by 10^decimals).
 * Returns the amount of `out` token received.
 */
export function cpmmOut(
  amountIn: Decimal,
  reserveIn: Decimal,
  reserveOut: Decimal,
  feeRate: Decimal,
): Decimal {
  if (amountIn.lte(0) || reserveIn.lte(0) || reserveOut.lte(0)) {
    return new Decimal(0);
  }
  const inAfterFee = amountIn.mul(new Decimal(1).sub(feeRate));
  return inAfterFee.mul(reserveOut).div(reserveIn.plus(inAfterFee));
}
