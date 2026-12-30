// Devin ACP Bridge の実装(プロキシの束と、認定・更新の処理)を ../DevinACPBridge から取り込み直す。
// 使い方: node scripts/sync-dab.mjs [DevinACPBridge のパス]。client/dab-ui.tsx はこのプラグイン側で直しているので対象外。
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(import.meta.url), '../..');
const from = resolve(process.argv[2] ?? join(root, '../DevinACPBridge'), 'plugin');
mkdirSync(join(root, 'server/dab'), { recursive: true });
for (const name of ['bundle.generated', 'materialize', 'status', 'cli', 'update', 'controller', 'revert']) {
  let text = readFileSync(join(from, `server/${name}.ts`), 'utf8').replaceAll("'../shared/dab.ts'", "'../../shared/dab.ts'");
  // server/dab/route.ts も同じ版の判定を使う
  if (name === 'cli') text = text.replace('const channelOf = (exe: string)', 'export const channelOf = (exe: string)').replace('export export', 'export');
  writeFileSync(join(root, `server/dab/${name}.ts`), text);
}
copyFileSync(join(from, 'shared/dab.ts'), join(root, 'shared/dab.ts'));
console.log('取り込みました。npm test を実行してください');
