import { useRpc, useSubscription, type PluginSidebarItemProps } from '@getpaseo/plugin/client';
import { SettingsAction, SettingsCard, SettingsSection, SidebarRow } from '@getpaseo/plugin/client/ui';
import { useState } from 'react';
import { quotaChanged, quotaText, refreshQuota, setQuotaEnabled, type Quota } from '../shared/quota.ts';

function useQuota() {
  const [quota, setQuota] = useState<Quota | null>(null);
  useSubscription(quotaChanged, {}, setQuota);
  return [quota, setQuota] as const;
}

/** Nothing until the user turns it on. */
export function QuotaSidebarItem(_: PluginSidebarItemProps) {
  const [quota, setQuota] = useQuota(); const read = useRpc(refreshQuota);
  if (!quota?.enabled) return null;
  return <SidebarRow icon="Gauge" label={quota.live ? `Devin 残量 ${quotaText(quota)}` : 'Devin 残量: 取得できません'} onPress={() => { void read({}).then(setQuota, () => {}); }} />;
}

export function QuotaSettings() {
  const [quota, setQuota] = useQuota(); const set = useRpc(setQuotaEnabled); const [busy, setBusy] = useState(false);
  const on = !!quota?.enabled;
  const hint = !on ? 'オンにすると、選択中の版のログインキーを Devin のサーバー(server.codeium.com)へ送って残量を尋ねます。非公開の API です'
    : quota!.live ? quotaText(quota!) : quota!.reason ?? '取得できません';
  return (
    <SettingsSection title="残量">
      <SettingsCard>
        <SettingsAction label="残量の表示" hint={hint} actionLabel={on ? 'オフにする' : 'オンにする'} disabled={busy || !quota}
          onPress={() => { setBusy(true); void set({ enabled: !on }).then(setQuota, () => {}).finally(() => setBusy(false)); }} />
      </SettingsCard>
    </SettingsSection>
  );
}
