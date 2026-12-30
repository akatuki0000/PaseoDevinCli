# 第三者ソフトウェアの表示

## paseo-plugin-devin
- 取り込み元: https://github.com/edynasty/paseo-plugin-devin (コミット 506c793acf50fedde7a8ff7d1f38b7082c02f4e0、版 0.2.2)
- 使用箇所: `shared/catalog.ts`、`server/models.ts`、`server/cost.ts`、`server/fusion.ts`、`client/model-picker.tsx` と、その試験(`tests/models.test.ts`、`tests/cost.test.ts`、`tests/fusion.test.ts`)。いずれも変更あり。
- `server/usage.ts` は同プラグインの費用表示を参考に作り直したもの。

```text
MIT License

Copyright (c) 2026 edynasty

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## 同じ作者の別プロジェクトから移したコード(MIT)
- Devin ACP Bridge (https://github.com/akatuki0000/DevinACPBridge): `server/dab/`、`shared/dab.ts`、`client/dab-ui.tsx` と `tests/bridge-*.test.ts`、`tests/mock-agent.mjs`。取り込み直しは `scripts/sync-dab.mjs`。
- paseo-sidebar-enhanced: `server/quota/`、`shared/quota.ts`。
