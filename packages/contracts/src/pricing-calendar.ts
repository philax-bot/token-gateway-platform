export const PRICING_CALENDAR_SOURCES={manual:'手动导入',holiday_cn:'holiday-cn（中国大陆）',shuyz:'ShuYZ 节假日日历（中国大陆）'} as const;
export type PricingCalendarSource=keyof typeof PRICING_CALENDAR_SOURCES;
export interface PricingCalendarDay {date:string;kind:'holiday'|'makeup';name:string}
export interface PricingCalendarYear {
  year:number;version:string;source:PricingCalendarSource;reference:string|null;
  fetchedAt:string;days:PricingCalendarDay[];publishedAt?:string;
}
export interface PricingCalendar {
  id:string;name:string;source:PricingCalendarSource;syncDays:number;autoPublish:boolean;
  published:Record<number,PricingCalendarYear>;drafts:Record<number,PricingCalendarYear>;
  lastSyncAt?:string;lastFullSyncAt?:string|null;lastAnnualSyncOn?:string;syncMessage?:string;
}
export type PublishedPricingCalendar=Pick<PricingCalendar,'id'|'published'>;
export type PricingCalendarOption=Pick<PricingCalendar,'id'|'name'>;
export interface PricingCalendarReminder {year:number;published:number;pending:number;missing:number}
