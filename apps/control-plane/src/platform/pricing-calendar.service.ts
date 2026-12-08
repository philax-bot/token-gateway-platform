import {BadRequestException,ConflictException,Injectable} from '@nestjs/common';
import {createHash,randomUUID} from 'node:crypto';
import {PRICING_CALENDAR_SOURCES,type PricingCalendar,type PricingCalendarDay,type PricingCalendarReminder,type PricingCalendarSource,type PricingCalendarYear,type WorkspaceState} from '@ai-gateway/contracts';
import {activeMember,operator,pick,text} from './validation';
import {WorkspaceRepository} from './workspace.repository';

const beijingDate=(at:Date)=>new Date(at.getTime()+8*3600000).toISOString().slice(0,10);
const calendarYearNow=()=>Number(beijingDate(new Date()).slice(0,4));
const annualActor='system:pricing-calendar';

export function pricingCalendarReminder(calendars:readonly PricingCalendar[],at=new Date()):PricingCalendarReminder|undefined{
  const today=beijingDate(at),year=Number(today.slice(0,4))+1;
  if(today.slice(5)<'12-01'||today.slice(5)>'12-30')return undefined;
  const counts={year,published:0,pending:0,missing:0};
  for(const calendar of calendars){
    if(calendar.drafts[year])counts.pending++;
    else if(calendar.published[year])counts.published++;
    else counts.missing++;
  }
  return counts;
}

function yearNumber(value:unknown):number{
  if(typeof value!=='number'||!Number.isInteger(value)||value<2000||value>2200)throw new BadRequestException('请输入有效的日历年份。');
  return value;
}

function referenceUrl(value:unknown):string|null{
  if(value==null||value==='')return null;
  if(typeof value!=='string'||value.length>500)throw new BadRequestException('日历依据链接无效。');
  try{
    const url=new URL(value);
    if(url.protocol==='https:'&&!url.username&&!url.password)return url.href;
  }catch{/* Report the invalid field below. */}
  throw new BadRequestException('日历依据须使用有效的 HTTPS 链接。');
}

function calendarYear(year:number,raw:unknown,source:PricingCalendarSource,reference:unknown):PricingCalendarYear{
  if(!Array.isArray(raw)||!raw.length&&source!=='manual'||raw.length>366)throw new BadRequestException('日历日期列表为空或格式无效。');
  const seen=new Set<string>();
  const days=raw.map((item):PricingCalendarDay=>{
    if(!item||typeof item!=='object')throw new BadRequestException('日历日期格式无效。');
    const {date,kind}=item as Partial<PricingCalendarDay>;
    if(typeof date!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(date)||seen.has(date)||!date.startsWith(`${year}-`)||!Number.isFinite(Date.parse(date))||new Date(date).toISOString().slice(0,10)!==date||(kind!=='holiday'&&kind!=='makeup'))throw new BadRequestException('日历含有无效、重复或跨年的日期。');
    seen.add(date);
    return {date,kind,name:text(item.name,'日期名称',50)};
  }).sort((a,b)=>a.date.localeCompare(b.date));
  const link=referenceUrl(reference);
  const version=createHash('sha256').update(JSON.stringify([year,days])).digest('hex').slice(0,20);
  return {year,version,source,reference:link,fetchedAt:new Date().toISOString(),days};
}

const publicSources={
  holiday_cn:(year:number)=>`https://raw.githubusercontent.com/NateScarlet/holiday-cn/master/${year}.json`,
  shuyz:()=>`https://cdn.jsdelivr.net/gh/lanceliao/china-holiday-calender@master/holidayAPI.json`,
};

async function fetchCalendarYear(source:Exclude<PricingCalendarSource,'manual'>,year:number){
  const url=publicSources[source](year);
  const response=await fetch(url,{redirect:'error',signal:AbortSignal.timeout(7000)});
  if(!response.ok)throw new Error('calendar source unavailable');
  const data=await response.json();
  if(source==='holiday_cn'){
    if(data.year!==year||!Array.isArray(data.days))throw new Error('invalid holiday-cn calendar');
    return calendarYear(year,data.days.map((day:{date:string;name:string;isOffDay:boolean})=>({date:day.date,name:day.name,kind:typeof day.isOffDay==='boolean'?(day.isOffDay?'holiday':'makeup'):null})),source,data.papers?.[0]??url);
  }
  const ranges=data.Years?.[year] as {Name:string;StartDate:string;EndDate:string;Duration:number;CompDays:string[];URL?:string}[]|undefined;
  if(!Array.isArray(ranges)||!ranges.length||ranges.length>40)throw new Error('invalid ShuYZ calendar');
  const dayMs=86400000;
  const days=ranges.flatMap(({Name,StartDate,EndDate,Duration,CompDays}):PricingCalendarDay[]=>{
    const start=Date.parse(StartDate),end=Date.parse(EndDate);
    if(!Number.isFinite(start)||!Number.isFinite(end)||!Number.isInteger(Duration)||Duration<1||Duration>366||end-start!==(Duration-1)*dayMs||
      new Date(start).toISOString().slice(0,10)!==StartDate||new Date(end).toISOString().slice(0,10)!==EndDate||!Array.isArray(CompDays)||CompDays.length>20)throw new Error('invalid ShuYZ date range');
    const holidays=Array.from({length:Duration},(_,index)=>({date:new Date(start+index*dayMs).toISOString().slice(0,10),name:Name,kind:'holiday' as const}));
    return [...holidays,...CompDays.map(date=>({date,name:Name,kind:'makeup' as const}))];
  });
  return calendarYear(year,days,source,ranges[0].URL??url);
}

function sameCalendarDays(left:PricingCalendarYear,right:PricingCalendarYear){
  return left.days.length===right.days.length&&left.days.every(({date,kind},index)=>right.days[index].date===date&&right.days[index].kind===kind);
}

function audit(state:WorkspaceState,actorId:string,action:string,calendar:PricingCalendar,detail:Record<string,unknown>,reason=''){
  state.audit.push({id:randomUUID(),actorId,action,objectId:calendar.id,objectName:calendar.name,createdAt:new Date().toISOString(),reason,detail});
}

function publish(state:WorkspaceState,calendar:PricingCalendar,year:PricingCalendarYear,actorId:string,reason=''){
  calendar.published[year.year]={...year,publishedAt:new Date().toISOString()};
  delete calendar.drafts[year.year];
  audit(state,actorId,'pricing.calendar.publish',calendar,{year:year.year,version:year.version,reference:year.reference},reason);
}

@Injectable()
export class PricingCalendarService {
  private readonly syncing=new Set<string>();
  constructor(private readonly repository:WorkspaceRepository){}

  async list(actorId:string){
    const state=await this.repository.readPricingCalendars();
    operator(activeMember(state,actorId));
    return state.pricingCalendars??[];
  }

  save(actorId:string,input:Record<string,unknown>){
    return this.repository.transact(async ({state})=>{
      operator(activeMember(state,actorId));
      const source=input.source as PricingCalendarSource;
      const syncDays=input.syncDays;
      if(typeof source!=='string'||!Object.hasOwn(PRICING_CALENDAR_SOURCES,source)||typeof syncDays!=='number'||!Number.isInteger(syncDays)||syncDays<0||syncDays>30||typeof input.autoPublish!=='boolean')throw new BadRequestException('请核对数据源、同步间隔与发布方式。');
      const calendars=state.pricingCalendars??=[];
      const existing=input.id?pick(calendars,input.id,'calendar'):undefined;
      if(!existing&&calendars.length>=20)throw new BadRequestException('最多维护 20 份计费日历。');
      const calendar=existing??{id:randomUUID(),published:{},drafts:{}} as PricingCalendar;
      if(existing&&existing.source!==source){calendar.lastSyncAt=undefined;calendar.lastFullSyncAt=undefined;calendar.lastAnnualSyncOn=undefined;calendar.syncMessage=undefined;}
      Object.assign(calendar,{name:text(input.name,'日历名称',60),source,syncDays:source==='manual'?0:syncDays,autoPublish:source!=='manual'&&input.autoPublish});
      if(!existing)calendars.push(calendar);
      audit(state,actorId,'pricing.calendar.save',calendar,{source,syncDays:calendar.syncDays,autoPublish:calendar.autoPublish});
      return calendar;
    });
  }

  importYear(actorId:string,id:string,input:Record<string,unknown>){
    const year=calendarYear(yearNumber(input.year),input.days,'manual',input.reference);
    return this.repository.transact(async ({state})=>{
      operator(activeMember(state,actorId));
      const calendar=pick(state.pricingCalendars??[],id,'calendar');
      calendar.drafts[year.year]=year;
      audit(state,actorId,'pricing.calendar.import',calendar,{year:year.year,version:year.version});
      return calendar;
    });
  }

  publishYear(actorId:string,id:string,input:Record<string,unknown>){
    const year=yearNumber(input.year);
    return this.repository.transact(async ({state})=>{
      operator(activeMember(state,actorId));
      const calendar=pick(state.pricingCalendars??[],id,'calendar'),draft=calendar.drafts[year];
      if(!draft&&calendar.published[year]?.version===input.version)return calendar;
      if(!draft||draft.version!==input.version)throw new ConflictException('待核对版本已更新，请刷新并核对最新日期。');
      publish(state,calendar,draft,actorId);
      return calendar;
    });
  }

  async syncNow(actorId:string,id:string,year?:unknown){
    const before=await this.list(actorId);
    const calendar=pick(before,id,'calendar');
    if(calendar.source==='manual')throw new BadRequestException('手动日历请使用导入功能。');
    const target=year==='current'?calendarYearNow():year==='next'?calendarYearNow()+1:year;
    return this.sync(calendar,actorId,target===undefined?undefined:[yearNumber(target)]);
  }

  async syncDue(calendars:readonly PricingCalendar[]){
    const today=beijingDate(new Date()),year=Number(today.slice(0,4)),nextYear=year+1;
    const december=today.slice(5,7)==='12';
    for(const calendar of calendars){
      const lastFullSyncAt=calendar.lastFullSyncAt===undefined?calendar.lastSyncAt:calendar.lastFullSyncAt;
      const publicSource=calendar.source!=='manual';
      const regularDue=publicSource&&calendar.syncDays>0&&Date.now()-Date.parse(lastFullSyncAt??'1970-01-01')>=calendar.syncDays*86400000;
      const annualDue=publicSource&&december&&!calendar.published[nextYear]&&!calendar.drafts[nextYear]&&calendar.lastAnnualSyncOn!==today;
      const current=regularDue||annualDue?await this.sync(calendar,annualDue?annualActor:'system',regularDue?undefined:[nextYear],annualDue?today:undefined):calendar;
      const dueYears=[year,...(today.slice(5)>='12-30'?[nextYear]:[])].filter(candidate=>{
        const draft=current.drafts[candidate];
        return draft&&(candidate===nextYear||beijingDate(new Date(draft.fetchedAt))<`${year}-01-01`);
      });
      if(!dueYears.length)continue;
      await this.repository.transact(async ({state})=>{
        const saved=pick(state.pricingCalendars??[],current.id,'calendar');
        for(const dueYear of dueYears){
          const draft=saved.drafts[dueYear];
          if(draft?.version===current.drafts[dueYear]?.version&&draft)publish(state,saved,draft,annualActor,'年度日历到期自动发布');
        }
      });
    }
  }

  private async sync(before:PricingCalendar,actorId:string,years?:number[],annualDay?:string){
    if(before.source==='manual'||this.syncing.has(before.id))return before;
    const source=before.source;
    const currentYear=calendarYearNow();
    const targets=years??[currentYear,currentYear+1];
    this.syncing.add(before.id);
    try{
      const fetched=await Promise.allSettled(targets.map(async year=>{
        const other=source==='holiday_cn'?'shuyz':'holiday_cn';
        const [candidate,check]=await Promise.all([
          fetchCalendarYear(source,year),before.autoPublish?fetchCalendarYear(other,year).catch(()=>null):null,
        ]);
        return {candidate,verified:!!check&&sameCalendarDays(candidate,check)};
      }));
      return await this.repository.transact(async ({state})=>{
        if(actorId!=='system'&&actorId!==annualActor)operator(activeMember(state,actorId));
        const calendar=pick(state.pricingCalendars??[],before.id,'calendar');
        if(calendar.source!==source||calendar.lastSyncAt!==before.lastSyncAt)return calendar;
        const messages:string[]=[];
        fetched.forEach((result,index)=>{
          const year=targets[index];
          if(result.status==='rejected'){messages.push(`${year} 年未取得可用数据`);return;}
          const {candidate,verified}=result.value,draft=calendar.drafts[year];
          if(draft?.source==='manual'){messages.push(`${year} 年保留人工导入草稿`);return;}
          if(calendar.published[year]?.version===candidate.version){delete calendar.drafts[year];messages.push(`${year} 年与已发布版本一致`);return;}
          if(calendar.autoPublish&&verified){publish(state,calendar,candidate,actorId);messages.push(`${year} 年已交叉校验并发布`);return;}
          if(draft?.version!==candidate.version)calendar.drafts[year]=candidate;
          messages.push(`${year} 年待核对${calendar.autoPublish?'（两处日期未能核验一致）':''}`);
        });
        const completedAt=new Date().toISOString();
        if(!years)calendar.lastFullSyncAt=completedAt;
        else if(calendar.lastFullSyncAt===undefined)calendar.lastFullSyncAt=calendar.lastSyncAt??null;
        if(annualDay)calendar.lastAnnualSyncOn=annualDay;
        calendar.lastSyncAt=completedAt;
        calendar.syncMessage=messages.join('，');
        audit(state,actorId,'pricing.calendar.sync',calendar,{source,years:targets,result:calendar.syncMessage});
        return calendar;
      });
    }finally{this.syncing.delete(before.id);}
  }
}
