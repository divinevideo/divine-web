const relativeTimeFormatter = new Intl.RelativeTimeFormat('en', { numeric: 'always' });
const shortDateFormatter = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
});

const MINUTE_SECONDS = 60;
const HOUR_SECONDS = 60 * MINUTE_SECONDS;
const DAY_SECONDS = 24 * HOUR_SECONDS;
const MONTH_SECONDS = 30 * DAY_SECONDS;
const YEAR_SECONDS = 365 * DAY_SECONDS;

function toValidDate(input: Date | number): Date | null {
  const date = input instanceof Date ? input : new Date(input);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function formatDistanceToNow(
  input: Date | number,
  options?: { addSuffix?: boolean },
): string {
  const date = toValidDate(input);
  if (!date) return '';

  const diffSeconds = Math.round((date.getTime() - Date.now()) / 1000);
  const absSeconds = Math.abs(diffSeconds);
  const sign = diffSeconds <= 0 ? -1 : 1;
  const addSuffix = options?.addSuffix ?? false;

  if (absSeconds < 45) {
    if (!addSuffix) return 'less than a minute';
    return sign < 0 ? 'less than a minute ago' : 'in less than a minute';
  }

  let value: number;
  let unit: Intl.RelativeTimeFormatUnit;

  if (absSeconds < 45 * MINUTE_SECONDS) {
    value = Math.max(1, Math.round(absSeconds / MINUTE_SECONDS));
    unit = 'minute';
  } else if (absSeconds < 22 * HOUR_SECONDS) {
    value = Math.max(1, Math.round(absSeconds / HOUR_SECONDS));
    unit = 'hour';
  } else if (absSeconds < 26 * DAY_SECONDS) {
    value = Math.max(1, Math.round(absSeconds / DAY_SECONDS));
    unit = 'day';
  } else if (absSeconds < 11 * MONTH_SECONDS) {
    value = Math.max(1, Math.round(absSeconds / MONTH_SECONDS));
    unit = 'month';
  } else {
    value = Math.max(1, Math.round(absSeconds / YEAR_SECONDS));
    unit = 'year';
  }

  if (addSuffix) {
    return relativeTimeFormatter.format(sign * value, unit);
  }

  return `${value} ${unit}${value === 1 ? '' : 's'}`;
}

export function formatShortDate(input: Date | number): string {
  const date = toValidDate(input);
  if (!date) return '';
  return shortDateFormatter.format(date);
}
