import {useEffect,useRef,useState,type FormEvent} from 'react';
import {PRICING_CALENDAR_SOURCES,type PricingCalendar,type PricingCalendarDay,type PricingCalendarYear} from '@ai-gateway/contracts';
import {api} from './client';
import {date,Field,Modal,Panel,Table,useNarrow} from './components';

const path='/api/v1/platform/pricing-calendars';
type CalendarForm={id?:string;name:string;source:string;syncDays:string;autoPublish:string};
const blank:CalendarForm={name:'',source:'holiday_cn',syncDays:'1',autoPublish:'no'};
const messages=(error:unknown)=>error instanceof Error?error.message:'计费日历操作失败，请重试。';
const dayLabel=(day:PricingCalendarDay)=>day.kind==='holiday'?'放假':'补班';

function yearRows(current:PricingCalendarYear|undefined,draft:PricingCalendarYear){
  const before=new Map(current?.days.map(day=>[day.date,day]));
  const after=new Map(draft.days.map(day=>[day.date,day]));
  return [...new Set([...before.keys(),...after.keys()])].sort().map(date=>{
    const old=before.get(date),next=after.get(date);
    const change=!old?'新增':!next?'移除':old.kind!==next.kind||old.name!==next.name?'调整':'一致';
    return [date,old?`${dayLabel(old)} · ${old.name}`:'—',next?`${dayLabel(next)} · ${next.name}`:'—',change];
  });
}

export function PricingCalendarSettings({refresh,focusOnOpen}:{refresh:()=>Promise<boolean>;focusOnOpen?:boolean}){
  const narrow=useNarrow();
  const panel=useRef<HTMLDivElement>(null);
  const [calendars,setCalendars]=useState<PricingCalendar[]>([]),[loading,setLoading]=useState(true),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const [form,setForm]=useState<CalendarForm|null>(null),[review,setReview]=useState<{id:string;year:number}|null>(null);
  const [importId,setImportId]=useState(''),[file,setFile]=useState<File|null>(null);
  const [modalError,setModalError]=useState('');
  const [syncing,setSyncing]=useState<{id:string;year:'current'|'next'}|null>(null);
  const calendar=calendars.find(item=>item.id===review?.id),year=review?.year;
  const draft=year===undefined?undefined:calendar?.drafts[year];
  const published=year===undefined?undefined:calendar?.published[year];
  const inspecting=draft??published;

  async function load(){
    setLoading(true);setError('');
    try{setCalendars(await api<PricingCalendar[]>(path));}catch(error){setError(messages(error));}finally{setLoading(false);}
  }
  useEffect(()=>{void load();},[]);
  useEffect(()=>{
    if(!focusOnOpen)return;
    const frame=requestAnimationFrame(()=>{panel.current?.focus({preventScroll:true});panel.current?.scrollIntoView({block:'center'});});
    return ()=>cancelAnimationFrame(frame);
  },[focusOnOpen]);

  async function work(execute:()=>Promise<PricingCalendar>,after?:()=>void){
    if(busy)return;
    const inModal=!!(form||review||importId);
    setBusy(true);setError('');setModalError('');
    try{
      const updated=await execute();
      setCalendars(previous=>previous.some(item=>item.id===updated.id)?previous.map(item=>item.id===updated.id?updated:item):[...previous,updated]);
      after?.();await refresh();
    }catch(error){(inModal?setModalError:setError)(messages(error));}
    finally{setBusy(false);}
  }
  function edit(calendar?:PricingCalendar){
    setModalError('');setForm(calendar?{id:calendar.id,name:calendar.name,source:calendar.source,syncDays:String(calendar.syncDays),autoPublish:calendar.autoPublish?'yes':'no'}:{...blank});
  }
  function sync(id:string,year:'current'|'next'){
    if(busy)return;
    setSyncing({id,year});
    void work(()=>api(`${path}/${id}/sync`,{year})).finally(()=>setSyncing(null));
  }
  function save(event:FormEvent){
    event.preventDefault();if(!form)return;
    void work(()=>api(path,{...form,syncDays:Number(form.syncDays),autoPublish:form.autoPublish==='yes'}),()=>setForm(null));
  }
  function importFile(event:FormEvent){
    event.preventDefault();if(!file)return;
    void work(async()=>{
      if(file.size>256*1024)throw new Error('日历文件最大为 256 KiB。');
      let payload:unknown;
      try{payload=JSON.parse(await file.text());}catch{throw new Error('无法读取日历，请上传有效的 JSON 文件。');}
      if(!payload||typeof payload!=='object'||Array.isArray(payload))throw new Error('日历 JSON 需要包含年份和日期列表。');
      return api(`${path}/${importId}/import`,payload);
    },()=>{setImportId('');setFile(null);});
  }

  return <div ref={panel} tabIndex={-1} aria-label="计费日历设置"><Panel title="计费日历" actions={<><button type="button" className="ghost" disabled={busy||loading} onClick={()=>void load()}>刷新</button><button type="button" className="primary" disabled={busy||loading} onClick={()=>edit()}>新增日历</button></>}>
    <p className="secondary">在这里核对同步或导入的日期。人工发布模式下，待核对版本须发布后才参与模型计费。</p>
    <p className="secondary">每年 12 月 1 日起，公共数据源日历缺少次年数据时会自动同步。12 月 30 日仍待核对的次年日历将自动发布（北京时间）。</p>
    {loading&&<p role="status">正在读取计费日历…</p>}
    {error&&<p role="alert" className="notice danger">{error}</p>}
    {!loading&&calendars.length===0&&!error&&<p>尚未配置计费日历。新增后可同步公共数据或导入年度文件。</p>}
    {calendars.map(item=>{
      const years=[...new Set([...Object.keys(item.published),...Object.keys(item.drafts)])].sort();
      const inspect=(year:number,hasDraft:boolean)=><button type="button" className="link-button" disabled={busy||loading} onClick={()=>{setModalError('');setReview({id:item.id,year});}}>{hasDraft?'核对日期':'查看已发布日期'}</button>;
      return <section className="editor-block" key={item.id}>
      <div className="section-head"><h3>{item.name}</h3><div className="actions">
        <button type="button" className="link-button" disabled={busy||loading} onClick={()=>edit(item)}>编辑日历</button>
        {item.source!=='manual'&&<>
          <button type="button" className="link-button" disabled={busy||loading} onClick={()=>sync(item.id,'current')}>{syncing?.id===item.id&&syncing.year==='current'?'正在同步本年…':'同步本年'}</button>
          <button type="button" className="link-button" disabled={busy||loading} onClick={()=>sync(item.id,'next')}>{syncing?.id===item.id&&syncing.year==='next'?'正在同步次年…':'同步次年'}</button>
        </>}
        <button type="button" className="link-button" disabled={busy||loading} onClick={()=>{setModalError('');setFile(null);setImportId(item.id);}}>导入年度文件</button>
      </div></div>
      <p>{PRICING_CALENDAR_SOURCES[item.source]}{item.source==='manual'?'':` · ${item.syncDays?`每 ${item.syncDays} 天同步`:'手动同步'}`} · {item.autoPublish?'双源一致后自动发布':'人工核对后发布'}</p>
      {item.lastSyncAt&&<p className="secondary" role="status">最近同步 {date(item.lastSyncAt)} · {item.syncMessage}</p>}
      {narrow?<dl className="detail-list">{years.map(value=>{
        const year=Number(value),current=item.published[year],draft=item.drafts[year];
        return <div key={year}><dt>{year} 年</dt><dd>{current?.publishedAt?`已发布 ${date(current.publishedAt)}`:'未发布'}<span className="cell-help">{draft?`${draft.days.length} 条日期待核对`:''}</span>{inspect(year,!!draft)}</dd></div>;
      })}{!years.length&&<div><dt>年度数据</dt><dd>同步或导入后可核对。</dd></div>}</dl>:<Table headers={['年份','已发布','待核对','操作']} empty="尚无年度数据。同步或导入后可核对。" rows={years.map(value=>{
        const year=Number(value),current=item.published[year],draft=item.drafts[year];
        return [value,current?.publishedAt?date(current.publishedAt):'未发布',draft?`${draft.days.length} 条日期`:'—',inspect(year,!!draft)];
      })}/>}
    </section>;})}
    {form&&<Modal title={form.id?'编辑计费日历':'新增计费日历'} onClose={()=>{if(!busy)setForm(null);}}>
      <form onSubmit={save}>
        <fieldset className="editor-fields" disabled={busy}><div className="form-grid">
          <Field spec={{key:'name',label:'日历名称',required:true}} value={form.name} onChange={value=>setForm({...form,name:String(value)})}/>
          <Field spec={{key:'source',label:'数据来源',type:'select',required:true,options:Object.entries(PRICING_CALENDAR_SOURCES).map(([value,label])=>({value,label}))}} value={form.source} onChange={value=>setForm({...form,source:String(value)})}/>
          {form.source!=='manual'&&<>
            <Field spec={{key:'syncDays',label:'同步间隔（天）',type:'number',required:true,min:0,max:30,step:'1',help:'填 0 时可用手动同步按钮更新。'}} value={form.syncDays} onChange={value=>setForm({...form,syncDays:String(value)})}/>
            <Field spec={{key:'publish',label:'发布方式',type:'select',required:true,help:'自动发布会比对两处公开数据的日期和类型。核验失败时转为待核对。',options:[{value:'no',label:'人工核对后发布'},{value:'yes',label:'双源一致后自动发布'}]}} value={form.autoPublish} onChange={value=>setForm({...form,autoPublish:String(value)})}/>
          </>}
        </div></fieldset>
        {modalError&&<p role="alert" className="notice danger">{modalError}</p>}
        <div className="actions"><button type="submit" className="primary" disabled={busy}>{busy?'正在保存…':'保存日历'}</button></div>
      </form>
    </Modal>}
    {importId&&<Modal title="导入年度日历" onClose={()=>{if(!busy)setImportId('');}}>
      <form onSubmit={importFile}>
        <p className="secondary">JSON 文件包含 year 和 days。每条日期包含 date、name 和 kind，kind 填 holiday（放假）或 makeup（补班）。可选 reference 填通知链接。</p>
        <fieldset className="editor-fields" disabled={busy}><Field spec={{key:'calendarFile',label:'年度日历 JSON 文件',type:'file',accept:'.json,application/json',maxBytes:256*1024,onFile:setFile}} value="" onChange={()=>{}}/></fieldset>
        {modalError&&<p role="alert" className="notice danger">{modalError}</p>}
        <div className="actions"><button type="submit" className="primary" disabled={busy||!file}>{busy?'正在导入…':'导入待核对版本'}</button></div>
      </form>
    </Modal>}
    {review&&calendar&&inspecting&&<Modal title={`${calendar.name} · ${inspecting.year} 年${draft?'核对日期':'已发布日期'}`} onClose={()=>{if(!busy)setReview(null);}}
      footer={draft&&<button type="button" className="primary" disabled={busy} onClick={()=>void work(()=>api(`${path}/${calendar.id}/publish`,{year:draft.year,version:draft.version}),()=>setReview(null))}>{busy?'正在发布…':`发布 ${draft.year} 年日历`}</button>}>
      <p className="secondary">来源 {PRICING_CALENDAR_SOURCES[inspecting.source]} · 版本 {inspecting.version} · 获取时间 {date(inspecting.fetchedAt)}</p>
      {inspecting.reference&&<p><a href={inspecting.reference} target="_blank" rel="noreferrer">查看日历依据</a></p>}
      {modalError&&<p role="alert" className="notice danger">{modalError}</p>}
      {narrow?<dl className="detail-list">{draft?yearRows(published,draft).map(([day,before,after,change])=><div key={day}><dt>{day}</dt><dd><strong>{change}</strong><span className="cell-help">已发布 {before}</span><span className="cell-help">待发布 {after}</span></dd></div>):inspecting.days.map(day=><div key={day.date}><dt>{day.date}</dt><dd>{dayLabel(day)} · {day.name}</dd></div>)}
        {!inspecting.days.length&&!published?.days.length&&<div><dt>日期</dt><dd>此版本没有放假或补班日期。</dd></div>}</dl>:
        draft?<Table headers={['日期','已发布','待发布','差异']} rows={yearRows(published,draft)} empty="此版本没有放假或补班日期。"/>:
          <Table headers={['日期','类型','名称']} rows={inspecting.days.map(day=>[day.date,dayLabel(day),day.name])} empty="此版本没有放假或补班日期。"/>}
    </Modal>}
  </Panel></div>;
}
