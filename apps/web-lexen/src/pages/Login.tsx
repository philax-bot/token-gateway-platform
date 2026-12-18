import { useState, type FormEvent } from 'react';
import { Icon } from '../icons';
import { Field, PasswordInput } from '../ui';
import { ApiError, login, setupWorkspace } from '../api';

export interface BootStatus { required: boolean; tokenRequired: boolean; devLogin: boolean }

export function Login({ boot, message, onInitialized, onDone }: {
  boot: BootStatus; message?: string; onInitialized?: () => void; onDone: () => Promise<void>;
}) {
  const [directoryId, setDirectoryId] = useState('');
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [bootstrapToken, setBootstrapToken] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const setup = boot.required;

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      if (setup) {
        await setupWorkspace({ directoryId: directoryId.trim(), name: name.trim(), password, bootstrapToken });
        setBootstrapToken('');
        onInitialized?.();
      }
      await login(directoryId.trim(), password);
      setPassword('');
      await onDone();
    } catch (cause) {
      setError(cause instanceof ApiError || cause instanceof Error ? cause.message : '登录失败，请重试。');
    } finally {
      setBusy(false);
    }
  }

  return <div className="login">
    <section className="login-intro">
      <div className="login-brand">
        <span className="login-mark" aria-hidden="true"><Icon name="signal" size={22} /></span>
        <span><b>Signal Atlas</b><small>企业 AI 资源运营</small></span>
      </div>
      <span className="eyebrow">ENTERPRISE AI OPERATIONS</span>
      <h1>让每份 AI 资源<br />都有清楚的<span className="hl">去向</span>。</h1>
      <p className="login-lead">开通人员、治理模型、分配项目额度，<br />在同一条业务链路中追溯每次调用。</p>
      <div className="login-chain" aria-hidden="true">
        <b>组织</b><span className="chain-sep">→</span><b>项目 / 应用</b><span className="chain-sep">→</span>
        <b>成员用途</b><span className="chain-sep">→</span><b>模型池</b><span className="chain-sep">→</span><b>调用</b>
      </div>
    </section>

    <section className="login-card" aria-labelledby="login-title">
      <span className="eyebrow">{setup ? 'INITIAL SETUP' : 'WELCOME BACK'}</span>
      <h2 id="login-title">{setup ? '初始化企业管理员' : '登录企业工作空间'}</h2>
      <p className="login-hint">{setup ? '首次初始化只能执行一次。管理员创建后即可为同事开通。' : '成员账号由运营创建，停用或到期账号不能登录。'}</p>
      <form onSubmit={event => void submit(event)} noValidate={false}>
        {setup && boot.tokenRequired && <Field label="安装口令" required htmlFor="setup-token" help="由安装负责人提供，仅用于首次创建管理员。">
          <PasswordInput id="setup-token" value={bootstrapToken} onChange={setBootstrapToken} autoComplete="off" required />
        </Field>}
        {setup && <Field label="管理员姓名" required htmlFor="setup-name">
          <input id="setup-name" className="input" value={name} onChange={event => setName(event.target.value)} required autoComplete="name" />
        </Field>}
        <Field label="登录账号" required htmlFor="login-account" help={setup ? '用于首次登录，之后也是你的登录名。' : '由运营创建，不能与他人重复。'}>
          <input id="login-account" className="input" value={directoryId} onChange={event => setDirectoryId(event.target.value)}
            required autoComplete="username" autoFocus={!setup} />
        </Field>
        <Field label="密码" required htmlFor="login-password">
          <PasswordInput id="login-password" value={password} onChange={setPassword}
            autoComplete={setup ? 'new-password' : 'current-password'} required minLength={setup ? 12 : undefined}
            invalid={!!error} />
        </Field>
        {(error || message) && <div className="notice is-danger" role="alert">{error || message}</div>}
        <button type="submit" className="btn btn-primary" disabled={busy}>
          {busy ? '正在处理…' : setup ? '创建管理员并登录' : '登录'}
        </button>
      </form>
      <p className="login-foot">{setup ? '密码至少 12 位。初始化请求只在本机可用。' : <>新界面从登录页开始重建；<b>业务数据与账号沿用现有工作区</b>，不会新建第二套数据。</>}</p>
    </section>
  </div>;
}
