import type { PluginClientContext } from '@getpaseo/plugin/client';
import { DevinModelPickerItem } from './client/model-picker.tsx';
import { DevinCliSettings } from './client/settings.tsx';

export default function contribute(client: PluginClientContext) {
  client.addSettingsScreen({ id: 'cli', title: 'Devin CLI', icon: 'Terminal', Component: DevinCliSettings });
  client.addScreen({ id: 'cli', title: 'Devin CLI', Component: DevinCliSettings });
  client.addCommandCenterItem({ id: 'open', title: 'Devin CLI の管理', icon: 'Terminal', context: 'global', onSelect({ openScreen }) { openScreen({ screenId: 'cli' }); } });
  client.addComposerItem({ id: 'model-picker', Component: DevinModelPickerItem });
  return () => {};
}
