import { Icon } from './icons';
import { COMPATIBLE_PROVIDER_ID, providerMonogram } from './provider-onboarding';
import openai from './provider-logos/openai.svg';
import deepseek from './provider-logos/deepseek-color.svg';
import zhipu from './provider-logos/zhipu-color.svg';
import kimi from './provider-logos/kimi-color.svg';
import aliyun from './provider-logos/bailian-color.svg';
import tencent from './provider-logos/tencentcloud-color.svg';
import baidu from './provider-logos/baiducloud-color.svg';
import minimax from './provider-logos/minimax-color.svg';
import xiaomi from './provider-logos/xiaomimimo.svg';
import iflytek from './provider-logos/spark-color.svg';
import stepfun from './provider-logos/stepfun-color.svg';
import siliconflow from './provider-logos/siliconcloud-color.svg';
import cohere from './provider-logos/cohere-color.svg';
import jina from './provider-logos/jina.svg';
import xai from './provider-logos/xai.svg';
import volcengine from './provider-logos/volcengine-color.svg';

const LOGOS = new Map<string, string>(Object.entries({
  openai,
  deepseek,
  zhipu,
  kimi,
  aliyun,
  tencent,
  baidu,
  minimax,
  xiaomi,
  iflytek,
  stepfun,
  siliconflow,
  cohere,
  jina,
  xai,
  volcengine,
}));

export function ProviderMark({ id, name, size = 'md' }: {
  id: string;
  name: string;
  size?: 'sm' | 'md' | 'lg';
}) {
  const logo = LOGOS.get(id);
  const isGeneric = id === COMPATIBLE_PROVIDER_ID;
  const iconSize = size === 'sm' ? 12 : size === 'lg' ? 20 : 18;
  return (
    <span
      aria-hidden="true"
      className={`provider-logo is-${size} ${logo ? 'has-logo' : isGeneric ? 'is-generic' : 'is-monogram'}`}
    >
      {logo
        ? <img src={logo} alt="" />
        : isGeneric
          ? <Icon name="sliders" size={iconSize} />
          : providerMonogram({ id, name })}
    </span>
  );
}
