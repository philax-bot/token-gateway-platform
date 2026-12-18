import type {ModelProvider} from '@ai-gateway/contracts';
import {providerMark,markTint} from './provider-mark';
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

const logos=new Map(Object.entries({
  openai,deepseek,zhipu,kimi,aliyun,tencent,baidu,minimax,xiaomi,iflytek,stepfun,siliconflow,cohere,jina,xai,volcengine,
}));

export function ProviderMark({id,name,className=''}:{id:string;name:string;className?:string}){
  const logo=logos.get(id);
  const mark=providerMark(id,name);
  return <span aria-hidden="true" className={`provider-mark ${className}${logo?' has-logo':''}`} style={logo?undefined:{background:markTint(mark.color),color:mark.color}}>
    {logo?<img src={logo} alt=""/>:mark.label}
  </span>;
}

export function ProviderCardIdentity({provider,caption}:{provider:ModelProvider;caption:string}){
  return <>
    <ProviderMark id={provider.id} name={provider.name} className="provider-card-mark"/>
    <span className="provider-card-text"><strong>{provider.name}</strong><small>{caption}</small></span>
  </>;
}
