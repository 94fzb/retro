# NES 高清图块

公共 Runtime 在 Worker 内运行 6502、PPU、APU 和卡带映射器。硬件模块基于 Apache-2.0 的 JSNES 2.1.0，来源和改动见[第三方说明](../src/vendor/README.md)。运行时不再依赖 npm 的 JSNES 整包。

## 宿主接入

```ts
import {NesAudio, NesCore, RemoteHdImagePack, sha256Hex} from 'retro-software-runtime';

const id = await sha256Hex(bytes);
const audio = new NesAudio(showAudioStatus);
const core = new NesCore(onMessage, audio);
const imagePack = new RemoteHdImagePack(id, new URL('hd-library/', document.baseURI));
await core.load(bytes, {
  width: 256, height: 240, battery,
  display: {canvas, imagePack, imageMode: 'hd', onStatus: showArtStatus}
});
core.setImageMode('original');
core.setImageMode('hd');
```

每个 ROM 创建一个独立的包对象，交给 Runtime 管理和释放。关闭会话时调用 `core.dispose()` 和 `audio.dispose()`。宿主沿用既有音频解锁、按键、快进和存档 API。使用 `display` 后，宿主无需把回调里的原始像素再画一次。未传 `display` 的宿主仍收到原来的 256×240 RGBA 帧。

插件复用 `/attached/retro-hd/v1/<ROM SHA-256>.bin` 及中转、校验、缓存。Playground 默认从 `hd-library/` 加载。选择「高清素材优先」后异步下载，未匹配的部分保持原生像素。NES 下共享的 xBR 偏好显示原图，不会改写其他平台的选择。

## 图块匹配

PPU 在每条扫描线上取得实际使用的背景和精灵图案。匹配使用翻转前的 8×8 RGBA8 颜色值，逐行排列，共 256 字节。调色板索引 0 对应四个零字节，其余像素为显示色和 255 的 alpha。使用的是展开后的颜色，不能直接哈希 CHR 字节或 PNG 文件。比如同一图案换色后，只有实际用到的颜色变化才会产生新标识。

离线工具可在 Runtime 源码目录这样采集本地测试卡。回调收到的可能包含被遮挡的图案，示例仅覆盖开机 120 帧。

```ts
import {NesMachine} from './src/core/nes/machine';
import {NesTileTrace} from './src/core/nes/tiles';

const machine = new NesMachine(romBytes);
const tiles = new Map<string, Uint8Array>();
const trace = new NesTileTrace([], (key, rgba) => tiles.set(key, rgba));
for (let i = 0; i < 120; i++) machine.step(trace);
```

沿用 RHDPAK1 容器和原有 PNG 打包工具。在 manifest 中设置原始卡带的 `gameSha256` 和 2、3 或 4 的 `factor`。有两种录入方式。

- 单块使用 `sourceEncoding: "rgba8"`，原始宽高都是 8，`region` 为 `[0,0,8,8]`。`sourceSha256` 是上述 256 字节的 SHA-256，背景和精灵均可命中。
- 图集使用 `atlas: true` 和 `sourceEncoding: "rgba8"`，原始宽高均为 8 的倍数，`region` 覆盖原图。`sourceSha256` 为整张原始 RGBA8 图集的 SHA-256。`nesTiles` 按从左到右、从上到下排列，每格一个 `b:<图块 SHA-256>`（背景）、`s:<图块 SHA-256>`（精灵）或 `null`（留空）。同层标识全包唯一，分层匹配优先于单块。例见插件的 `test/nes-hd-fixture.ts`。

成品 PNG 宽高等于原图宽高乘以倍率。图集可以减少条目数，仍受 512 个条目、256 KiB 索引、整包 32 MiB、解码 64 MiB 和单 PNG 2 MiB 限制。不同平台的同名游戏需要单独建立对应关系。

## 可见范围与存档

精灵按原机顺序参与前后景合成，8×16 精灵分成上下两块，水平和垂直翻转同时作用于高清子像素。只有原机可见的非透明像素才允许换图。高清图的透明部分保留原色，半透明部分与原色混合。新轮廓不能超出原始遮罩。每帧使用的映射表仅在有匹配时发送给 Canvas，快进跳过中间帧的匹配。

贴图、映射表和缓存都不进即时存档。`jsnes-2.1.0` 继续用作已有存档的格式标识。暂停时读档先显示存档内的原始帧，继续运行后再用新帧的图块信息恢复高清，不会为显示而额外推进游戏。

## 回归验证

在 Runtime 目录运行 `node --import tsx --test test/nes*.test.ts`。在插件前端构建后运行 `npm run check:nes-browser`，使用原创棋盘诊断卡检查高清子像素、透明孔、裁边、模式切换和缺包回退。
