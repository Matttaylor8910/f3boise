import * as moment from 'moment';

/** When a channel last heard something, the way a message list says it. */
export function shortWhen(ts: number): string {
  if (!ts) return '';
  const at = moment.unix(ts);
  const now = moment();
  if (at.isSame(now, 'day')) return at.format('h:mm A');
  if (at.isSame(now.clone().subtract(1, 'day'), 'day')) return 'Yesterday';
  if (now.diff(at, 'days') < 6) return at.format('ddd');
  return at.format('MMM D');
}

/** The heading over a day's messages. */
export function dayLabel(ts: number): string {
  const at = moment.unix(ts);
  const now = moment();
  if (at.isSame(now, 'day')) return 'Today';
  if (at.isSame(now.clone().subtract(1, 'day'), 'day')) return 'Yesterday';
  return at.format(at.isSame(now, 'year') ? 'dddd, MMM D' : 'MMM D, YYYY');
}
