export function formatClp(amountClp: number): string {
  const rounded = Math.round(Number.isFinite(amountClp) ? amountClp : 0);
  const absFormatted = Math.abs(rounded)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return rounded < 0 ? `-$${absFormatted}` : `$${absFormatted}`;
}

export function formatCurrencyAmount(amount: number, currency: string): string {
  const code = (currency || 'CLP').toUpperCase();
  if (code === 'CLP') {
    return formatClp(amount);
  }
  const safe = Number.isFinite(amount) ? amount : 0;
  const formatted = safe.toLocaleString('en-US', {
    minimumFractionDigits: Number.isInteger(safe) ? 0 : 2,
    maximumFractionDigits: 2,
  });
  return `${formatted} ${code}`;
}

export function todayIsoUtc(): string {
  return new Date().toISOString().slice(0, 10);
}

export function currentMonthIsoUtc(): string {
  return new Date().toISOString().slice(0, 7);
}
