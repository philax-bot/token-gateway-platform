import type { PoolRouting } from '@ai-gateway/contracts';

export type RoutingStrategyKey = PoolRouting['strategy'];

export interface RoutingStrategyGuide {
  summary: string;
  tag: string;
  tagTone: 'info' | 'neutral';
  basis: string;
  paramLabel: string;
  rule: string;
  scenario: string;
  example: string;
  prerequisite: string;
  rankedBy?: 'weight' | 'priority';
}

export const ROUTING_STRATEGY_ORDER: RoutingStrategyKey[] = [
  'stable',
  'weighted',
  'least_busy',
  'usage',
  'latency',
  'priority',
];

export const ROUTING_STRATEGY_GUIDE: Record<RoutingStrategyKey, RoutingStrategyGuide> = {
  stable: {
    summary: '按请求编号稳定排序，默认均衡且可复现',
    tag: '推荐',
    tagTone: 'info',
    basis: '请求编号哈希',
    paramLabel: '无需配置',
    rule: '使用请求编号与来源标识生成确定性排序。同一请求编号在候选集合相同时顺序一致，不同请求编号会自然分散到各来源；默认不参考权重与优先级。',
    scenario: '各来源能力与价格接近，希望先采用简单、稳定、便于排障和复现的分流方式。',
    example: '服务 A、B 均可用时，不同请求会均匀分布到 A 与 B；排查某次请求时，用相同请求编号试算可复现完全一致的候选排序。',
    prerequisite: '无需额外填写权重或优先级；故障隔离、容量上限与准入状态仍会在转发前自动跳过不可用来源。',
  },
  weighted: {
    summary: '按来源权重比例分配长期流量',
    tag: '按权重分配',
    tagTone: 'neutral',
    basis: '来源权重（1–1000）',
    paramLabel: '需配权重',
    rule: '基于请求编号与来源权重执行加权排序，权重越大的来源长期越容易排在前面。若高权重来源处于冷却或容量不足，将顺延尝试下一候选。',
    scenario: '按各渠道采购配额比例分摊流量，或给新接入的模型服务按小比例灰度放量。',
    example: '服务 A 权重设 3、服务 B 权重设 1；两者都健康且容量充足时，长期约 75% 流量优先选 A、25% 选 B。',
    prerequisite: '需在下方为每个来源设置权重（1–1000，默认 1）；实际比例仍受上游容量上限、冷却与额度约束影响。',
    rankedBy: 'weight',
  },
  least_busy: {
    summary: '优先发往当前在途请求最少的空闲来源',
    tag: '结合权重',
    tagTone: 'neutral',
    basis: '在途并发数 ÷ 权重',
    paramLabel: '可选权重',
    rule: '取该来源在服务级、模型入口级和共享容量组中的最大在途并发数，再除以来源权重，数值越小越优先；同分时按加权顺序打散。',
    scenario: '单次生成耗时差异大（如长文本/推理模型），容易出现个别渠道堆积，希望新请求优先落到更空闲的来源。',
    example: '服务 A 当前 8 个在途请求、服务 B 当前 12 个在途请求；权重均为 1 且都可用时，优先发往 A。若 B 权重为 2（12÷2=6 < 8），则优先 B。',
    prerequisite: '权重默认 1（即纯比在途并发数）；若各来源并发承载能力不同，可按承载比例调高大规格来源的权重。',
    rankedBy: 'weight',
  },
  usage: {
    summary: '按 RPM / TPM / 并发最紧水位，优先选余量更大的来源',
    tag: '按容量水位',
    tagTone: 'neutral',
    basis: '最高容量占用比',
    paramLabel: '依赖容量上限',
    rule: '分别计算每个来源的 RPM、TPM 和并发当前占用比例（已用 ÷ 上限），取三者中最高的一项作为负载分数，占用比例越低越优先；未配置上限的指标不参与比较。',
    scenario: '多个来源规格悬殊（例如一路高并发主通道 + 一路小配额补充通道），仅看绝对请求数无法反映真实余量。',
    example: '服务 A 并发 8/10（占用 80%），服务 B 并发 12/30（占用 40%）；在其余指标更低时优先选择余量更大的 B。',
    prerequisite: '建议先在「模型服务」或「共享容量」中配置 RPM / TPM / 并发上限；若候选均未配置上限，将退化为同分按权重分流。',
  },
  latency: {
    summary: '基于近 10 分钟真实响应速度，优先选更快的来源',
    tag: '按实时延迟',
    tagTone: 'neutral',
    basis: '近 10 分钟平均延迟',
    paramLabel: '自动采样',
    rule: '统计近 10 分钟已转发且成功调用的平均延迟（流式调用优先采用首 Token 耗时 TTFT，其次总耗时），耗时越短越优先。样本不足 3 次的冷启动来源按候选延迟中位数参与排序。',
    scenario: '对话助手、实时补全等对首字响应敏感的交互场景，且池内有持续稳定的调用样本。',
    example: '服务 A 近 10 分钟平均 TTFT 为 280 ms，服务 B 为 620 ms，且样本均不少于 3 次时，新请求优先选 A。',
    prerequisite: '每个来源需累计至少 3 次近 10 分钟成功样本才会使用真实延迟；全部缺样本时自动回退为均衡分流。',
  },
  priority: {
    summary: '严格按主备层级路由，主通道不可用时自动切备',
    tag: '主备切换',
    tagTone: 'neutral',
    basis: '优先级（小优先）+ 权重',
    paramLabel: '需配优先级',
    rule: '严格按优先级数字从小到大排序（0 为最高主用级别）；同一优先级内再按权重分配。转发前若主用来源处于故障冷却、达到容量上限或无法准入，会自动改选下一级备用来源。',
    scenario: '有明确主通道（如直连包年/企业专线）与兜底通道（如按量备援/第三方代理），日常希望固定走主用，异常或满载时无缝兜底。',
    example: '服务 A 优先级 0（主用）、服务 B 优先级 10（备用）。日常流量全部走 A；当 A 触发故障冷却或并发打满时，新请求自动切到 B（已转发中的请求不受影响）。',
    prerequisite: '请为同一模型的主用与备用来源设置不同的优先级数字（0–100，越小越优先），建议同时开启故障隔离保护以实现异常自动切备。',
    rankedBy: 'priority',
  },
};
