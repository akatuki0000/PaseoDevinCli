import type { PluginClientContext } from '@getpaseo/plugin/client';
import { DabScreen, DabSidebarItem } from './client/dab-ui.tsx';
import { DevinModelPickerItem } from './client/model-picker.tsx';
import { QuotaSidebarItem } from './client/quota.tsx';
import { DevinCliSettings } from './client/settings.tsx';

export default function contribute(client: PluginClientContext) {
  client.addSettingsScreen({ id: 'cli', title: 'Devin CLI', icon: 'Terminal', Component: DevinCliSettings });
  client.addScreen({ id: 'cli', title: 'Devin CLI', Component: DevinCliSettings });
  client.addCommandCenterItem({ id: 'open', title: 'Devin CLI の管理', icon: 'Terminal', context: 'global', onSelect({ openScreen }) { openScreen({ screenId: 'cli' }); } });
  client.addComposerItem({ id: 'model-picker', Component: DevinModelPickerItem });
  // Instruction delivery (Devin ACP Bridge). The sidebar row appears only while something needs attention.
  client.addSidebarFooterItem({ id: 'quota', title: 'Devin 残量', Component: QuotaSidebarItem });
  client.addScreen({ id: 'dab', title: '役割指示の配送', Component: DabScreen });
  client.addSettingsScreen({ id: 'dab-settings', title: '役割指示の配送', icon: 'RefreshCw', Component: DabScreen });
  client.addSidebarFooterItem({ id: 'dab-update', title: '役割指示の配送', Component: DabSidebarItem });
  client.addCommandCenterItem({ id: 'dab-open', title: '役割指示の配送の状態と更新', icon: 'RefreshCw', context: 'global', onSelect({ openScreen }) { openScreen({ screenId: 'dab' }); } });
  return () => {};
}
