import { Unknown } from '@/components/ui/Unknown';
import { replica, useReplica } from '@/lib/replica';
import { useTranslation } from 'react-i18next';
import { publicAssetPath } from '@gugu/core/shared/ui/publicAssets';
import { ArrowUpRight } from '@/lib/icons';
import { useAuth } from '@/store/auth';
import { formatCredits, quotaWindowViews, refreshSpendingPower, useSpendingPower } from '@/lib/billing';
import { compareCreditAmounts } from '@gugu/core/billing/creditAmount';
import { creditRatio } from '@/lib/billing/creditGeometry';
import { platform } from '@/platform';
import { billingPanelAvailable, canPurchaseHere, GUGU_BILLING_URL } from '@/lib/appLinks';
import { openPurchase } from '@/lib/billing/openPurchase';
import { useAccountCanPurchase } from '@/lib/billing/purchaseFact';
import { openDashboard } from '@/lib/session/openDashboard';
import { useSessionMessages, type SessionTranslate } from '@renderer/localization/use-session-messages';
import { Button } from '@/components/ui/Button';
import type { ReactNode } from 'react';
import { ResourceUsage } from '@/components/usage/ResourceUsage';
import { SettingsGroup, SettingsNote, SettingsRow } from '@/components/settings/SettingsPrimitives';
import './subscriptions.css';
import { messageForUser } from '@/lib/userFacingError';
import { OnComputer, OnPhone, ReadFailed } from '@/components/ui/ReadFailed';

const APP_ICON_URL = publicAssetPath('/assets/app/gugu-icon-small.png');

/** Whether this device already used its free credits for this account (desktop host and Android). */
const deviceFreeCredits = replica({
  name: 'deviceFreeCreditsStatus',
  scope: 'account',
  networkMode: 'always',
  read: async () => (await platform.readDeviceFreeCreditsStatus?.()) ?? null,
  persist: { maxBytes: 256, maxEntries: 1 },
});

function subscriptionIdentity(
  signedIn: boolean, accountError: string | null | undefined, unknown: boolean,
  plan: ReturnType<typeof useSpendingPower>['membership'], date: (value: Date) => string, translate: SessionTranslate,
): ReactNode {
  return !signedIn
    ? translate('subscriptions.gugu.signIn')
    : accountError
      // A phone says nothing here: the retry stands where the credits would (below).
      ? <OnComputer><ReadFailed kind="item" message={accountError} onRetry={refreshSpendingPower} /></OnComputer>
      : unknown
        ? <Unknown className="w-32" />
        : plan
          ? plan.expiresAt
            ? translate('subscriptions.gugu.expires', { date: date(plan.expiresAt) })
            : translate('subscriptions.gugu.noExpiry')
          : translate('subscriptions.payer.unknown');
}

function renderSubscriptionPeriod(
  period: ReturnType<typeof quotaWindowViews>['period'] | null, unknown: boolean,
  amount: (value: string | null) => ReactNode, date: (value: Date) => string, translate: SessionTranslate,
) {
  return (
    <SettingsRow title={translate('subscriptions.gugu.period')} data-testid="subscription-period"
      description={period ? <>
        <span className="subscription-meter" role="meter" aria-label={translate('subscriptions.gugu.period')}
          aria-valuemin={0} aria-valuemax={1} aria-valuenow={creditRatio(period.remaining, period.limit)}
          aria-valuetext={`${formatCredits(period.remaining)} / ${formatCredits(period.limit)}`}>
          <i style={{ width: `${creditRatio(period.remaining, period.limit) * 100}%` }} />
        </span>
        {translate('subscriptions.gugu.resets', { date: date(period.freesAt) })}
      </> : unknown ? <Unknown className="w-32" /> : undefined}
      control={<span className="subscription-figure"><span data-testid="subscription-period-credits">{amount(period && formatCredits(period.remaining))}</span>
        {period && <small> / {formatCredits(period.limit)}</small>}</span>} />
  );
}

function subscriptionFooter(
  deviceFull: boolean, plan: ReturnType<typeof useSpendingPower>['membership'], deviceFullMessage: () => string,
) {
  return deviceFull && plan?.tier === 'free' ? <SettingsNote>{deviceFullMessage()}</SettingsNote> : undefined;
}

function reservedCredits(power: ReturnType<typeof useSpendingPower>['power'], translate: SessionTranslate) {
  return power && compareCreditAmounts(power.held, 0) > 0
    ? translate('subscriptions.gugu.reserved', { credits: formatCredits(power.held) })
    : undefined;
}

function PlanAction({ free }: { free: boolean }) {
  const { translate } = useSessionMessages();
  return (
    <Button variant="secondary" size="sm" onClick={() => openPurchase({ tab: 'plans' })} data-testid="membership-plans">
      {translate(free ? 'subscriptions.gugu.join' : 'subscriptions.gugu.renew')}
    </Button>
  );
}

/** Buying credits in the app; bills and refunds stay records of the web panel. */
function PurchaseRow({ actions }: { actions?: ReactNode }) {
  const { translate } = useSessionMessages();
  return <SettingsRow
    title={billingPanelAvailable() ? <a className="gg-resource-action" href={GUGU_BILLING_URL} target="_blank" rel="noreferrer"
      onClick={(e) => { e.preventDefault(); openDashboard(); }} data-testid="membership-bills">
      {translate('subscriptions.gugu.bills')}<ArrowUpRight className="ml-1 inline size-3" />
    </a> : undefined}
    control={<>{actions}{canPurchaseHere() && <Button variant="secondary" size="sm" onClick={() => openPurchase({ tab: 'topup' })} data-testid="membership-buy-credits">
      {translate('subscriptions.gugu.buyCredits')}
    </Button>}</>} />;
}

function PlanSummary({ plan, identity, brief }: {
  plan: ReturnType<typeof useSpendingPower>['membership']; identity: ReactNode; brief: boolean;
}) {
  const { translate } = useSessionMessages();
  const badge = plan ? plan.tier[0].toUpperCase() + plan.tier.slice(1) : undefined;
  return (
    <SettingsGroup presentation="summary">
      <SettingsRow
        stack="wrap"
        leading={<img className="subscription-gugu-icon" src={APP_ICON_URL} alt="" width={24} height={24} />}
        title={<>{translate('subscriptions.gugu.name')}{badge && <span className="subscription-plan-badge">{badge}</span>}</>}
        description={brief ? identity : <>{identity} · {translate('subscriptions.gugu.shared')}</>}
        control={canPurchaseHere() ? <PlanAction free={plan?.tier === 'free'} /> : undefined}
      />
    </SettingsGroup>
  );
}

function CreditBalance({ error, value }: { error: string | null; value: ReactNode }) {
  return <span className="subscription-figure" data-testid="subscription-credits-balance">
    {error ? <><OnPhone><ReadFailed kind="item" message={error} onRetry={refreshSpendingPower} /></OnPhone><OnComputer>{value}</OnComputer></> : value}
  </span>;
}

/** Gugu membership: the plan on a summary surface, then its credits as rows. `actions` sit beside top-up (the Settings page's refresh). */
export function GuguSubscriptionRow({ actions, view = 'full' }: { actions?: ReactNode; view?: 'full' | 'summary' | 'usage' } = {}) {
  const { translate, locale } = useSessionMessages();
  const { t } = useTranslation('settings');
  const { user } = useAuth();
  const freeCredits = useReplica(deviceFreeCredits, user ? [] : null);
  useAccountCanPurchase();
  const deviceFull = freeCredits.state === 'value' && freeCredits.value === 'device_full';
  const { state, power, windows, membershipError, balanceError, windowsError, membership: plan } = useSpendingPower(user);
  const unknown = state === 'unknown';
  // 读到之前每个数位画同尺寸的占位;只有读到而这一项取不到时才写「—」。
  const amount = (value: string | null) => (unknown ? <Unknown className="w-12" /> : value ?? '—');
  const unread = membershipError || balanceError || windowsError;
  const accountError = unread ? messageForUser(unread) : null;
  const date = (value: Date) =>
    new Intl.DateTimeFormat(locale, { year: 'numeric', month: 'short', day: 'numeric' }).format(value);
  const period = windows ? quotaWindowViews(windows).period : null;
  const details = <>
    {renderSubscriptionPeriod(period, unknown, amount, date, translate)}
    <SettingsRow title={translate('subscriptions.gugu.wallet')} data-testid="subscription-wallet"
      control={<span className="subscription-figure" data-testid="subscription-wallet-credits">{amount(power && formatCredits(power.walletCredits))}</span>} />
  </>;
  if (view === 'usage') return <>
    <SettingsGroup>
      {accountError ? <ReadFailed kind="item" message={accountError} onRetry={refreshSpendingPower} /> : details}
    </SettingsGroup>
    <ResourceUsage overview />
  </>;
  const identity = subscriptionIdentity(!!user, accountError, unknown, plan, date, translate);
  return (
    <div className="contents" data-testid="subscription-row-gugu">
      <PlanSummary plan={plan} identity={identity} brief={!!accountError || view === 'summary'} />
      <SettingsGroup footer={subscriptionFooter(deviceFull, plan, () => t('usage.na.deviceFull'))}>
        <SettingsRow title={translate('subscriptions.gugu.available')}
          description={reservedCredits(power, translate)}
          control={<CreditBalance error={accountError} value={amount(power && formatCredits(power.spendable))} />} />
        {view === 'full' && details}
        {(canPurchaseHere() || actions) && <PurchaseRow actions={actions} />}
      </SettingsGroup>
      {view === 'full' && <ResourceUsage overview />}
    </div>
  );
}
