# NES 即时存档

一张卡带按 ROM 内容的 SHA-256 区分，改文件名不会切换进度。宿主从 `retro-software-runtime` 导入 `NES_SAVE_SLOTS`、`saveNesState`、`loadNesState` 和 `sha256Hex`。槽位可选 1、2、3，省略时使用 1。

```ts
const hash = await sha256Hex(bytes);
const slot = 2;
const entry = await loadNesState(hash, slot);
if (entry) await core.restore(entry.snapshot);

// 用户选择保存时
const {savedAt} = await saveNesState(hash, name, await core.snapshot(), slot);
```

`loadNesState` 在空槽位返回 `undefined`，有记录时返回 `{snapshot, savedAt}`。时间为 Unix 毫秒数，旧存档缺失或时间无效时为 `null`。读取校验格式、版本、ROM 和 NES 引擎，具体状态由当前卡带的内核在恢复时检查。存储或校验失败时 Promise 拒绝，宿主应保留当前游戏，不自动覆盖。

| 内容 | IndexedDB 的 saves 键 |
| --- | --- |
| 槽位 1 | `nes:state:<sha256>` |
| 槽位 2、3 | `nes:state:<sha256>:2`、`nes:state:<sha256>:3` |
| 电池存档 | `nes:battery:<sha256>` |

旧宿主的 `loadNesData('state', hash)` 与 `saveNesData('state', hash, value)` 仍读写槽位 1。即时存档使用原有的 `retro-nes-state` v1 格式，新接口把可选的 `savedAt` 和快照一起写入同一条记录。写事务提交后才返回成功。同一运行库实例内读操作会等待此前排队的写入。多标签页同时写同一槽位时，以最后提交的写入为准。存档仅保存在当前浏览器的当前站点。
