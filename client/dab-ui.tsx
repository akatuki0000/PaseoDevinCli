import { useRpc, type PluginSidebarItemProps, type PluginSurfaceProps } from '@getpaseo/plugin/client';
import { SidebarRow } from '@getpaseo/plugin/client/ui';
import { useMutation, useQuery } from '@tanstack/react-query';
import { ScrollView, Text, View } from 'react-native';
import { Badge, Button, Card, Heading, Line, Notice, type Tone } from './ui-parts.tsx';
import { setChannelRpc, statusRpc, updateRpc, type DabStatus } from '../shared/dab.ts';

const LABEL = { ok: '正常', expiring: '期限が近い', update_required: '更新が必要', not_configured: '未設定', broken: '確認できない' } as const;
const STATE: Record<keyof typeof LABEL, { tone: Tone; icon: string }> = {
  ok: { tone: 'success', icon: 'CircleCheck' }, expiring: { tone: 'warning', icon: 'Clock' }, update_required: { tone: 'warning', icon: 'CircleArrowUp' },
  not_configured: { tone: 'muted', icon: 'CircleDashed' }, broken: { tone: 'danger', icon: 'CircleX' },
};
function useDabStatus() {
  const fetchStatus = useRpc(statusRpc);
  return useQuery({ queryKey: ['devin-cli', 'dab-status'], queryFn: () => fetchStatus({}), refetchInterval: (q) => ((q.state.data as DabStatus | undefined)?.running ? 2000 : 60000) });
}
/** Stays in the sidebar for as long as something needs attention; renders nothing otherwise. */
export function DabSidebarItem({ openScreen, currentScreen }: PluginSidebarItemProps) {
  const { data } = useDabStatus();
  if (!data || data.targets.every((t) => t.state === 'ok' || t.state === 'not_configured')) return null;
  const label = data.running ? 'DAB: 実行中' : data.targets.some((t) => t.state === 'not_configured') ? 'DAB: 未設定' : data.targets.some((t) => t.state === 'update_required' || t.state === 'broken') ? 'DAB: 要更新' : 'DAB: 期限が近い';
  return <SidebarRow icon="TriangleAlert" label={label} active={currentScreen?.screenId === 'dab'} onPress={() => openScreen({ screenId: 'dab' })} />;
}

export function DabScreen({ theme, layout }: PluginSurfaceProps) {
  const query = useDabStatus();
  const startUpdate = useRpc(updateRpc);
  const update = useMutation({ mutationFn: () => startUpdate({}), onSettled: () => { void query.refetch(); } });
  const setChannel = useRpc(setChannelRpc);
  const choose = useMutation({ mutationFn: (channel: DabStatus['cli']['choice']) => setChannel({ channel }), onSettled: () => { void query.refetch(); } });
  const data = query.data;
  const busy = !!data?.running || update.isPending || choose.isPending;
  const setup = !!data?.targets.some((t) => t.state === 'not_configured');
  const muted = { color: theme.colors.foregroundMuted, fontSize: theme.fontSize?.sm ?? 12 };
  const channel = data?.cli.channel === 'next' ? 'NEXT' : '無印';
  return (
    <ScrollView style={{ flex: 1, backgroundColor: theme.colors.surface0 }} contentContainerStyle={{ padding: layout.compact ? 16 : 24, gap: 12 }}>
      <Heading theme={theme} icon="RefreshCw" title="役割指示の配送" detail="profile の役割指示を Devin へ届けます" />
      {query.error ? <Notice theme={theme} tone="danger" text={'状態を取得できません: ' + String((query.error as Error).message)} /> : null}
      {data?.targets.map((t) => (
        <Card key={t.id} theme={theme} icon="Bot" tone={STATE[t.state].tone} title={t.id}
          badges={<Badge theme={theme} {...STATE[t.state]} label={LABEL[t.state]} />}
          detail={t.detail + (t.expiresAt ? `（期限 ${new Date(t.expiresAt).toLocaleDateString()}）` : '')} />
      ))}
      {data ? (
        <Card theme={theme} icon="Terminal" title="使う Devin CLI" badges={data.cli.exe ? <Badge theme={theme} tone="accent" label={channel} /> : <Badge theme={theme} tone="danger" icon="CircleX" label={channel + ' 未導入'} />}>
          <Line>
            {([[null, '共通の設定に従う'], ['next', 'NEXT'], ['stable', '無印']] as const).map(([value, label]) => (
              <Button key={label} theme={theme} label={label} active={data.cli.choice === value} icon={data.cli.choice === value ? 'Check' : undefined} disabled={busy} onPress={() => choose.mutate(value)} />
            ))}
          </Line>
          <Text style={muted}>{data.cli.exe ? data.cli.exe : `${channel} の Devin CLI がありません。設定 > プラグイン > Devin CLI から取得してください`}</Text>
          <Text style={muted}>NEXT と無印では会話の保存先が別です。変更は、下の更新に合格した後に反映されます。</Text>
          {choose.error ? <Notice theme={theme} tone="danger" text={String((choose.error as Error).message)} /> : null}
        </Card>
      ) : null}
      {setup ? <Notice theme={theme} tone="warning" text="セットアップは、インストール済みの Devin CLI を探して dab.json を作り、profile の役割指示を各 session の最初の依頼文に入れる方式を有効にします（system-level ではありません）。同じことをする別の plugin がある場合は、二重に入るので実行しないでください。" /> : null}
      <Notice theme={theme} tone="accent" text="実行すると、devin.exe の署名を確認してから、provider ごとに 3 turn のモデル呼び出しで役割が届くかを試します。合格した場合だけ設定を書き換えます。" />
      <Line>
        <Button theme={theme} variant="primary" icon="Play" disabled={busy} label={busy ? '実行中…' : setup ? 'セットアップを実行' : '更新を実行'} onPress={() => update.mutate()} />
      </Line>
      {data?.log.map((line, i) => <Text key={i} style={muted}>{line}</Text>)}
    </ScrollView>
  );
}
