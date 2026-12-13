// repost-markup.test.mjs — 转载许可链接只输出一个 class 属性
// 用法：pnpm test:behavior

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const repostPath = new URL('../../src/features/posts/components/Repost.astro', import.meta.url);
const repostSource = readFileSync(repostPath, 'utf8');

test('转载许可链接只有一个 class 属性并保留悬停样式', () => {
  const licenseAnchor = repostSource.match(/<a\s+href=\{license\.url\}[\s\S]*?>/);

  assert.ok(licenseAnchor, '应找到许可协议链接');
  assert.equal([...licenseAnchor[0].matchAll(/\bclass=/g)].length, 1);
  assert.match(
    licenseAnchor[0],
    /class="repost-meta-value repost-license link-plain hover-brighten"/,
  );
});
