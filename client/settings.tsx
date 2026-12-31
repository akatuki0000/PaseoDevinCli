import { useRpc, type PluginSurfaceProps } from '@getpaseo/plugin/client';
import { ExternalLink, ScrollView, SettingsAction, SettingsCard, SettingsRow, SettingsSection, SettingsSelect } from '@getpaseo/plugin/client/ui';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Text } from 'react-native';
import { QuotaSettings } from './quota.tsx';
import { RuntimeSettingsSection } from './runtime.tsx';
import { Badge, Heading, Notice } from './ui-parts.tsx';
import { cancelRpc, CHANNEL_LABEL, installRpc, loginRpc, rollbackRpc, setChannelRpc, statusRpc, type ChannelId, type CliStatus } from '../shared/contract.ts';

const AUTH = { logged_in: 'ログイン済み', logged_out: '未ログイン', unknown: '確認できません' } as const;
const RUNNING = { install: '取得中', rollback: '切り替え中', login: 'ログイン待ち' } as const;
const OPTIONS = (Object.keys(CHANNEL_LABEL) as ChannelId[]).map((value) => ({ value, label: CHANNEL_LABEL[value] }));

export function DevinCliSettings({ theme, layout }: PluginSurfaceProps) {
  const getStatus = useRpc(statusRpc); const setChannel = useRpc(setChannelRpc);
  const install = useRpc(installRpc); const rollback = useRpc(rollbackRpc); const login = useRpc(loginRpc); const cancel = useRpc(cancelRpc);
  const query = useQuery({ queryKey: ['devin-cli', 'status'], queryFn: () => getStatus({}), refetchInterval: (q) => ((q.state.data as CliStatus | undefined)?.operation.running ? 1000 : 60_000) });
  const action = useMutation({ mutationFn: async (work: () => Promise<unknown>) => { await work(); }, onSettled: () => query.refetch() });
  const s = query.data; const muted = { color: theme.colors.foregroundMuted, fontSize: theme.fontSize?.sm ?? 12 };
  const error = action.error ?? query.error; const op = s?.operation; const busy = !!op?.running || action.isPending;
  if (!s || !op) return <Text style={{ ...muted, padding: layout.compact ? 16 : 24 }}>{error ? `状態を取得できません: ${error.message}` : '確認しています…'}</Text>;
  const updateHint = s.problem ?? (s.updateAvailable ? `${s.latest} を利用できます` : s.skipped && s.skipped === s.latest ? `${s.skipped} から戻したため、次の版まで更新しません` : '最新です');
  return (
    <ScrollView style={{ flex: 1, backgroundColor: theme.colors.surface0 }} contentContainerStyle={{ padding: layout.compact ? 16 : 24, gap: 16 }}>
      <Heading theme={theme} icon="Terminal" title="Devin CLI" detail={CHANNEL_LABEL[s.channel] + (s.active ? ' · ' + s.active : '')}>
        {!s.active ? <Badge theme={theme} tone="muted" icon="CircleDashed" label="未導入" />
          : <Badge theme={theme} tone={s.auth === 'logged_in' ? 'success' : s.auth === 'logged_out' ? 'warning' : 'muted'} icon={s.auth === 'logged_in' ? 'CircleCheck' : 'CircleAlert'} label={AUTH[s.auth]} />}
        {s.problem ? <Badge theme={theme} tone="danger" icon="CircleX" label="要確認" />
          : s.updateAvailable ? <Badge theme={theme} tone="warning" icon="CircleArrowUp" label={'更新あり ' + s.latest} />
          : s.active ? <Badge theme={theme} tone="success" icon="CircleCheck" label="最新" /> : null}
      </Heading>
      <SettingsSection title="版と認証">
        <SettingsCard>
          <SettingsSelect label="版" hint="認証と会話は NEXT と無印で別々に保存されます" value={s.channel} options={OPTIONS} disabled={busy} onValueChange={(channel) => action.mutate(() => setChannel({ channel }))} />
          <SettingsRow label="使用中" hint={s.root}><Text style={muted}>{s.active ?? '未導入'}</Text></SettingsRow>
          {s.active && !s.updateAvailable
            ? <SettingsAction label="更新" hint={updateHint} actionLabel="確認" disabled={busy} onPress={() => action.mutate(() => getStatus({ refresh: true }))} />
            : <SettingsAction label={s.active ? '更新' : '取得'} hint={updateHint} actionLabel={s.active ? '更新する' : 'CLI を取得'} disabled={busy || !s.latest} onPress={() => action.mutate(() => install({}))} />}
          {s.previous ? <SettingsAction label={`直前の版(${s.previous.version})`} hint={s.previous.rollback.detail} actionLabel="切り替える" disabled={busy || s.previous.rollback.state !== 'ok'} onPress={() => action.mutate(() => rollback({}))} /> : null}
          {s.active ? <SettingsAction label="ログイン" hint={AUTH[s.auth]} actionLabel={s.auth === 'logged_in' ? '再ログイン' : 'ログイン'} disabled={busy} onPress={() => action.mutate(() => login({}))} /> : null}
        </SettingsCard>
      </SettingsSection>
      <RuntimeSettingsSection />
      <QuotaSettings />
      {op.running ? <SettingsCard><SettingsAction label={RUNNING[op.running]} hint={op.progress ?? undefined} actionLabel="中止" onPress={() => { void cancel({}); }} /></SettingsCard> : null}
      {op.loginUrl ? <ExternalLink href={op.loginUrl}>ブラウザーが開かない場合はこちら</ExternalLink> : null}
      {error ? <Notice theme={theme} tone="danger" text={error.message} /> : null}
      {op.log.map((line, i) => <Text key={i} style={muted}>{line}</Text>)}
    </ScrollView>
  );
}
