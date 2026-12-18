import {afterEach,describe,expect,it,vi} from 'vitest';
import {pricingWindow,type TimePricing} from '@ai-gateway/contracts';
import {DemoStore} from '../store/demo.store';
import {WorkspaceRepository} from './workspace.repository';
import {PricingCalendarService,pricingCalendarReminder} from './pricing-calendar.service';
import {PlatformService} from './platform.service';

const admin='operator-demo-001';
const friday={date:'2027-02-05',kind:'holiday',name:'春节'};
const sunday={date:'2027-02-14',kind:'makeup',name:'春节补班'};
const at=(date:string)=>new Date(`${date}T02:00:00Z`);

async function setup(){
  const store=new DemoStore(),repository=new WorkspaceRepository(store);
  await repository.initialize();
  return {calendarService:new PricingCalendarService(repository),repository,platform:new PlatformService(repository,store)};
}

describe('centrally published pricing calendars',()=>{
  afterEach(()=>{vi.unstubAllGlobals();vi.useRealTimers();});

  it('retries the December sync once per Beijing day and publishes unreviewed drafts on December 30',async()=>{
    vi.useFakeTimers({toFake:['Date']});
    vi.setSystemTime(new Date('2026-11-30T15:59:00Z'));
    const {calendarService,repository,platform}=await setup();
    const fetchFixture=vi.fn(async ()=>Response.json({year:2027,days:[{...friday,isOffDay:true}]}));
    fetchFixture.mockResolvedValueOnce(Response.json({code:1},{status:503}));
    vi.stubGlobal('fetch',fetchFixture);
    const created=await calendarService.save(admin,{name:'年度同步',source:'holiday_cn',syncDays:0,autoPublish:false});
    const tick=async()=>calendarService.syncDue(await calendarService.list(admin));
    await tick();
    expect(fetchFixture).not.toHaveBeenCalled();
    expect((await platform.snapshot(admin)).pricingCalendarReminder).toBeUndefined();
    vi.setSystemTime(new Date('2026-11-30T16:00:00Z'));
    await tick();await tick();
    expect(fetchFixture).toHaveBeenCalledOnce();
    expect((await platform.snapshot(admin)).pricingCalendarReminder).toEqual({year:2027,published:0,pending:0,missing:1});
    expect((await platform.snapshot('employee-demo-001')).pricingCalendarReminder).toBeUndefined();
    vi.setSystemTime(new Date('2026-12-01T16:00:00Z'));
    await tick();await tick();
    expect(fetchFixture.mock.calls).toHaveLength(2);
    vi.setSystemTime(new Date('2026-12-29T15:59:00Z'));
    await tick();
    expect((await platform.snapshot(admin)).pricingCalendarReminder?.pending).toBe(1);
    expect((await calendarService.list(admin))[0].published[2027]).toBeUndefined();
    vi.setSystemTime(new Date('2026-12-29T16:00:00Z'));
    await tick();await tick();
    expect((await calendarService.list(admin))[0]).toMatchObject({published:{2027:{year:2027}},drafts:{}});
    expect((await platform.snapshot(admin)).pricingCalendarReminder).toEqual({year:2027,published:1,pending:0,missing:0});
    expect((await repository.read()).audit.filter(entry=>entry.action==='pricing.calendar.publish')).toMatchObject([{actorId:'system:pricing-calendar',objectId:created.id,reason:'年度日历到期自动发布'}]);
    expect(pricingCalendarReminder([],new Date('2026-12-30T16:00:00Z'))).toBeUndefined();
  });

  it('syncs each Beijing calendar year separately without delaying scheduled full sync',async()=>{
    vi.useFakeTimers({toFake:['Date']});
    vi.setSystemTime(new Date('2026-12-31T16:00:00Z'));
    const {calendarService}=await setup();
    const fetchFixture=vi.fn(async (url:string)=>{
      const year=Number(url.split('/').at(-1)?.split('.')[0]);
      return Response.json({year,days:[{name:'元旦',date:`${year}-01-01`,isOffDay:true}]});
    });
    vi.stubGlobal('fetch',fetchFixture);
    const created=await calendarService.save(admin,{name:'中国大陆',source:'holiday_cn',syncDays:1,autoPublish:false});
    const next=await calendarService.syncNow(admin,created.id,'next');
    expect(fetchFixture.mock.calls.map(([url])=>url.split('/').at(-1))).toEqual(['2028.json']);
    expect(Object.keys(next.drafts)).toEqual(['2028']);
    expect(next.lastFullSyncAt).toBeNull();
    const current=await calendarService.syncNow(admin,created.id,'current');
    expect(fetchFixture.mock.calls.map(([url])=>url.split('/').at(-1))).toEqual(['2028.json','2027.json']);
    expect(Object.keys(current.drafts)).toEqual(['2027','2028']);
    expect(current.lastFullSyncAt).toBeNull();
    await calendarService.syncDue([current]);
    expect(fetchFixture.mock.calls.map(([url])=>url.split('/').at(-1))).toEqual(['2028.json','2027.json','2027.json','2028.json']);
    expect((await calendarService.list(admin))[0].lastFullSyncAt).toBe('2026-12-31T16:00:00.000Z');
  });

  it('keeps drafts out of pricing and distinguishes weekly dates from make-up workdays after publication',async()=>{
    const {calendarService,repository,platform}=await setup();
    const created=await calendarService.save(admin,{name:'计费日历',source:'manual',syncDays:0,autoPublish:false});
    const pending=await calendarService.importYear(admin,created.id,{year:2027,days:[friday,sunday]});
    const rule:TimePricing={basis:'off_peak',dayMode:'weekly',calendarId:created.id,missingCalendar:'weekly',timeZone:'Asia/Shanghai',weekdays:['Mon','Tue','Wed','Thu','Fri'],peakHours:[{start:'09:00',end:'12:00'}],offPeakDates:[],peakMultiplier:2,offPeakMultiplier:1};
    expect(pricingWindow(rule,at(friday.date),[pending])).toMatchObject({band:'peak',calendarMissing:true,multiplier:2});
    await expect(calendarService.publishYear(admin,created.id,{year:2027,version:'stale'})).rejects.toThrow('待核对版本已更新');
    const published=await calendarService.publishYear(admin,created.id,{year:2027,version:pending.drafts[2027].version});
    expect(pricingWindow(rule,at(friday.date),[published])).toMatchObject({band:'off_peak',multiplier:1,calendarVersion:pending.drafts[2027].version});
    expect(pricingWindow(rule,at(sunday.date),[published]).band).toBe('off_peak');
    expect(pricingWindow({...rule,dayMode:'workdays'},at(sunday.date),[published]).band).toBe('peak');
    expect(pricingWindow({...rule,dayMode:'workdays',offPeakDates:[sunday.date]},at(sunday.date),[published]).band).toBe('off_peak');
    expect(pricingWindow({...rule,dayMode:'daily'},at('2027-02-20'),[published]).band).toBe('peak');
    expect(pricingWindow({...rule,missingCalendar:'off_peak'},at('2028-02-07'),[published])).toMatchObject({multiplier:1,calendarMissing:true});
    expect(pricingWindow({...rule,missingCalendar:'unavailable'},at('2028-02-07'),[published])).toMatchObject({unavailable:true});
    const service=(await repository.read()).services[0];
    const command={type:'pricing.update',idempotencyKey:crypto.randomUUID(),payload:{serviceId:service.id,pricingTrial:at(friday.date).toISOString(),mappings:[{definitionId:service.mappings[0].definitionId,inputPrice:2,outputPrice:3,cachedInputPrice:1,timePricing:{baseline:rule}}]}};
    const preview=await platform.preview(admin,command);
    expect(preview.impact.servicePricing).toMatchObject([{baselineTrial:expect.stringContaining('低谷 ×1 · 2 / 3 / 1 CNY')}]);
    await platform.execute(admin,{...command,previewToken:preview.previewToken});
    expect((await repository.read()).services[0].mappings[0]).toMatchObject({inputPrice:2,timePricing:{baseline:rule}});
  });

  it('syncs a public draft first and publishes automatically only when both date lists agree',async()=>{
    const {calendarService}=await setup();
    const fetchFixture=vi.fn(async (url:string)=>{
      if(url.includes('githubusercontent'))return Response.json({year:2027,papers:['https://www.gov.cn/example'],days:[{...friday,isOffDay:true},{...sunday,isOffDay:false}]});
      return Response.json({Years:{2027:[{Name:'春节',StartDate:friday.date,EndDate:friday.date,Duration:1,CompDays:[sunday.date]}]}});
    });
    vi.stubGlobal('fetch',fetchFixture);
    const input={name:'中国大陆',source:'holiday_cn',syncDays:1,autoPublish:false};
    const created=await calendarService.save(admin,input);
    const pending=await calendarService.syncNow(admin,created.id,2027);
    expect(fetchFixture).toHaveBeenCalledOnce();
    expect(pending.published[2027]).toBeUndefined();
    expect(pending.drafts[2027].days).toEqual([friday,sunday]);
    await calendarService.save(admin,{...input,id:created.id,autoPublish:true});
    fetchFixture.mockImplementationOnce(async url=>url.includes('githubusercontent')?Response.json({year:2027,days:[{...friday,isOffDay:true}]}):Response.json({code:1}));
    const disagreement=await calendarService.syncNow(admin,created.id,2027);
    expect(disagreement.published[2027]).toBeUndefined();
    expect(disagreement.syncMessage).toContain('待核对');
    const published=await calendarService.syncNow(admin,created.id,2027);
    expect(published.published[2027].days).toEqual([friday,sunday]);
    expect(published.drafts[2027]).toBeUndefined();
    fetchFixture.mockImplementation(async ()=>Response.json({days:[]},{status:503}));
    expect((await calendarService.syncNow(admin,created.id,2027)).published[2027]).toEqual(published.published[2027]);
  });
});
