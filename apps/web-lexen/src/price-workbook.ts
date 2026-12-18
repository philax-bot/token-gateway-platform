import type { Workbook } from 'exceljs';
import type { ModelDefinition } from '@ai-gateway/contracts';
import type { FormValues } from './editor';

export const tokens = ['costInput','costOutput','costCached','input','output','cached'];
export const meters = ['meterCost','meterPrice','meterEst','meterMax'];
export const labels: Record<string,string> = {
  costInput:'输入成本', costOutput:'输出成本', costCached:'缓存成本', input:'输入基准', output:'输出基准', cached:'缓存基准',
  meterCost:'单位成本', meterPrice:'单位基准', meterEst:'默认预占量', meterMax:'单次上限',
};
export const valid = (value: string) => /^\d+(\.\d{0,6})?$|^\.\d{1,6}$/.test(value) && Number(value) <= 1e9;

type Row = { model: ModelDefinition; upstream: string; unit: string; provider: string; token: boolean };
const sheets = [
  { title: 'Token 价格', keys: tokens, token: true },
  { title: '按量价格', keys: meters, token: false },
];
const headers = (keys: string[]) => ['供应商 ID','平台模型 ID','上游模型 ID','计价单位',...keys.map(k => labels[k])];
const identity = (r: Row) => [r.provider,r.model.modelId,r.upstream,r.unit];

export async function downloadTemplate(rows: Row[]) {
  const ExcelJS = await import('exceljs');
  const book = new ExcelJS.default.Workbook();
  for (const {title,keys,token} of sheets) {
    const group = rows.filter(r => r.token === token);
    if (!group.length) continue;
    const sheet = book.addWorksheet(title,{views:[{state:'frozen',xSplit:2,ySplit:1}]});
    const columns = headers(keys);
    sheet.columns = columns.map((header,i) => ({header,width:[21,32,32,23][i] ?? 17}));
    sheet.autoFilter = {from:{row:1,column:1},to:{row:group.length+1,column:columns.length}};
    const header = sheet.getRow(1);
    header.height = 26;
    header.eachCell((cell,i) => {
      cell.font = {bold:true,color:{argb:'FFFFFFFF'}};
      cell.fill = {type:'pattern',pattern:'solid',fgColor:{argb:i<=4?'FF243B64':'FF1A62CC'}};
      cell.alignment = {vertical:'middle',horizontal:'center'};
    });
    for (const item of group) {
      const row = sheet.addRow(identity(item));
      row.height = 23;
      for (let i=1;i<=columns.length;i++) {
        const cell = row.getCell(i);
        cell.numFmt = i<=4 ? '@' : '0.######';
        cell.fill = {type:'pattern',pattern:'solid',fgColor:{argb:i<=4?'FFF1F5FA':'FFEAF4FF'}};
        if (i>4) cell.dataValidation = {type:'decimal',operator:'between',formulae:[0,1e9],allowBlank:true,showErrorMessage:true,error:'请填写非负数'};
      }
    }
  }
  const bytes = await book.xlsx.writeBuffer();
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([new Uint8Array(bytes)],{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'}));
  link.download = '模型价格导入模板.xlsx';
  link.click();
  setTimeout(()=>URL.revokeObjectURL(link.href),30000);
}

export async function readPrices(file: File, rows: Row[], draft: FormValues): Promise<FormValues> {
  if (!/\.xlsx$/i.test(file.name) || file.size > 5*1024*1024) throw Error('请选择不超过 5 MB 的 .xlsx 模板。');
  const ExcelJS = await import('exceljs');
  const book: Workbook = new ExcelJS.default.Workbook();
  try { await book.xlsx.load(await file.arrayBuffer()); }
  catch { throw Error('无法读取 Excel 文件，请使用下载的 .xlsx 模板。'); }
  const changes: FormValues = {};
  const byId = new Map(rows.map(r=>[r.model.modelId,r]));
  const seen = new Set<string>();
  for (const sheet of book.worksheets) {
    const config = sheets.find(s => s.title === sheet.name);
    if (!config) throw Error('工作表名称不匹配，请保留模板中的工作表名称。');
    const columns = headers(config.keys);
    if (columns.some((name,i)=>sheet.getRow(1).getCell(i+1).value!==name)) throw Error(sheet.name+'表头不一致，请重新下载模板。');
    sheet.eachRow((row,index)=>{
      if (index===1) return;
      const pos = sheet.name+' 第 '+index+' 行';
      const item = byId.get(row.getCell(2).text);
      if (!item || identity(item).some((v,i)=>row.getCell(i+1).value!==v) || item.token!==config.token) {
        throw Error(pos+'的供应商、模型 ID 或计价单位与当前配置不符。');
      }
      const id = item.model.id;
      if (seen.has(id)) throw Error(pos+'模型重复，请检查平台模型 ID。');
      seen.add(id);
      row.eachCell((cell,i)=>{
        if (i<=4 || cell.value==null || cell.value==='') return;
        const key = config.keys[i-5];
        if (!key) throw Error(pos+'存在模板以外的列。');
        const raw = cell.value;
        const value = typeof raw==='number' && raw>=0 && raw<=1e9 && Number(raw.toFixed(6))===raw
          ? raw.toFixed(6) : typeof raw==='string' ? raw.trim() : '';
        if (!valid(value)) throw Error(pos+'「'+labels[key]+'」请填写非负数，最多六位小数，不支持公式。');
        changes[key+':'+id] = String(Number(value));
      });
      if (!config.token) {
        const estimate = Number(changes['meterEst:'+id] ?? draft['meterEst:'+id]);
        const max = Number(changes['meterMax:'+id] ?? draft['meterMax:'+id]);
        if (max<=0 || estimate>max) throw Error(pos+'单次上限须大于零且不能低于默认预占量。');
      }
    });
  }
  if (!Object.keys(changes).length) throw Error('没有可导入的数值，请先填写价格。');
  return changes;
}
