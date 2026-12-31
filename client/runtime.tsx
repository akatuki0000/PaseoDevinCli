import { useRpc } from '@getpaseo/plugin/client';
import { SettingsAction, SettingsCard, SettingsSection, SettingsSelect } from '@getpaseo/plugin/client/ui';
import { useMutation, useQuery } from '@tanstack/react-query';
import { getRuntimeRpc, RELEASE_CHOICES, setRuntimeRpc, type RuntimeSettings } from '../shared/runtime.ts';

const OPTIONS = RELEASE_CHOICES.map((m) => ({ value: String(m), label: m ? `${m} 分` : '解放しない' }));

export function RuntimeSettingsSection() {
  const get = useRpc(getRuntimeRpc); const set = useRpc(setRuntimeRpc);
  const query = useQuery({ queryKey: ['devin-cli', 'runtime'], queryFn: () => get({}) });
  const save = useMutation({ mutationFn: (change: Partial<RuntimeSettings>) => set(change), onSettled: () => { void query.refetch(); } });
  const s = query.data; const busy = !s || save.isPending;
  return (
    <SettingsSection title="プロセスと認定">
      <SettingsCard>
        <SettingsSelect label="アイドル中の解放" hint="指定した時間、何も実行していない会話の Devin プロセスを終了します。次の送信で開き直します" value={String(s?.releaseIdleMinutes ?? 0)} options={OPTIONS} disabled={busy} onValueChange={(v) => save.mutate({ releaseIdleMinutes: Number(v) })} />
        <SettingsAction label="自動再認定" hint={s?.autoRecertify ? 'Devin が変わると自動で再認定します(モデル呼び出しを使います)' : '役割指示の配送は、手動で再認定します'} actionLabel={s?.autoRecertify ? 'オフにする' : 'オンにする'} disabled={busy} onPress={() => save.mutate({ autoRecertify: !s!.autoRecertify })} />
      </SettingsCard>
    </SettingsSection>
  );
}
