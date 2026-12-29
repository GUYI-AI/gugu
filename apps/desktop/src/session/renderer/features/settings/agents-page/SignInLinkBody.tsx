import { useRef, useState, type FormEvent } from 'react';
import { Check, ChevronLeft, Copy, ExternalLink, Link2 } from '@/lib/icons';
import { LoadingIndicator } from '@/lib/loading/LoadingIndicator';
import { copyExternalLink, openExternalLinkInBrowser } from '@renderer/lib/open-web-link';
import { Button } from '@renderer/lib/ui/button';
import { Input } from '@renderer/lib/ui/input';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { rendererLogger } from '@/lib/log';

/**
 * 登录窗口的正文(#2507)—— 两种登录(终端里跑 `<cli> login` / 协议登录)长成同一个样子。
 *
 * owner 2026-11-12:「参考个人助理连接应用……有链接就给个链接，搞完之后如果需要验证码，就给个输入框让你填码，
 * 就很简洁。不用像现在这样，打开个类似终端的东西还需要我手填……无非就是给链接，要么等待，要么直接就成了」。
 * ⇒ 照连接应用的 CLI 登录(`integration-setup-modal.tsx` 的 `IntegrationCliLogin`)排:一句等待说明、
 *    设备码(有才出)、复制链接;底部主按钮「打开授权页」。只多一格:CLI 要把码贴回去时的输入框。
 */
/**
 * Claude Code 存不下登录时的原话(2.1.293:「Couldn't save your login. If your Mac's keychain is locked, unlock it
 * and log in again.」)。码是对的、坏在钥匙串锁着,原话摆出来像是码填错了 ⇒ 换成一句人能照做的话;
 * 「重试」会先让系统弹解锁框(`claude/auth.ts` 的 `buildClaudeLoginCommand`)。
 */
const KEYCHAIN_LOCKED = /keychain is locked/i;

export type SignInLinkPhase = 'starting' | 'waiting' | 'verifying' | 'failed';

export type SignInCodeEntry = {
  /** CLI 正在要码(或人自己点开了)。 */
  open: boolean;
  /** 刚交的码没被接受、CLI 又要了一次。 */
  rejected: boolean;
  /** 收起时留一个「网页给了授权码?」的入口(回调登录,或人从浏览器回来了)。 */
  canReveal: boolean;
  /** CLI 要的是授权码还是 API key —— 只换说法,交上去的路是同一条。 */
  kind: 'code' | 'key';
  onReveal(): void;
  onSubmit(code: string): void;
};

export function useSignInBrowserLink(link: string | null, attempt: number) {
  const [failure, setFailure] = useState<{ link: string; attempt: number } | null>(null);
  const latestOpen = useRef(0);
  return {
    open: () => {
      if (!link) return;
      const request = ++latestOpen.current;
      setFailure(null);
      openExternalLinkInBrowser(link, () => {
        if (latestOpen.current === request) setFailure({ link, attempt });
      });
    },
    failed: failure?.link === link && failure.attempt === attempt,
  };
}

function BrowserOpenNotice({ failed }: { failed: boolean }) {
  const { translate } = useSessionMessages();
  return failed && <p className="text-sm text-foreground-destructive" role="alert">{translate('agentsPage.signInBrowserUnavailable')}</p>;
}

export function SignInLinkBody({
  phase,
  link,
  userCode,
  codeEntry,
  failure,
  browserOpenFailed,
}: {
  phase: SignInLinkPhase;
  link: string | null;
  userCode: string | null;
  codeEntry: SignInCodeEntry | null;
  failure: string | null;
  browserOpenFailed?: boolean;
}) {
  const { translate } = useSessionMessages();
  // 要的是 API Key:网页那头不会自己回来,只有粘进来这一条路,不摆「正在等待授权」。
  const wantsKey = codeEntry?.open === true && codeEntry.kind === 'key';

  if (phase === 'failed') {
    return (
      <div className="grid gap-2" data-testid="agent-sign-in-failed">
        <p className="text-sm text-foreground">{translate('agentsPage.signInNotFinished')}</p>
        {failure && KEYCHAIN_LOCKED.test(failure) ? (
          <p className="text-sm leading-6 text-foreground-destructive" role="alert" data-testid="agent-sign-in-keychain-locked">
            {translate('agentsPage.signInKeychainLocked')}
          </p>
        ) : failure ? (
          <p className="whitespace-pre-wrap font-mono text-xs leading-5 text-foreground-destructive [overflow-wrap:anywhere]" role="alert">
            {failure}
          </p>
        ) : null}
      </div>
    );
  }

  return (
    <div className="grid gap-3">
      {phase === 'starting' ? (
        <div className="flex items-center gap-2 text-sm text-foreground-muted" role="status" data-testid="agent-sign-in-starting">
          <LoadingIndicator size="inline" />
          {translate('agentsPage.signInOpening')}
        </div>
      ) : (
        <p className="text-sm leading-6 text-foreground-muted">
          {translate(wantsKey ? 'agentsPage.signInWaitingKey' : 'agentsPage.signInWaiting')}
        </p>
      )}
      <BrowserOpenNotice failed={!!link && browserOpenFailed === true} />
      {userCode ? (
        <div className="flex items-center justify-between rounded-lg border border-border bg-background-secondary px-3 py-2">
          <span className="text-xs text-foreground-muted">{translate('agentsPage.signInUserCode')}</span>
          <span className="font-mono text-base font-semibold tracking-widest text-foreground" data-testid="agent-sign-in-user-code">
            {userCode}
          </span>
        </div>
      ) : null}
      {codeEntry ? <CodeEntry entry={codeEntry} verifying={phase === 'verifying'} /> : null}
      <div className="flex items-center gap-3">
        {phase === 'verifying' ? (
          <span className="flex items-center gap-2 text-xs text-foreground-muted" role="status">
            <LoadingIndicator size="inline" />
            {translate('agentsPage.signInVerifying')}
          </span>
        ) : phase === 'waiting' && !wantsKey ? (
          <span className="flex items-center gap-2 text-xs text-foreground-muted" role="status" data-testid="agent-sign-in-waiting">
            <LoadingIndicator size="inline" />
            {translate('agentsPage.signInWaitingShort')}
          </span>
        ) : null}
        {link ? (
          <Button
            variant="link"
            size="xs"
            className="ml-auto h-auto p-0 text-xs"
            // 授权页要在别的设备上打开时用;复制成功的提示由 `copyExternalLink` 统一给。
            onClick={() => void copyExternalLink(link)}
            data-testid="agent-sign-in-copy-link"
          >
            <Copy className="mr-1 h-3 w-3" />
            {translate('agentsPage.signInCopyLink')}
          </Button>
        ) : null}
      </div>
    </div>
  );
}

type SubscriptionAuthMode = 'code' | 'device' | 'callback';

const authorizationCopy = {
  code: { waiting: 'customModels.authorization.waitingCode', hint: 'customModels.authorization.codeHint' },
  device: { waiting: 'customModels.authorization.waitingDevice', hint: 'customModels.authorization.deviceHint' },
  callback: { waiting: 'customModels.authorization.waitingCallback', hint: 'customModels.authorization.callbackHint' },
} as const;

function subscriptionAuthorizationCopy(phase: SignInLinkPhase, mode: SubscriptionAuthMode, codeEntry?: SignInCodeEntry | null, filled?: boolean) {
  const active = authorizationCopy[codeEntry?.open && codeEntry.kind === 'code' ? 'code' : mode];
  if (phase === 'waiting' && filled) return { status: 'customModels.authorization.codeFilled', hint: active.hint } as const;
  switch (phase) {
    case 'failed': return { status: 'agentsPage.signInNotFinished', hint: 'customModels.authorization.incomplete' } as const;
    case 'starting': return { status: 'customModels.authorization.preparing', hint: active.hint } as const;
    case 'verifying': return { status: 'agentsPage.signInVerifying', hint: active.hint } as const;
    case 'waiting': return { status: active.waiting, hint: active.hint } as const;
  }
}

const CODE_FORM = 'subscription-authorization-code-form';

export function SubscriptionAuthPanel({ phase, link, userCode, codeEntry, mode, onClose, onBack, onCancel, onRetry, browser, failure, notInstalled }: {
  phase: SignInLinkPhase;
  link?: string | null;
  userCode?: string | null;
  codeEntry?: SignInCodeEntry | null;
  mode: SubscriptionAuthMode;
  onClose: () => void;
  /** Back to choosing the account (the dialog's step one). */
  onBack?: () => void;
  onCancel: () => void;
  onRetry: () => void;
  browser?: ReturnType<typeof useSignInBrowserLink>;
  failure?: string | null;
  /** The program itself is missing: retrying gives no new link, and the failure already says what to do. */
  notInstalled?: boolean;
}) {
  const { translate } = useSessionMessages();
  const [copied, setCopied] = useState<string>();
  const [filled, setFilled] = useState(false);
  const [deviceCodeCopied, setDeviceCodeCopied] = useState<string>();
  const failed = phase === 'failed';
  const device = mode === 'device';
  const code = pageCode(device, failed, codeEntry, filled, phase);
  const { status, hint } = subscriptionAuthorizationCopy(phase, mode, codeEntry, code.filled);
  const linkCopied = copied !== undefined && copied === link;
  return <>
    <div className="gg-settings-surface gg-plan-authorization" data-testid="subscription-authorization">
      <div className="gg-plan-auth-header">
        <span><Link2 aria-hidden className="size-3.5" />{translate(device ? 'customModels.authorization.verificationLink' : 'customModels.authorization.link')}</span>
        <span className="gg-plan-auth-status" data-failed={failed || undefined} role={failed ? 'alert' : 'status'}>
          <StatusMark failed={failed} filled={code.filled} />{translate(status)}
        </span>
      </div>
      {failed && failure && <p className="gg-plan-auth-hint whitespace-pre-wrap [overflow-wrap:anywhere]">{failure}</p>}
      {!failed && <>
        <BrowserOpenNotice failed={browser?.failed === true} />
        {link && <p className="gg-settings-surface gg-plan-auth-url" title={link} data-testid="subscription-authorization-url">{link}</p>}
        {device && userCode && <div className="gg-settings-surface gg-plan-device-code">
          <span><span className="text-foreground-muted">{translate('agentsPage.signInUserCode')}</span>
            <strong className="font-mono text-base tracking-widest" data-testid="agent-sign-in-user-code">{userCode}</strong></span>
          <Button type="button" size="sm" variant="outline" data-testid="subscription-copy-device-code"
            onClick={async () => { if (await copyExternalLink(userCode)) setDeviceCodeCopied(userCode); }}>
            {translate(deviceCodeCopied === userCode ? 'customModels.authorization.copied' : 'customModels.authorization.copyDeviceCode')}
          </Button>
        </div>}
        <div className="gg-plan-auth-actions">
          <Button type="button" variant="outline" disabled={!link} data-testid="agent-sign-in-copy-link" onClick={async () => {
            if (link && await copyExternalLink(link)) setCopied(link);
          }}>
            {linkCopied ? <Check aria-hidden /> : <Copy aria-hidden />}
            {translate(linkCopied ? 'customModels.authorization.linkCopied' : 'agentsPage.signInCopyLink')}
          </Button>
          <Button type="button" variant={code.filled ? 'outline' : 'default'} disabled={!link} data-testid="agent-sign-in-open-page" onClick={browser?.open}>
            <ExternalLink aria-hidden />{translate('customModels.authorization.openBrowser')}
          </Button>
        </div>
        {!device && codeEntry && <CodeEntry entry={codeEntry} verifying={phase === 'verifying'} inline onFilled={setFilled} />}
      </>}
      {code.hint && !notInstalled && <p className="gg-plan-auth-hint">{translate(hint)}</p>}
    </div>
    <SubscriptionAuthFooter failed={failed} continuable={code.continuable}
      onClose={onClose} onBack={onBack} onCancel={onCancel} onRetry={onRetry} />
  </>;
}

/**
 * The code the page gave is entered here and sent with the footer's Continue (the two-step design, step two): then the
 * hint steps aside, and the status says once a code is entered.
 */
function pageCode(device: boolean, failed: boolean, codeEntry: SignInCodeEntry | null | undefined, filled: boolean, phase: SignInLinkPhase) {
  const open = !device && codeEntry?.open === true;
  return { filled: open && filled, hint: !open || failed, continuable: open ? filled && phase !== 'verifying' : null };
}

/**
 * Busy while the page's answer is awaited; a code entered waits on the person's Continue, not on the program: a still
 * check, and the open-page button steps back so the dark one is Continue alone.
 */
function StatusMark({ failed, filled }: { failed: boolean; filled: boolean }) {
  if (failed) return null;
  return filled ? <Check aria-hidden className="size-3.5" data-testid="subscription-code-filled" /> : <LoadingIndicator size="inline" />;
}

/** `continuable`: the page's code is asked for here (null: it is not), and whether one is entered to send. */
function SubscriptionAuthFooter({ failed, continuable, onClose, onBack, onCancel, onRetry }: {
  failed: boolean; continuable: boolean | null; onClose: () => void; onBack?: () => void; onCancel: () => void; onRetry: () => void;
}) {
  const { translate } = useSessionMessages();
  if (failed) return <div className="gg-plan-auth-footer">
    <span>{translate('customModels.authorization.keepOnlyCompleted')}</span>
    <Button type="button" variant="outline" onClick={onClose}>{translate('common.close')}</Button>
    <Button type="button" onClick={onRetry}>{translate('agentsPage.signInRetry')}</Button>
  </div>;
  return <div className="gg-plan-auth-footer">
    {onBack && <Button type="button" variant="ghost" className="mr-auto" onClick={onBack} data-testid="subscription-plan-back">
      <ChevronLeft aria-hidden />{translate('common.back')}
    </Button>}
    <Button type="button" variant="outline" onClick={onCancel}>{translate('common.cancel')}</Button>
    {continuable !== null && <Button type="submit" form={CODE_FORM} disabled={!continuable} data-testid="subscription-plan-continue">
      {translate('agentsPage.signInCodeSubmit')}
    </Button>}
  </div>;
}

function CodeEntry({ entry, verifying, inline, onFilled }: { entry: SignInCodeEntry; verifying: boolean; inline?: boolean; onFilled?: (filled: boolean) => void }) {
  const { translate } = useSessionMessages();
  const inputRef = useRef<HTMLInputElement>(null);
  if (!entry.open) {
    if (!entry.canReveal) return null;
    return (
      <Button variant="link" size="xs" className="h-auto justify-self-start p-0 text-xs" onClick={entry.onReveal}>
        {translate(inline ? 'customModels.authorization.revealCode' : 'agentsPage.signInCodeReveal')}
      </Button>
    );
  }
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    const value = ((form.elements.namedItem('code') as HTMLInputElement | null)?.value ?? '').trim();
    if (!value || verifying) return;
    entry.onSubmit(value);
    form.reset();
    onFilled?.(false);
  };
  // 授权码在浏览器那页里,复制过来就是一下「粘贴」;读不到剪贴板就把光标放进框里,让人自己贴。
  const paste = () => {
    navigator.clipboard.readText().then(
      (text) => {
        if (inputRef.current) inputRef.current.value = text.trim();
        onFilled?.(!!text.trim());
        inputRef.current?.focus();
      },
      (error: unknown) => {
        rendererLogger('settings/agent-sign-in').warn({ error }, 'clipboard read failed');
        inputRef.current?.focus();
      }
    );
  };
  return (
    <form id={inline ? CODE_FORM : undefined} className={inline ? 'gg-plan-auth-code' : 'grid gap-2'} onSubmit={submit} data-testid="agent-sign-in-code-form">
      {inline && <label className="gg-plan-auth-hint" htmlFor="subscription-authorization-code">{translate('agentsPage.signInCodeLabel')}</label>}
      <div className="flex items-center gap-2">
        <Input
          ref={inputRef}
          autoFocus={!inline}
          id={inline ? 'subscription-authorization-code' : undefined}
          name="code"
          autoComplete="off"
          type={entry.kind === 'key' ? 'password' : 'text'}
          placeholder={translate(entry.kind === 'key' ? 'agentsPage.signInKeyPlaceholder' : 'agentsPage.signInCodePlaceholder')}
          aria-label={translate(entry.kind === 'key' ? 'agentsPage.signInKeyLabel' : 'agentsPage.signInCodeLabel')}
          disabled={verifying}
          className="font-mono"
          data-testid="agent-sign-in-code-input"
          onInput={onFilled && ((event) => onFilled(!!event.currentTarget.value.trim()))}
        />
        <Button type="button" variant="outline" disabled={verifying} onClick={paste} data-testid="agent-sign-in-code-paste">
          {translate('agentsPage.signInCodePaste')}
        </Button>
        {!inline && <Button type="submit" variant="outline" disabled={verifying}>
          {translate('agentsPage.signInCodeSubmit')}
        </Button>}
      </div>
      {entry.rejected ? (
        <p className="text-xs text-foreground-destructive" role="alert">
          {translate('agentsPage.signInCodeRejected')}
        </p>
      ) : null}
    </form>
  );
}
