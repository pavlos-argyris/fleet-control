import { addCalendarDays, athensNowParts, calendarDaysDiff } from '../insurance/insurance-status.js';

export { addCalendarDays, athensNowParts, calendarDaysDiff };

export const BEFORE_THRESHOLDS = [
  { days: 30, kind: 'before_30d', label: 'σε 30 ημέρες' },
  { days: 15, kind: 'before_15d', label: 'σε 15 ημέρες' },
  { days: 7, kind: 'before_7d', label: 'σε 7 ημέρες' },
  { days: 1, kind: 'before_1d', label: 'αύριο' }
];

export function isPolicyOverdueNow(policy, athensNow) {
  if (athensNow.date > policy.endDate) return true;
  if (athensNow.date === policy.endDate && policy.endTime && athensNow.time >= policy.endTime) {
    return true;
  }
  return false;
}

export function classifyBeforeThreshold(daysUntilDue) {
  return BEFORE_THRESHOLDS.find(t => t.days === daysUntilDue) || null;
}
