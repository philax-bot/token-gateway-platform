import {DEEPSEEK_TIME_PRICING,PRICING_WEEKDAYS,PRICING_WEEKDAY_LABELS,type PricingCalendarOption,type PricingWeekday,type ServiceModel,type ServicePriceTarget,type TimePricing,type PricingWindow} from '@ai-gateway/contracts';
import {Field,type FieldSpec,type FormValues} from './components';
import {servicePriceCurrency} from './model-reference-price';

export const timePricingGroups={baseline:'对用户分时计价',cost:'上游成本分时计价'} as const;
const priceGroups={baseline:'计费基准价',cost:'上游成本价'} as const;
const targets=['baseline','cost'] as const;
const key=(id:string,target:ServicePriceTarget,field:string)=>`timePricing:${id}:${target}:${field}`;
const list=(value:string|string[]|undefined)=>Array.isArray(value)?value:[];
const prices={baseline:['input','output','cachedInput'],cost:['cost:inputPrice','cost:outputPrice','cost:cachedInputPrice']} as const;
const templateHours={all:['00:00-24:00'],day:['09:00-18:00'],split:['09:00-12:00','14:00-18:00'],evening:['18:00-22:00']} satisfies Record<string,string[]>;

export function pricingWindowLabel(window:PricingWindow){
  return `${window.band==='peak'?'高峰':'低谷'} · ${window.timeZone}${window.calendarMissing?' · 当年日历未发布':''}`;
}

export function usesOffPeakBase(values:FormValues,id:string,target:ServicePriceTarget){
  return values[key(id,target,'mode')]==='timed'&&values[key(id,target,'basis')]==='off_peak';
}

function ruleValues(id:string,target:ServicePriceTarget,rule:TimePricing):FormValues{
  return {
    [key(id,target,'basis')]:rule.basis??'legacy',
    [key(id,target,'timeZone')]:rule.timeZone,
    [key(id,target,'dayMode')]:rule.dayMode??'weekly',
    [key(id,target,'calendarUse')]:rule.calendarId?'yes':'no',
    [key(id,target,'calendarId')]:rule.calendarId??'',
    [key(id,target,'missingCalendar')]:rule.missingCalendar??'off_peak',
    [key(id,target,'weekdays')]:rule.weekdays,
    [key(id,target,'hours')]:rule.peakHours.map(({start,end})=>`${start}-${end}`),
    [key(id,target,'peak')]:String(rule.peakMultiplier),
    [key(id,target,'offPeak')]:String(rule.offPeakMultiplier),
    [key(id,target,'dates')]:rule.offPeakDates,
  };
}

export function timePricingInitial(id:string,pricing:ServiceModel['timePricing']):FormValues{
  const defaults:TimePricing={...DEEPSEEK_TIME_PRICING,basis:'off_peak',peakHours:[{start:'09:00',end:'18:00'}],offPeakMultiplier:1};
  return Object.assign({},...targets.map(target=>({
    ...ruleValues(id,target,pricing?.[target]??defaults),
    [key(id,target,'peak')]:pricing?.[target]?.peakMultiplier.toString()??'',
    [key(id,target,'mode')]:pricing?.[target]?'timed':'fixed',
  })));
}

export function timePricingFields(id:string,show:(values:FormValues)=>boolean,calendars:readonly PricingCalendarOption[]):FieldSpec[]{
  return targets.flatMap(target=>{
    const group=timePricingGroups[target];
    const get=(values:FormValues,field:string)=>values[key(id,target,field)];
    const enabled=(values:FormValues)=>show(values)&&get(values,'mode')==='timed';
    const useCalendar=(values:FormValues)=>enabled(values)&&(get(values,'dayMode')==='workdays'||get(values,'calendarUse')==='yes');
    const field=(name:string,label:string,extra:Partial<FieldSpec>={}):FieldSpec=>({key:key(id,target,name),label,group,required:true,show:enabled,...extra});
    return [
      field('mode',target==='baseline'?'对用户计费方式':'上游成本计价方式',{group:priceGroups[target],show,type:'select',options:[{value:'fixed',label:'固定计费'},{value:'timed',label:'峰谷计费'}]}),
      field('dayMode','高峰适用日期',{type:'select',options:[{value:'weekly',label:'每周固定几天'},{value:'workdays',label:'法定工作日（含补班）'},{value:'daily',label:'每天'}]}),
      field('weekdays','高峰星期',{show:v=>enabled(v)&&get(v,'dayMode')==='weekly',type:'multiple',options:PRICING_WEEKDAYS.map(day=>({value:day,label:PRICING_WEEKDAY_LABELS[day]}))}),
      field('calendarUse','排除日历放假日',{show:v=>enabled(v)&&get(v,'dayMode')!=='workdays',type:'select',options:[{value:'no',label:'不排除'},{value:'yes',label:'排除'}]}),
      field('calendarId','计费日历',{show:useCalendar,type:'select',options:calendars.map(item=>({value:item.id,label:item.name})),help:calendars.length?'使用日历中的已发布年份。':'请在「企业设置 → 计费日历」创建日历。'}),
      field('missingCalendar','所需年份未发布时',{show:useCalendar,type:'select',options:[{value:'off_peak',label:'按低谷价'},{value:'weekly',label:'按常规日期规则'},{value:'unavailable',label:target==='baseline'?'该来源暂停接单':'标记上游成本为待核对'}]}),
      field('timeZone','计价时区',{help:'使用 IANA 时区，例如 Asia/Shanghai。'}),
      field('hours','高峰时间段',{type:'timeRanges',maxItems:12,help:'结束时间选 00:00 表示当天结束（24:00）。跨午夜请拆成两段。'}),
      field('peak','高峰倍率',{type:'number',min:0,max:100,step:'0.000001',helpWhen:v=>usesOffPeakBase(v,id,target)?'高峰单价为低谷基准价乘以此倍率。':undefined}),
      field('offPeak','低谷倍率',{show:v=>enabled(v)&&!usesOffPeakBase(v,id,target),type:'number',min:0,max:100,step:'0.000001',help:'沿用历史分时价格口径。'}),
    ];
  });
}

export function timePricingExtras(group:string,id:string,values:FormValues,apply:(values:FormValues)=>void){
  const target=targets.find(item=>timePricingGroups[item]===group);
  if(!target||values[key(id,target,'mode')]!=='timed')return null;
  const dateKey=key(id,target,'dates'),dates=list(values[dateKey]);
  const offPeakBase=usesOffPeakBase(values,id,target);
  const peakInput=values[key(id,target,'peak')];
  const peak=typeof peakInput==='string'&&peakInput.trim()?Number(peakInput):NaN;
  const amountKeys=prices[target].map(field=>`${field}:${id}`);
  const quote=amountKeys.map(field=>{
    const amount=values[field];
    return typeof amount==='string'&&amount.trim()&&Number.isFinite(peak)?(Number(amount)*peak).toLocaleString('zh-CN',{maximumFractionDigits:12}):'待填写';
  });
  return <>
    <Field spec={{key:key(id,target,'preset'),label:'填入常用高峰时段',type:'select',options:[{value:'all',label:'全天 00:00–24:00'},{value:'day',label:'日间 09:00–18:00'},{value:'split',label:'上午和下午两个时段'},{value:'evening',label:'晚间 18:00–22:00'}]}} value=""
      onChange={value=>{if(typeof value==='string'&&Object.hasOwn(templateHours,value))apply({[key(id,target,'hours')]:templateHours[value as keyof typeof templateHours]});}}/>
    <div className="wide-field actions">
      <button type="button" className="ghost" onClick={()=>apply({
        ...ruleValues(id,target,{...DEEPSEEK_TIME_PRICING,basis:'off_peak',peakMultiplier:2,offPeakMultiplier:1,offPeakDates:dates}),
        [key(id,target,'calendarUse')]:'yes',[key(id,target,'calendarId')]:values[key(id,target,'calendarId')]??'',
        ...(!offPeakBase?Object.fromEntries(amountKeys.map(field=>[field,''])):{}),
      })}>套用 DeepSeek 峰谷模板</button>
      {!offPeakBase&&<button type="button" className="ghost" onClick={()=>apply({[key(id,target,'basis')]:'off_peak',[key(id,target,'peak')]:'',...Object.fromEntries(amountKeys.map(field=>[field,'']))})}>改用低谷基准价</button>}
    </div>
    {offPeakBase&&<p className="secondary wide-field" aria-live="polite">高峰单价（输入 / 输出 / 缓存输入）{quote.join(' / ')} {servicePriceCurrency(values,id,target)} / 百万 Token{target==='baseline'?'，应用模型计费倍率前':''}</p>}
    <details className="disclosure wide-field"><summary>特殊日期</summary>
      <Field spec={{key:`${dateKey}:add`,label:'添加全天低谷日期',type:'date',help:'用于日历之外的临时例外。'}} value="" onChange={date=>{if(typeof date==='string'&&date)apply({[dateKey]:[...new Set([...dates,date])].sort()});}}/>
      {dates.length>0&&<Field spec={{key:dateKey,label:'全天低谷日期',type:'multiple',help:'取消选择可移除日期。',options:dates.map(date=>({value:date,label:date}))}} value={dates} onChange={selected=>apply({[dateKey]:selected})}/>}
    </details>
  </>;
}

export function readTimePricing(values:FormValues,id:string):Record<ServicePriceTarget,TimePricing|null>{
  const read=(target:ServicePriceTarget):TimePricing|null=>{
    const get=(field:string)=>values[key(id,target,field)];
    if(values[`unit:${id}`]!=='tokens'||get('mode')!=='timed')return null;
    const dayMode=get('dayMode') as TimePricing['dayMode'];
    const offPeakBase=usesOffPeakBase(values,id,target);
    const useCalendar=dayMode==='workdays'||get('calendarUse')==='yes';
    const peak=get('peak'),hours=list(get('hours'));
    if(typeof peak!=='string'||!peak.trim())throw new Error(`请填写${timePricingGroups[target]}的高峰倍率。`);
    if(!hours.length)throw new Error(`请填写${timePricingGroups[target]}的高峰时间段。`);
    return {
      ...(offPeakBase?{basis:'off_peak' as const}:{}),dayMode,
      ...(useCalendar?{calendarId:String(get('calendarId')),missingCalendar:get('missingCalendar') as TimePricing['missingCalendar']}:{}),
      timeZone:String(get('timeZone')).trim(),weekdays:list(get('weekdays')) as PricingWeekday[],
      peakHours:hours.map(window=>{
        const [start,end]=window.split('-');
        if(!start||!end)throw new Error(`请填写${timePricingGroups[target]}每个时段的开始和结束时间。`);
        return {start,end};
      }),
      peakMultiplier:Number(peak),offPeakMultiplier:offPeakBase?1:Number(get('offPeak')),offPeakDates:list(get('dates')),
    };
  };
  return {baseline:read('baseline'),cost:read('cost')};
}
