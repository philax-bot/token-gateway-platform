import type {PublishedPricingCalendar} from './pricing-calendar.js';

export const PRICING_WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const;
export type PricingWeekday = typeof PRICING_WEEKDAYS[number];
export const PRICING_WEEKDAY_LABELS: Record<PricingWeekday,string> = {
  Mon:'周一', Tue:'周二', Wed:'周三', Thu:'周四', Fri:'周五', Sat:'周六', Sun:'周日',
};

export interface TimePricing {
  basis?:'off_peak';
  dayMode?:'weekly'|'workdays'|'daily';
  calendarId?:string;
  missingCalendar?:'weekly'|'off_peak'|'unavailable';
  timeZone: string;
  weekdays: PricingWeekday[];
  peakHours: {start: string; end: string}[];
  offPeakDates: string[];
  peakMultiplier: number;
  offPeakMultiplier: number;
}

export interface PricingWindow {
  band: 'peak' | 'off_peak';
  timeZone: string;
  calendarVersion?:string;
  calendarMissing?:boolean;
}

export const DEEPSEEK_TIME_PRICING: TimePricing = {
  timeZone: 'Asia/Shanghai',
  weekdays: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'],
  peakHours: [{start: '09:00', end: '12:00'}, {start: '14:00', end: '18:00'}],
  offPeakDates: [],
  peakMultiplier: 1,
  offPeakMultiplier: 0.5,
};

export function pricingWindow(pricing: TimePricing, at: Date, calendars:readonly PublishedPricingCalendar[]=[]): PricingWindow & {multiplier: number;unavailable?:boolean} {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: pricing.timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
    weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(at);
  const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
  const date = `${values.year}-${values.month}-${values.day}`;
  const time = `${values.hour}:${values.minute}`;
  const year=calendars.find(calendar=>calendar.id===pricing.calendarId)?.published[Number(values.year)];
  const calendarMissing=!!pricing.calendarId&&!year;
  const holiday=year?.days.find(day=>day.date===date)?.kind;
  const weekday=values.weekday as PricingWeekday;
  const regularDay=pricing.dayMode==='daily'||(pricing.dayMode==='workdays'?PRICING_WEEKDAYS.slice(0,5):pricing.weekdays).includes(weekday);
  const eligible=holiday==='makeup'&&pricing.dayMode==='workdays'||regularDay&&holiday!=='holiday';
  const withinHours=pricing.peakHours.some(({start,end})=>start<=time&&time<end);
  const manualOff=pricing.offPeakDates.includes(date);
  const dependsOnCalendar=withinHours&&!manualOff&&(regularDay||pricing.dayMode==='workdays');
  const fallback=calendarMissing&&dependsOnCalendar?pricing.missingCalendar??'off_peak':undefined;
  const peak=withinHours&&!manualOff&&eligible&&(!fallback||fallback==='weekly');
  return {band:peak?'peak':'off_peak',timeZone:pricing.timeZone,multiplier:peak?pricing.peakMultiplier:pricing.offPeakMultiplier,
    ...(year?{calendarVersion:year.version}:{}),...(calendarMissing?{calendarMissing}:{}),...(fallback==='unavailable'?{unavailable:true}:{})};
}
