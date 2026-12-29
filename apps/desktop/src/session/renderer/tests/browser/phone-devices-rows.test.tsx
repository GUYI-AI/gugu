import { afterEach, beforeEach, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import { createReactHarness, renderWithAppProviders, device } from '../../../../../../../tests/support/testHarness';
import { until } from '../../../../../../../tests/support/awaitCondition';
import { DevicesSection } from '@/components/settings/DevicesSection';
import { DeviceFileUploadControl } from '@/components/settings/FileStorageSection';
import { SettingsGroup, SettingsPage } from '@/components/settings/SettingsPrimitives';
import { Pane, PaneHeader } from '@/components/ui/Pane';
import { DevicesContext } from '@/store/devicesContext';
import { i18n, setLocalePreference } from '@/i18n';
import '@/i18n/registerSettingsCatalog';
import '@/styles/tokens.css';
import '@renderer/index.css';
import '@/mobile/phone-shell.css';

// Settings → Devices on a phone: an offline machine's row says "Last online 1 hour ago", and its name is still whole.
const devices = [
  device('d-studio', [], { label: 'Studio', platform: 'linux' }),
  device('d-air', [], { label: 'MacBook Air (90)', platform: 'darwin', is_online: false, status: 'offline', last_seen_at: new Date(Date.now() - 3_900_000).toISOString() }),
];
const devicesStore = { devices, loading: false, error: null, refresh: async () => {}, rename: async () => {}, remove: async () => {}, listBoundAgents: async () => [] };

let harness: ReturnType<typeof createReactHarness>;
beforeEach(() => { harness = createReactHarness(); });
afterEach(() => harness.cleanup());

it('at 360px in English an offline machine keeps its whole name, and the rows start at the page edge', async () => {
  await page.viewport(360, 844);
  setLocalePreference('en-US'); await i18n.changeLanguage('en-US');
  harness.container.style.cssText = 'display:flex;width:360px;height:844px;';
  harness.container.toggleAttribute('data-phone-shell', true);
  await renderWithAppProviders(harness, <DevicesContext.Provider value={devicesStore}>
    <Pane paneRole="detail" mobile className="gg-settings-detail">
      <PaneHeader mobile title="Devices" />
      <div className="gg-settings-body"><DevicesSection onUpgrade={() => {}} /></div>
    </Pane>
  </DevicesContext.Provider>, { auth: { id: 'phone-devices-rows', nickname: 'tester' }, contacts: {} });
  await until('the list renders', () => harness.container.querySelector('[data-device-id="d-air"] .gg-device-identity strong') !== null);
  const row = harness.container.querySelector<HTMLElement>('[data-device-id="d-air"]')!;
  expect(row.textContent).toContain('Last online 1 hour ago');
  const name = row.querySelector<HTMLElement>('.gg-device-identity strong')!;
  expect(name.scrollWidth).toBeLessThanOrEqual(name.clientWidth);
  const body = harness.container.querySelector<HTMLElement>('.gg-settings-body')!;
  const edge = body.getBoundingClientRect().left + parseFloat(getComputedStyle(body).paddingLeft);
  // The status dot leads the first line. The platform icon comes after it.
  const dot = row.querySelector('.gg-recovery-status i')!.getBoundingClientRect();
  expect(dot.left).toBeCloseTo(edge, 0);
  expect(row.querySelector('.gg-device-summary svg')!.getBoundingClientRect().left).toBeGreaterThanOrEqual(dot.right);
  expect(row.querySelector('.gg-device-identity small')!.getBoundingClientRect().left).toBeCloseTo(edge, 0);
});

// A device's page on a phone: "Files sent from aibox" and its hint keep the row's width, with the choice under them when
// it does not fit beside; in Chinese it fits, and stays beside.
it.each([['en-US', 'below'], ['zh-CN', 'beside']] as const)('at 360px in %s the choice for a device\'s files sits %s its description', async (lang, where) => {
  await page.viewport(360, 844);
  setLocalePreference(lang); await i18n.changeLanguage(lang);
  harness.container.style.cssText = 'display:flex;width:360px;height:844px;';
  harness.container.toggleAttribute('data-phone-shell', true);
  await renderWithAppProviders(harness, <Pane paneRole="detail" mobile className="gg-settings-detail">
    <PaneHeader mobile title="Devices" />
    <div className="gg-settings-body"><SettingsPage><SettingsGroup>
      <DeviceFileUploadControl id="device-file-mode" name="aibox" uploads mobile onChange={() => {}} />
    </SettingsGroup></SettingsPage></div>
  </Pane>, { auth: { id: 'phone-devices-rows', nickname: 'tester' }, contacts: {} });
  const row = harness.container.querySelector<HTMLElement>('.gg-settings-row')!;
  const box = (selector: string) => row.querySelector(selector)!.getBoundingClientRect();
  const [description, control] = [box('.gg-settings-row-description'), box('.gg-settings-row-control')];
  if (where === 'below') {
    expect(control.top).toBeGreaterThanOrEqual(description.bottom);
    expect(description.right).toBeCloseTo(row.getBoundingClientRect().right, 0);
  } else {
    expect(control.top).toBeLessThan(description.bottom);
    expect(control.left).toBeGreaterThanOrEqual(description.right);
    expect(description.width).toBeGreaterThanOrEqual(160);
  }
});
