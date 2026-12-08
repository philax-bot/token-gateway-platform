import {BadRequestException} from '@nestjs/common';
import {PRICING_WEEKDAYS,REFERENCE_PRICE_CURRENCIES,REFERENCE_PRICE_UNITS,type ModelKind,type ModelReferencePrice,type ModelService,type PricingCalendarOption,type ServicePriceAmounts,type ServicePriceTarget,type TimePricing} from '@ai-gateway/contracts';
import {isDeepStrictEqual} from 'node:util';
import {meterPrice} from './model-configuration';
import {text} from './validation';

type Mapping=ModelService['mappings'][number];

export function referencePrices(raw:unknown,providerIds:readonly string[]):ModelReferencePrice[]{
  if(!Array.isArray(raw)||raw.length>providerIds.length)throw new BadRequestException('参考价必须按供应商逐项配置。');
  const seen=new Set<string>();
  return raw.map(item=>{
    if(!item||typeof item!=='object'||Array.isArray(item))throw new BadRequestException('无效的官方参考价。');
    const quote=item as ModelReferencePrice;
    const providerId=text(quote.providerId,'providerId',120);
    if(!providerIds.includes(providerId)||seen.has(providerId))throw new BadRequestException('参考价供应商无效或重复。');
    seen.add(providerId);
    const upstreamModel=text(quote.upstreamModel,'upstreamModel',120);
    const sourceUrl=text(quote.sourceUrl,'sourceUrl',1000);
    let url:URL;
    try{url=new URL(sourceUrl);}catch{throw new BadRequestException('请填写有效的 HTTPS 参考价来源。');}
    if(url.protocol!=='https:'||url.username||url.password)throw new BadRequestException('请填写有效的 HTTPS 参考价来源。');
    const checkedOn=text(quote.checkedOn,'checkedOn',10),date=new Date(checkedOn);
    if(!/^\d{4}-\d{2}-\d{2}$/.test(checkedOn)||!Number.isFinite(date.getTime())||date.toISOString().slice(0,10)!==checkedOn)throw new BadRequestException('请填写有效的参考价核对日期。');
    if(!REFERENCE_PRICE_CURRENCIES.includes(quote.currency)||!Object.hasOwn(REFERENCE_PRICE_UNITS,quote.unit))throw new BadRequestException('参考价币种或单位无效。');
    const base={providerId,upstreamModel,currency:quote.currency,sourceUrl,checkedOn,conditions:quote.conditions?text(quote.conditions,'conditions',400):undefined};
    if(quote.unit==='tokens'){
      const inputPrice=tokenPrice(quote.inputPrice),outputPrice=tokenPrice(quote.outputPrice);
      if(inputPrice===null||outputPrice===null)throw new BadRequestException('请填写输入和输出参考价。');
      return {...base,unit:quote.unit,inputPrice,outputPrice,cachedInputPrice:tokenPrice(quote.cachedInputPrice)};
    }
    const price=tokenPrice(quote.price);
    if(price===null)throw new BadRequestException('请填写单位参考价。');
    return {...base,unit:quote.unit,price};
  });
}

export function tokenPrice(value:unknown):number|null {
  if(value===null||value===undefined)return null;
  if(typeof value==='number'&&Number.isFinite(value)&&value>=0&&value<=1e9&&Math.abs(value*1e6-Math.round(value*1e6))<=0.001)return value;
  throw new BadRequestException('price must be nonnegative with at most six decimals, or explicitly unknown');
}

export function modelMultiplier(value:unknown):number {
  if(typeof value!=='number'||!Number.isFinite(value)||value<0||value>100||Math.abs(value*1e6-Math.round(value*1e6))>0.001)throw new BadRequestException('billingMultiplier must be 0 to 100 with up to six decimals');
  return value;
}

const tokenKeys=['inputPrice','outputPrice','cachedInputPrice'] as const;

function timePricingRule(raw:unknown,calendars:readonly PricingCalendarOption[]):TimePricing {
  if(!raw||typeof raw!=='object'||Array.isArray(raw))throw new BadRequestException('分时计价规则格式无效。');
  const rule=raw as TimePricing;
  let timeZone:string;
  try{
    if(typeof rule.timeZone!=='string'||!rule.timeZone||rule.timeZone.length>64||/^[+-]/.test(rule.timeZone))throw new Error();
    timeZone=new Intl.DateTimeFormat('en',{timeZone:rule.timeZone}).resolvedOptions().timeZone;
  }catch{throw new BadRequestException('请填写有效的 IANA 时区，例如 Asia/Shanghai。');}
  const {basis,dayMode,calendarId,missingCalendar}=rule;
  if(basis!==undefined&&basis!=='off_peak'||dayMode!==undefined&&!['weekly','workdays','daily'].includes(dayMode))throw new BadRequestException('高峰日期规则或价格基准无效。');
  if(calendarId!==undefined&&!calendars.some(calendar=>calendar.id===calendarId)||dayMode==='workdays'&&!calendarId)throw new BadRequestException('请选择企业设置中已登记的计费日历。');
  if(missingCalendar!==undefined&&!['weekly','off_peak','unavailable'].includes(missingCalendar))throw new BadRequestException('日历缺失时的计费方式无效。');
  if(!Array.isArray(rule.weekdays)||(!dayMode||dayMode==='weekly')&&!rule.weekdays.length||rule.weekdays.length>7||rule.weekdays.some(day=>!PRICING_WEEKDAYS.includes(day)))throw new BadRequestException('请选择有效的高峰星期。');
  if(!Array.isArray(rule.peakHours)||!rule.peakHours.length||rule.peakHours.length>12)throw new BadRequestException('请填写 1 至 12 个高峰时段。');
  const time=/^(?:[01]\d|2[0-3]):[0-5]\d$/;
  const peakHours=rule.peakHours.map(window=>{
    if(!window||typeof window.start!=='string'||typeof window.end!=='string'||!time.test(window.start)||!(time.test(window.end)||window.end==='24:00')||window.start>=window.end)throw new BadRequestException('高峰时段须使用 24 小时制，结束时间应晚于开始时间。跨午夜请拆成两段。');
    return {start:window.start,end:window.end};
  }).sort((a,b)=>a.start.localeCompare(b.start));
  if(peakHours.some((window,index)=>index>0&&window.start<peakHours[index-1].end))throw new BadRequestException('高峰时段不能重叠。');
  if(!Array.isArray(rule.offPeakDates)||rule.offPeakDates.length>366||rule.offPeakDates.some(date=>{
    if(typeof date!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(date))return true;
    const parsed=new Date(date);
    return !Number.isFinite(parsed.getTime())||parsed.toISOString().slice(0,10)!==date;
  }))throw new BadRequestException('全天低谷日期必须是有效日期，最多 366 个。');
  const {peakMultiplier,offPeakMultiplier}=rule;
  try{modelMultiplier(peakMultiplier);modelMultiplier(offPeakMultiplier);}
  catch{throw new BadRequestException('分时倍率须在 0 至 100 之间，最多六位小数。');}
  if(offPeakMultiplier>peakMultiplier)throw new BadRequestException('低谷倍率不能大于高峰倍率。');
  if(basis==='off_peak'&&offPeakMultiplier!==1)throw new BadRequestException('低谷基准价的倍率固定为 1。');
  return {timeZone,weekdays:PRICING_WEEKDAYS.filter(day=>rule.weekdays.includes(day)),peakHours,offPeakDates:[...new Set(rule.offPeakDates)].sort(),peakMultiplier,offPeakMultiplier,
    ...(basis?{basis}:{}),...(dayMode?{dayMode}:{}),...(calendarId?{calendarId,missingCalendar:missingCalendar??'off_peak'}:{})};
}

function mappingTimePricing(raw:unknown,current:Mapping|undefined,metered:boolean,calendars:readonly PricingCalendarOption[]):Mapping['timePricing'] {
  if(raw!==undefined&&(!raw||typeof raw!=='object'||Array.isArray(raw)||Object.keys(raw).some(key=>key!=='baseline'&&key!=='cost')))throw new BadRequestException('分时计价配置格式无效。');
  const supplied=raw as Record<string,unknown>|undefined;
  const rules:NonNullable<Mapping['timePricing']>={};
  for(const target of ['baseline','cost'] as const){
    const rule=supplied?.[target];
    if(metered&&rule!=null)throw new BadRequestException('分时计价适用于按 Token 计费的模型。');
    if(!metered&&rule!==null){
      const resolved=rule===undefined?current?.timePricing?.[target]:timePricingRule(rule,calendars);
      if(resolved)rules[target]=resolved;
    }
  }
  return Object.keys(rules).length?rules:undefined;
}

function groupAmounts(mapping:Pick<Mapping,'meter'|'costPrice'|typeof tokenKeys[number]>|undefined,target:ServicePriceTarget):ServicePriceAmounts|undefined{
  if(!mapping)return;
  if(mapping.meter){
    const amount=target==='baseline'?mapping.meter.price:mapping.meter.costPrice;
    return amount==null?undefined:{price:amount};
  }
  if(target==='cost')return mapping.costPrice??undefined;
  const {inputPrice,outputPrice,cachedInputPrice}=mapping;
  return {inputPrice,outputPrice,cachedInputPrice};
}

export function mappingPrices(raw:Record<string,unknown>,current:Mapping|undefined,kind:ModelKind,yuanPerDollar?:number|null,calendars:readonly PricingCalendarOption[]=[]) {
  const meter=meterPrice(raw.meter===undefined?current?.meter:raw.meter,kind);
  const suppliedCost=raw.costPrice===undefined?current?.costPrice:raw.costPrice;
  let costPrice:Mapping['costPrice']=null;
  if(suppliedCost!==null&&suppliedCost!==undefined){
    if(typeof suppliedCost!=='object'||Array.isArray(suppliedCost))throw new BadRequestException('invalid cost price');
    const cost=suppliedCost as Record<string,unknown>;
    const inputPrice=tokenPrice(cost.inputPrice),outputPrice=tokenPrice(cost.outputPrice),cachedInputPrice=tokenPrice(cost.cachedInputPrice);
    if(inputPrice===null||outputPrice===null||cachedInputPrice===null)throw new BadRequestException('上游成本价必须完整填写输入、输出和缓存输入三项；免费请填 0。');
    costPrice={inputPrice,outputPrice,cachedInputPrice};
  }
  if(!meter&&!costPrice)throw new BadRequestException('上游成本价为必填项，请完整填写输入、输出和缓存输入成本价；免费请填 0。');
  const result={
    inputPrice:tokenPrice(raw.inputPrice===undefined?current?.inputPrice:raw.inputPrice),
    outputPrice:tokenPrice(raw.outputPrice===undefined?current?.outputPrice:raw.outputPrice),
    cachedInputPrice:tokenPrice(raw.cachedInputPrice===undefined?current?.cachedInputPrice:raw.cachedInputPrice),
    costPrice,
    meter,
  };
  const currencies=raw.priceCurrencies;
  if(currencies!==undefined&&(!currencies||typeof currencies!=='object'||Array.isArray(currencies)
    ||Object.entries(currencies).some(([key,currency])=>!['baseline','cost'].includes(key)||currency!=='CNY'&&currency!=='USD')))throw new BadRequestException('模型服务价格币种无效。');
  const originalPricing:NonNullable<Mapping['originalPricing']>={};
  for(const target of ['baseline','cost'] as const){
    const currency=(currencies as Record<string,unknown>|undefined)?.[target];
    const amounts=groupAmounts(result,target),previous=current?.originalPricing?.[target];
    const sameUnit=current?.meter?.unit===meter?.unit;
    if(currency===undefined){
      if(previous&&sameUnit&&isDeepStrictEqual(amounts,groupAmounts(current,target)))originalPricing[target]=previous;
      continue;
    }
    if(!amounts)continue;
    if(currency==='CNY'&&!previous)continue;
    const supplied=meter?raw.meter!=null:target==='cost'?raw.costPrice!=null:tokenKeys.every(key=>Object.hasOwn(raw,key));
    if(!supplied)throw new BadRequestException('请同时提交价格币种和该栏的完整金额。');
    if(currency==='CNY'||Object.values(amounts).every(amount=>amount===null))continue;
    const lockedRate=previous&&sameUnit&&isDeepStrictEqual(previous.amounts,amounts)?previous.yuanPerDollar:yuanPerDollar;
    if(!lockedRate||!Number.isFinite(lockedRate)||lockedRate<=0)throw new BadRequestException('企业尚未设置美元结算汇率。请在「企业设置 → 模型结算汇率」配置后再保存美元价格。');
    originalPricing[target]={currency:'USD',yuanPerDollar:lockedRate,amounts};
    const convert=(amount:number|null)=>{
      if(amount===null)return null;
      const micros=(BigInt(Math.round(amount*1e6))*BigInt(Math.round(lockedRate*1e6))+500000n)/1000000n;
      if(micros>1000000000000000n)throw new BadRequestException('价格折算后超出人民币价格上限。');
      if(amount>0&&micros===0n)throw new BadRequestException('价格折算后低于人民币支持的最小精度。');
      return Number(micros)/1e6;
    };
    if('price'in amounts&&meter){
      if(target==='baseline')meter.price=convert(amounts.price)!;
      else meter.costPrice=convert(amounts.price)!;
    }else if('inputPrice'in amounts){
      const converted={inputPrice:convert(amounts.inputPrice),outputPrice:convert(amounts.outputPrice),cachedInputPrice:convert(amounts.cachedInputPrice)};
      if(target==='baseline')Object.assign(result,converted);
      else result.costPrice=converted as NonNullable<Mapping['costPrice']>;
    }
  }
  const timePricing=mappingTimePricing(raw.timePricing,current,!!meter,calendars);
  if(timePricing?.baseline&&tokenKeys.some(key=>result[key]===null))throw new BadRequestException('启用分时计费前请填写完整的计费基准价。');
  return {...result,timePricing,originalPricing:Object.keys(originalPricing).length?originalPricing:undefined};
}
