import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { modelProviders, type WorkspaceState } from '@ai-gateway/contracts';
import { serviceBaseUrl } from './model-configuration';
import { frozenServiceCredential, prepareServiceCredentialBinding, routeSecret } from './upstream-credentials';
import { pick } from './validation';
import { catalogUrl, readModelCatalog } from './verification';

export async function discoverModels(state: WorkspaceState, body: Record<string, unknown>) {
  const provider = pick(modelProviders(state.providers), String(body.providerId), 'provider');
  const service = body.serviceId ? pick(state.services, String(body.serviceId), 'service') : undefined;
  const sameProvider = service && (service.providerId ?? 'openai-compatible') === provider.id;
  const url = catalogUrl(serviceBaseUrl(body.baseUrl), provider.adapter);
  // A draft must not turn the control plane into a proxy or redirect a saved key.
  const saved = sameProvider && catalogUrl(service.baseUrl, provider.adapter) === url;
  const standard = provider.baseUrl && catalogUrl(provider.baseUrl, provider.adapter) === url;
  const mode = body.credentialMode;
  if (!saved && !standard) throw new ForbiddenException('请使用供应商默认地址，或先保存自定义服务地址后再获取列表。');
  if (!['127.0.0.1','localhost','[::1]'].includes(new URL(url).hostname) && process.env.ALLOW_UPSTREAM_VALIDATION !== 'true') {
    throw new ForbiddenException('当前环境未开启外部上游验证，可手动添加模型。');
  }
  let secret = '';
  if (mode === 'inline' && typeof body.credentialSecret === 'string' && body.credentialSecret.trim()) {
    secret = prepareServiceCredentialBinding(state, {credentialSecret: body.credentialSecret}, undefined, provider.id).secret;
  } else if (mode === 'managed' || mode === 'inline' || mode === 'keep') {
    const id = mode === 'managed' ? body.credentialId : service?.credentialId;
    const ref = mode === 'keep' ? service?.credentialRef : null;
    if (mode === 'keep' ? !ref : typeof id !== 'string' || !id) throw new BadRequestException('请先填写 API Key 或选择凭据。');
    const reuseSaved = saved && (mode === 'keep' || id === service?.credentialId);
    if (!reuseSaved && !(standard && mode === 'managed')) {
      throw new ForbiddenException('该凭据只能用于原服务地址或供应商默认地址。');
    }
    const binding = prepareServiceCredentialBinding(state, {credentialId: mode === 'keep' ? null : id, credentialRef: ref}, reuseSaved ? service : undefined, provider.id);
    const credential = frozenServiceCredential(state, binding.credentialId);
    secret = routeSecret(state,{credential, credentialRef: binding.credentialRef});
  } else if (mode !== 'none') throw new BadRequestException('请选择身份验证方式。');

  const {response, rows} = await readModelCatalog(url, secret).catch(() => {
    throw new BadRequestException('无法读取模型目录，请检查连接或手动添加模型。');
  });
  if ([401,403].includes(response.status)) throw new BadRequestException('上游鉴权失败，请检查密钥及模型目录权限。');
  if (!response.ok) throw new BadRequestException(`上游目录请求失败（HTTP ${response.status}），可手动添加模型。`);
  if (!Array.isArray(rows)) throw new BadRequestException('上游未返回兼容的模型列表，可手动添加模型。');
  const items = [];
  const seen = new Set<string>();
  for (const row of rows) {
    const id = row?.id ?? row?.slug ?? row?.name;
    if (typeof id !== 'string' || !id.trim() || id.length > 120 || seen.has(id) || (secret && id.includes(secret))) continue;
    seen.add(id);
    const name = row.name ?? row.display_name;
    const context = row.context_window;
    items.push({id, name: typeof name === 'string' && name.length <= 100 && !(secret && name.includes(secret)) ? name : undefined,
      contextTokens: Number.isSafeInteger(context) && context > 0 ? context : undefined});
  }
  if (rows.length && !items.length) throw new BadRequestException('目录中没有可识别的模型标识，可手动添加模型。');
  return {items};
}
