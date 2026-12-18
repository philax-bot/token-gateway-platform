import type {ModelKind} from './model-kinds.js';
import type {ModelReferencePrice} from './model-reference-price.js';

export interface OfficialModelPreset {
  providerId:string;
  upstreamModel:string;
  name:string;
  kind:ModelKind;
  contextTokens?:number;
  docsUrl:string;
}

type PresetEntry = readonly [upstreamModel:string,name:string,contextTokens:number|undefined,kind?:ModelKind,docsUrl?:string];

function providerPresets(providerId:string,docsUrl:string,entries:readonly PresetEntry[]):OfficialModelPreset[]{
  return entries.map(([upstreamModel,name,contextTokens,kind='chat',source=docsUrl])=>({providerId,upstreamModel,name,kind,contextTokens,docsUrl:source}));
}

const dashscopeChat='https://help.aliyun.com/zh/model-studio/text-generation-model/';
const dashscopeEmbedding='https://help.aliyun.com/en/model-studio/embedding-interfaces-compatible-with-openai';
const tencentModels='https://cloud.tencent.com/document/product/1823/130051';
const tencentPricing='https://cloud.tencent.com/document/product/1823/130055/';
const mimoModels='https://mimo.mi.com/docs/en-US/quick-start/model';
const mimoFlash='https://mimo.mi.com/models/en-US/mimo-v2.6-flash';
const glmFlash='https://docs.bigmodel.cn/cn/guide/models/vlm/glm-5.3-flash';
const arkModels='https://docs.volcengine.com/docs/ark/model-list?lang=zh&redirect=1';

export const OFFICIAL_MODEL_PRESETS:readonly OfficialModelPreset[]=[
  {providerId:'deepseek',upstreamModel:'deepseek-flash',name:'DeepSeek Flash',kind:'chat',contextTokens:1_000_000,docsUrl:'https://api-docs.deepseek.com/zh-cn/quick_start/pricing/'},
  {providerId:'deepseek',upstreamModel:'deepseek-v4-pro',name:'DeepSeek V4 Pro',kind:'chat',contextTokens:1_000_000,docsUrl:'https://api-docs.deepseek.com/zh-cn/quick_start/pricing/'},
  {providerId:'zhipu',upstreamModel:'glm-5.1',name:'GLM-5.1',kind:'chat',contextTokens:200_000,docsUrl:'https://docs.bigmodel.cn/cn/guide/models/text/glm-5.1'},
  {providerId:'zhipu',upstreamModel:'glm-5',name:'GLM-5',kind:'chat',contextTokens:200_000,docsUrl:'https://docs.bigmodel.cn/cn/guide/models/text/glm-5'},
  {providerId:'kimi',upstreamModel:'kimi-k3.1-pro',name:'Kimi K3.1 Pro',kind:'chat',contextTokens:1_048_576,docsUrl:'https://platform.kimi.com/docs/models'},
  {providerId:'kimi',upstreamModel:'kimi-k3',name:'Kimi K3',kind:'chat',contextTokens:1_048_576,docsUrl:'https://platform.kimi.com/docs/models'},
  {providerId:'kimi',upstreamModel:'kimi-k3.1-pro-highspeed',name:'Kimi K3.1 Pro 高速版',kind:'chat',contextTokens:1_048_576,docsUrl:'https://platform.kimi.com/docs/models'},
  ...providerPresets('zhipu',glmFlash,[
    ['glm-5.4','GLM-5.4',1_000_000,'chat','https://docs.bigmodel.cn/cn/guide/models/glm-5.4'],
    ['glm-5.3','GLM-5.3',1_000_000,'chat','https://docs.bigmodel.cn/cn/guide/models/text/glm-5.3'],
    ['glm-5.3-flash','GLM-5.3-Flash',1_000_000],
    ['glm-5.3-flashx','GLM-5.3-FlashX',1_000_000],
    ['glm-5.3-flashx-legal','GLM-5.3-FlashX Legal',1_000_000],
    ['glm-5.2','GLM-5.2',1_000_000,'chat','https://docs.bigmodel.cn/cn/guide/models/text/glm-5.2'],
    ['embedding-3','智谱 Embedding-3',3_072,'embeddings','https://docs.bigmodel.cn/cn/guide/models/embedding/embedding-3'],
  ]),
  ...providerPresets('aliyun',dashscopeChat,[
    ['qwen4-max','Qwen4 Max',1_000_000],
    ['qwen3.8-max','Qwen3.8 Max',1_000_000],
    ['qwen3.8-flash','Qwen3.8 Flash',1_000_000],
    ['qwen3.8-2.4t-a95b','Qwen3.8 2.4T A95B',1_000_000,'chat','https://help.aliyun.com/en/model-studio/qwen3-8-2-4t-a95b'],
    ['qwen3.8-27b','Qwen3.8 27B',1_000_000,'chat','https://help.aliyun.com/zh/model-studio/qwen3-8-27b'],
    ['qwen3.7-max','Qwen3.7 Max',1_000_000],
    ['qwen3.7-plus','Qwen3.7 Plus',1_000_000],
    ['qwen3.7-flash','Qwen3.7 Flash',1_000_000],
    ['qwen3.6-plus','Qwen3.6 Plus',1_000_000],
    ['qwen3.6-flash','Qwen3.6 Flash',1_000_000],
    ['qwen3.6-35b-a3b','Qwen3.6 35B A3B',256_000],
    ['qwen3.5-27b','Qwen3.5 27B',256_000],
    ['deepseek-v4.1-flash-1017','百炼 DeepSeek V4.1 Flash',1_000_000],
    ['glm-5.3','百炼 GLM-5.3',1_000_000],
    ['qwen3.7-text-embedding','Qwen3.7 文本向量',128_000,'embeddings',dashscopeEmbedding],
    ['qwen3.7-text-embedding-flash','Qwen3.7 文本向量 Flash',128_000,'embeddings','https://help.aliyun.com/zh/model-studio/text-embedding-synchronous-api/'],
    ['text-embedding-v4','百炼 Text Embedding V4',8_192,'embeddings',dashscopeEmbedding],
    ['text-embedding-v3','百炼 Text Embedding V3',8_192,'embeddings',dashscopeEmbedding],
  ]),
  ...providerPresets('volcengine',arkModels,[
    ['doubao-seed-evolving','豆包 Seed Evolving',1_024_000],
    ['doubao-seed-2-1-pro-260915','豆包 Seed 2.1 Pro',1_024_000],
    ['doubao-seed-2-1-lite-260915','豆包 Seed 2.1 Lite',1_024_000],
    ['doubao-seed-2-1-turbo-260628','豆包 Seed 2.1 Turbo',256_000],
    ['doubao-seed-2-0-lite-260428','豆包 Seed 2.0 Lite LTS',256_000],
    ['doubao-seed-2-0-mini-260428','豆包 Seed 2.0 Mini LTS',256_000],
    ['doubao-seedream-5-5-261028','豆包 Seedream 5.5',undefined,'image'],
    ['doubao-seedream-5-0-pro-260628','豆包 Seedream 5.0 Pro',undefined,'image'],
    ['doubao-seedance-2-5-260628','豆包 Seedance 2.5',undefined,'video'],
    ['doubao-seedance-2-5-flash-261115','豆包 Seedance 2.5 Flash',undefined,'video'],
    ['doubao-seedance-2-0-260128','豆包 Seedance 2.0',undefined,'video'],
    ['doubao-seedance-2-0-fast-260128','豆包 Seedance 2.0 Fast',undefined,'video'],
    ['doubao-seedance-2-0-mini-260615','豆包 Seedance 2.0 Mini',undefined,'video'],
  ]),
  ...providerPresets('tencent',tencentModels,[
    ['hy4','腾讯混元 Hy4',1_024_000],
    ['hy4-flash','腾讯混元 Hy4 Flash',1_024_000],
    ['hy3','腾讯混元 Hy3',256_000],
    ['hy-mt3-pro','混元翻译 Hy-MT3 Pro',8_000],
    ['hy-mt3-plus','混元翻译 Hy-MT3 Plus',8_000],
    ['hy-mt3-lite','混元翻译 Hy-MT3 Lite',8_000],
  ]),
  ...providerPresets('baidu','https://intl.cloud.baidu.com/en/doc/qianfan/s/7m95lyy43-intl-en',[
    ['ernie-5.5-flash-preview','文心 ERNIE 5.5 Flash Preview',1_000_000],
    ['ernie-5.1','文心 ERNIE 5.1',undefined,'chat','https://cloud.baidu.com/doc/qianfan-api/s/5mwsodmx3'],
    ['ernie-light-dt-1.0','文心 ERNIE Light DT 1.0',1_000_000],
    ['deepseek-v4.1-flash-1017','千帆 DeepSeek V4.1 Flash',1_000_000],
    ['deepseek-v4-pro-0813','千帆 DeepSeek V4 Pro 0813',1_000_000],
    ['deepseek-v4-pro','千帆 DeepSeek V4 Pro',1_000_000],
  ]),
  ...providerPresets('minimax','https://platform.minimax.cn/docs/guides/models-intro',[
    ['MiniMax-M3.1-Flash','MiniMax M3.1 Flash',1_000_000],
    ['MiniMax-M3','MiniMax M3',1_000_000],
  ]),
  ...providerPresets('xiaomi',mimoModels,[
    ['mimo-v2.6-pro','MiMo V2.6 Pro',1_000_000],
    ['mimo-v2.6-flash','MiMo V2.6 Flash',1_000_000],
    ['mimo-v2.6-pro-ultraspeed','MiMo V2.6 Pro UltraSpeed',1_000_000],
  ]),
  ...providerPresets('iflytek','https://www.xfyun.cn/doc/spark/Spark-X2.5%E6%A8%A1%E5%9E%8B%E4%BB%8B%E7%BB%8D.html',[
    ['spark-x2.5','讯飞星火 X2.5',256_000],
    ['spark-x2.5-4b','讯飞星火 X2.5 4B',1_000_000],
    ['spark-x2.5-1.7b','讯飞星火 X2.5 1.7B',1_000_000],
  ]),
  ...providerPresets('stepfun','https://platform.stepfun.com/',[
    ['step-5-preview','Step 5 Preview',1_000_000],
    ['step-3.7-flash','Step 3.7 Flash',256_000,'chat','https://huggingface.co/stepfun-ai/Step-3.7-Flash'],
    ['step-3.5-flash','Step 3.5 Flash',256_000,'chat','https://huggingface.co/stepfun-ai/Step-3.5-Flash'],
  ]),
  ...providerPresets('siliconflow','https://docs.siliconflow.cn/docs/usercases/use-siliconcloud-in-lazycraft',[
    ['BAAI/bge-m3','BGE-M3',8_192,'embeddings'],
    ['Qwen/Qwen3-Embedding-8B','Qwen3 Embedding 8B',32_768,'embeddings'],
    ['BAAI/bge-reranker-v2-m3','BGE Reranker V2 M3',8_192,'rerank'],
    ['Qwen/Qwen3-Reranker-8B','Qwen3 Reranker 8B',32_768,'rerank'],
    ['Qwen/Qwen-Image','Qwen Image',undefined,'image'],
    ['Kwai-Kolors/Kolors','可图 Kolors',undefined,'image'],
  ]),
  {providerId:'openai',upstreamModel:'gpt-5.4',name:'GPT-5.4',kind:'chat',contextTokens:1_050_000,docsUrl:'https://developers.openai.com/api/docs/models/gpt-5.4'},
  {providerId:'openai',upstreamModel:'gpt-5.4-mini',name:'GPT-5.4 mini',kind:'chat',contextTokens:400_000,docsUrl:'https://developers.openai.com/api/docs/models/gpt-5.4-mini'},
];

export const officialModelPresetId=(preset:OfficialModelPreset)=>`${preset.providerId}:${preset.upstreamModel}`;

type TokenQuote = readonly [upstreamModel:string,input:number,output:number,cached?:number|null,conditions?:string,source?:string];
const checkedOn='2026-12-03';

function cnyTokens(providerId:string,sourceUrl:string,entries:readonly TokenQuote[],defaultConditions?:string):ModelReferencePrice[]{
  return entries.map(([upstreamModel,inputPrice,outputPrice,cachedInputPrice=null,conditions=defaultConditions,source=sourceUrl])=>({
    providerId,upstreamModel,sourceUrl:source,checkedOn,conditions,currency:'CNY',unit:'tokens',inputPrice,outputPrice,cachedInputPrice,
  }));
}

function cnyImage(providerId:string,upstreamModel:string,sourceUrl:string,price:number,conditions?:string):ModelReferencePrice{
  return {providerId,upstreamModel,sourceUrl,checkedOn,conditions,currency:'CNY',unit:'per_image',price};
}

const deepseekPricing='https://api-docs.deepseek.com/zh-cn/quick_start/pricing/';
const kimiPricing='https://platform.kimi.com/docs/pricing/chat';
const zhipuPricing='https://docs.bigmodel.cn/cn/guide/start/pricing';
const aliyunPricing='https://help.aliyun.com/zh/model-studio/model-pricing';
const arkPricing='https://docs.volcengine.com/docs/ark/model-pricing?lang=zh';
const baiduPricing='https://cloud.baidu.com/doc/qianfan/s/wmh4sv6ya';
const minimaxPricing='https://platform.minimax.cn/docs/pricing/overview';
const siliconflowPricing='https://www.siliconflow.cn/pricing';
const stepfunPricing='https://platform.stepfun.com/docs/zh/guides/pricing/details';
const sparkPricing='https://maas.xfyun.cn/modelSquare?ch=MaaS-jgkol-6B2D';
const openaiPricing='https://developers.openai.com/api/docs/pricing';

const usdToCny=6.7079;
const toCny=(usd:number)=>Number((usd*usdToCny).toFixed(6));
const openaiRate='估算采用中国外汇交易中心 2026-12-02 美元兑人民币中间价 6.7079。';
const deepseekPeak='北京时间工作日 9:00–12:00 和 14:00–18:00 高峰价。其余时段和中国法定节假日按半价。';
const baiduPeak='北京时间 8:00–22:00 高峰价，22:00–次日 8:00 按半价。';
const aliyunBeijing='华北2（北京）在线推理。';
const arkText='按量在线推理，非音频输入。缓存存储另计。';
const inputOnly='仅按输入 Token 计费。';

export const OFFICIAL_MODEL_REFERENCE_PRICES:readonly ModelReferencePrice[]=[
  ...cnyTokens('deepseek',deepseekPricing,[
    ['deepseek-flash',2,8,0.04],
    ['deepseek-v4-pro',9,27,0.3],
  ],deepseekPeak),
  ...cnyTokens('kimi',kimiPricing,[
    ['kimi-k3.1-pro',13,68,1.3,'标准推理。5 分钟 / 1 小时缓存写入分别为 13 / 26 元每百万 Token。'],
    ['kimi-k3',20,100,2,'标准推理。5 分钟 / 1 小时缓存写入分别为 20 / 40 元每百万 Token。'],
    ['kimi-k3.1-pro-highspeed',26,136,1.3,'高速推理。5 分钟 / 1 小时缓存写入分别为 26 / 52 元每百万 Token。'],
  ]),
  ...cnyTokens('zhipu',zhipuPricing,[
    ['glm-5.4',8,28,2],['glm-5.3',8,28,2],['glm-5.2',8,28,2],
    ['glm-5.3-flash',0.8,2.8,0.23],['glm-5.3-flashx',2,7,0.57],['glm-5.3-flashx-legal',2,7,0.57],
    ['glm-5.1',6,24,1.3,'输入不足 32K。达到 32K 时，每百万 Token 的输入、输出、缓存命中价分别为 8、28、2 元。'],
    ['glm-5',4,18,1,'输入不足 32K。达到 32K 时，每百万 Token 的输入、输出、缓存命中价分别为 6、22、1.5 元。'],
    ['embedding-3',0.5,0,null,inputOnly],
  ],'在线推理。缓存存储限时免费。'),
  ...cnyTokens('aliyun',aliyunPricing,[
    ['qwen4-max',10,30],['qwen3.8-max',12,36],['qwen3.8-flash',0.8,2.7],
    ['qwen3.8-2.4t-a95b',12,36],['qwen3.8-27b',3,12],
    ['qwen3.7-max',12,36],
    ['qwen3.7-plus',2,8,null,`${aliyunBeijing} 输入不超过 256K 的原价，超过 256K 为输入 6、输出 24 元每百万 Token。`],
    ['qwen3.7-flash',0.2,0.8,null,`${aliyunBeijing} 输入不超过 32K，32K 以上至 256K 为 0.6 / 2.4 元，超过 256K 为 1.2 / 4.8 元每百万 Token（输入 / 输出）。`],
    ['qwen3.6-plus',2,12,null,`${aliyunBeijing} 输入不超过 256K，超过 256K 为输入 8、输出 48 元每百万 Token。`],
    ['qwen3.6-flash',1.2,7.2,null,`${aliyunBeijing} 输入不超过 256K，超过 256K 为输入 4.8、输出 28.8 元每百万 Token。`],
    ['qwen3.6-35b-a3b',1.8,10.8],
    ['qwen3.5-27b',0.6,4.8,null,`${aliyunBeijing} 输入不超过 128K，超过 128K 为输入 1.8、输出 14.4 元每百万 Token。`],
    ['deepseek-v4.1-flash-1017',2,8,null,`${aliyunBeijing} 忙时价，闲时输入 1、输出 4 元每百万 Token。`],
    ['glm-5.3',8,28],
    ['qwen3.7-text-embedding',0.5,0,null,`${aliyunBeijing}${inputOnly}`],
    ['qwen3.7-text-embedding-flash',0.125,0,null,`${aliyunBeijing}${inputOnly}`],
    ['text-embedding-v4',0.5,0,null,`${aliyunBeijing}${inputOnly}`],
    ['text-embedding-v3',0.5,0,null,`${aliyunBeijing}${inputOnly}`],
  ],aliyunBeijing),
  ...cnyTokens('volcengine',arkPricing,[
    ['doubao-seed-evolving',6,30,1.2],
    ['doubao-seed-2-1-pro-260915',6,30,1.2],
    ['doubao-seed-2-1-lite-260915',0.8,2.7,0.16,`${arkText} 音频输入及其缓存命中分别为 12 和 2.4 元每百万 Token。`],
    ['doubao-seed-2-1-turbo-260628',3,15,0.6],
    ['doubao-seed-2-0-lite-260428',0.6,3.6,0.12,`${arkText} 输入不超过 32K。32K 以上至 128K 每百万 Token 为 0.9 / 5.4 / 0.18 元，超过 128K 为 1.8 / 10.8 / 0.36 元（输入 / 输出 / 缓存命中）。`],
    ['doubao-seed-2-0-mini-260428',0.2,2,0.04,`${arkText} 输入不超过 32K。32K 以上至 128K 每百万 Token 为 0.4 / 4 / 0.08 元，超过 128K 为 0.8 / 8 / 0.16 元（输入 / 输出 / 缓存命中）。`],
    ['doubao-seedance-2-5-260628',0,70,null,'按生成视频 Token 计费。480p/720p 无视频输入为 70 元，含视频输入为 42 元每百万 Token。1080p 为 77 / 46 元，4K 为 31 / 19 元（无 / 有视频输入）。'],
    ['doubao-seedance-2-5-flash-261115',0,46,null,'按生成视频 Token 计费。480p/720p 无视频输入为 46 元，含视频输入为 28 元每百万 Token。'],
    ['doubao-seedance-2-0-260128',0,46,null,'按生成视频 Token 计费。480p/720p 无视频输入为 46 元，含视频输入为 28 元每百万 Token。1080p 为 51 / 31 元，4K 为 26 / 16 元（无 / 有视频输入）。'],
    ['doubao-seedance-2-0-fast-260128',0,37,null,'按生成视频 Token 计费。480p/720p 无视频输入为 37 元，含视频输入为 22 元每百万 Token。'],
    ['doubao-seedance-2-0-mini-260615',0,23,null,'按生成视频 Token 计费。480p/720p 无视频输入为 23 元，含视频输入为 14 元每百万 Token。'],
  ],arkText),
  cnyImage('volcengine','doubao-seedream-5-5-261028',arkPricing,0.13,'输出不超过 261 万像素。更高分档为 0.23 或 0.52 元/张，输入图片为 0.05 元/张。'),
  cnyImage('volcengine','doubao-seedream-5-0-pro-260628',arkPricing,0.30,'单图生成，输出不超过 261 万像素。更高分辨率 0.60 元/张。拆分图层按 0.15 或 0.30 元/张。首张输入图片免费，第 2 张起 0.02 元/张。'),
  ...cnyTokens('tencent',tencentPricing,[
    ['hy4',6,18,0.3,'广州在线推理目录价。北京时间 2026-12-31 23:59:59 前按目录价 50% 结算。'],
    ['hy4-flash',0.5,2,0.02],['hy3',1,4,0.25],
    ['hy-mt3-pro',0.5,2],['hy-mt3-plus',0.5,2],['hy-mt3-lite',0.3,1.2],
  ],'广州地区在线推理按需价格。'),
  ...cnyTokens('baidu',baiduPricing,[
    ['ernie-5.5-flash-preview',2,8,0.2,`按活动结束后原价。 ${baiduPeak}`],
    ['ernie-5.1',4,18,null,'输入不超过 32K。32K 以上至 128K 为输入 6、输出 22 元每百万 Token。'],
    ['ernie-light-dt-1.0',8,28,0.8],
    ['deepseek-v4.1-flash-1017',2,8,0.04,baiduPeak],
    ['deepseek-v4-pro-0813',9,27,null,'北京时间 8:00–22:00 高峰价，22:00–次日 8:00 输入 4.5、输出 13.5 元每百万 Token。定价页注明缓存命中优惠已结束。'],
    ['deepseek-v4-pro',12,24,1],
  ]),
  ...cnyTokens('minimax',minimaxPricing,[
    ['MiniMax-M3.1-Flash',1,4,0.1],
    ['MiniMax-M3',2.1,8.4,0.42,'标准推理，输入不超过 512K。超过 512K 的输入、输出、缓存读取价为 4.2、16.8、0.84 元每百万 Token。优先模式按标准版 1.5 倍。'],
  ]),
  ...cnyTokens('xiaomi',mimoFlash,[
    ['mimo-v2.6-pro',3,6,0.025,undefined,'https://mimo.mi.com/models/en-US/mimo-v2.6-pro'],
    ['mimo-v2.6-flash',1,2,0.02],
    ['mimo-v2.6-pro-ultraspeed',30,60,0.25,undefined,'https://mimo.mi.com/models/zh-CN/mimo-v2.6-pro-ultraspeed'],
  ],'按量 API 文本价。'),
  ...cnyTokens('stepfun',stepfunPricing,[
    ['step-5-preview',7,20,0.7],
    ['step-3.7-flash',1.35,8.1,0.27,undefined,'https://platform.stepfun.com/docs/zh/guides/models/step-3.7-flash'],
    ['step-3.5-flash',0.7,2.1,0.14,undefined,'https://platform.stepfun.com/docs/zh/guides/models/step-3.5-flash'],
  ]),
  ...cnyTokens('iflytek',sparkPricing,[
    ['spark-x2.5',3.2,12,null,'在线推理目录价。厂商页面显示限时优惠，实际折扣及缓存命中价以账户报价为准。'],
    ['spark-x2.5-4b',0,0,null,'厂商模型广场显示限时免费。优惠结束后以官方价格为准。'],
    ['spark-x2.5-1.7b',0,0,null,'厂商模型广场标为免费。'],
  ]),
  ...cnyTokens('siliconflow',siliconflowPricing,[
    ['BAAI/bge-m3',0,0,null,'普通版免费，Pro 版另计。'],
    ['BAAI/bge-reranker-v2-m3',0,0,null,'普通版免费，Pro 版另计。'],
    ['Qwen/Qwen3-Embedding-8B',0.28,0,null,inputOnly,'https://www.siliconflow.cn/models/Qwen%2FQwen3-Embedding-8B'],
    ['Qwen/Qwen3-Reranker-8B',0.28,0,null,inputOnly,'https://www.siliconflow.cn/models/Qwen%2FQwen3-Reranker-8B'],
  ]),
  cnyImage('siliconflow','Qwen/Qwen-Image',siliconflowPricing,0.30),
  cnyImage('siliconflow','Kwai-Kolors/Kolors',siliconflowPricing,0),
  ...cnyTokens('openai',openaiPricing,[
    ['gpt-5.4',toCny(2.5),toCny(15),toCny(0.25),`标准文本价，美元原价 2.5 / 15 / 0.25（输入 / 输出 / 缓存命中）。${openaiRate}超过 272K 输入、Batch 和区域处理另计。`],
    ['gpt-5.4-mini',toCny(0.75),toCny(4.5),toCny(0.075),`标准文本价，美元原价 0.75 / 4.5 / 0.075（输入 / 输出 / 缓存命中）。${openaiRate}Batch 和区域处理另计。`],
  ]),
];
