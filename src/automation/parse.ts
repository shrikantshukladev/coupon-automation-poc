import type { RunStatus } from '../types.ts';

/**
 * Parse a displayed price in any common format:
 * "$1,234.56", "₹1,499.00", "129,00 €", "1.234,56 €", "USD 60".
 */
export function parsePrice(text: string | null | undefined): number | null {
  if (!text) return null;
  let s = text.replace(/[^\d.,-]/g, '');
  if (!/\d/.test(s)) return null;
  const lastComma = s.lastIndexOf(',');
  const lastDot = s.lastIndexOf('.');
  if (lastComma > -1 && lastDot > -1) {
    // Whichever separator comes last is the decimal separator.
    s = lastComma > lastDot ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
  } else if (lastComma > -1) {
    // Only commas: decimal if exactly 2 digits follow the last one ("129,00").
    s = /,\d{2}$/.test(s) ? s.replace(/,(?=\d{2}$)/, '.').replace(/,/g, '') : s.replace(/,/g, '');
  }
  const n = Number.parseFloat(s);
  return Number.isFinite(n) ? n : null;
}

const CONDITIONAL_RE =
  /minimum|min\.? (spend|order)|spend at least|at least|only valid for|new customers?|first order|members?|not eligible|eligible items|exclud/i;
const EXPIRED_RE = /expired|no longer (valid|active)|has ended/i;
export const BOT_WALL_RE = /verify you are human|captcha|checking your browser|access denied|unusual traffic|just a moment|connection needs to be verified/i;

export interface Classification {
  status: Extract<RunStatus, 'VALID' | 'INVALID' | 'CONDITIONAL'>;
  reason: string;
}

/** Decide the outcome from the page evidence (totals + message). */
export function classify(input: {
  totalBefore: number;
  totalAfter: number | null;
  successShown: boolean;
  message: string;
}): Classification {
  const dropped = input.totalAfter !== null && input.totalAfter < input.totalBefore - 0.001;
  if (dropped) return { status: 'VALID', reason: input.successShown ? 'APPLIED' : 'TOTAL_DROPPED' };
  if (input.successShown) return { status: 'VALID', reason: 'APPLIED_NO_PRICE_CHANGE' };
  if (EXPIRED_RE.test(input.message)) return { status: 'INVALID', reason: 'EXPIRED' };
  if (CONDITIONAL_RE.test(input.message)) return { status: 'CONDITIONAL', reason: /spend|minimum|order/i.test(input.message) && !/first order/i.test(input.message) ? 'MIN_SPEND' : 'RESTRICTED' };
  return { status: 'INVALID', reason: 'NOT_VALID' };
}
