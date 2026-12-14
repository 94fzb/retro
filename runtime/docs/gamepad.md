# 手柄输入

将有线手柄连接到设备，或先在系统设置中配对蓝牙手柄。打开 HTTPS 或 localhost 页面，运行软件，点击游戏画面后按一下手柄按键。部分浏览器需要这次按键才会向页面公开手柄。

播放器通过浏览器 Gamepad API 读取 `mapping === 'standard'` 的手柄，无需 Web Bluetooth 权限。跨域 iframe 可能需要宿主通过 Permissions Policy 和 `allow="gamepad"` 放行。浏览器不支持、拒绝访问或手柄没有标准映射时，键盘和触屏仍可用。

## 按键

| 标准手柄位置（API 编号） | Java ME、MRP、固件 | NES |
| --- | --- | --- |
| 左摇杆（轴 0、1）或十字键（12 至 15） | 方向键 | 方向键 |
| 下方动作键（0） | 中键 `Enter` | A |
| 右侧动作键（1） | 副动作，默认 `*` | B |
| 左、右肩键（4、5） | 左、右软键 | 无 |
| Select、Start（8、9） | 无 | Select、Start |

摇杆各轴达到 0.55 时按下，回到 0.35 以内时松开，支持斜向移动。同一轴上十字键优先。多只手柄、键盘与触屏共用一个玩家，同一键在最后一个输入源松开时才释放。

## 接口

从 `retro-software-runtime/player` 导入 `PlayerInstrument`，照常在 `send(key, down)` 里接收按键。手柄默认开启，宿主自行管理手柄时可传 `gamepad={false}`。副动作沿用 `gameActions.secondary.key` 或 `jarSha256` 对应的预设。

自定义播放器可使用已有的 `useKeyContacts(root, profile, send, enabled, vibrateOnTouch, keyboard = true, gamepad = keyboard, secondaryKey = '*')`。给容器或画布设置 `tabIndex`，启动后让它获得焦点。暂停、编辑或打开自定义菜单时传入 `enabled={false}`。

只有获得焦点的播放器会接收输入。焦点离开、切入表单或设置、页面隐藏、暂停和组件卸载都会松键并停止轮询。手柄断开时仅松开该设备的按键。没有可用手柄时，播放器等待连接事件。

## 每个软件的键盘映射

Java ME、MRP 和 NES 宿主可以将当前程序的 64 位十六进制 SHA-256 传给 `PlayerInstrument` 的 `softwareId`。程序处于活动状态时，`renderSettings(controls)` 会在 `controls.keyboard` 中提供按键列表和修改方法。没有有效摘要时沿用内置键盘映射。

- `bindings` 包含动作标识 `id`、名称 `label`、当前主键 `key` 及固定别名 `aliases`。
- `assign(id, event.key)` 修改主键。冲突或不支持的键会返回错误信息，成功时返回 `undefined`。手机左、右软键保留 F1 和 F2，右软键同时保留 Backspace。
- `reset()` 恢复当前软件默认映射。`changed` 表示映射是否改动，`stored` 表示是否可持久化。

配置按运行环境和文件摘要保存在当前站点的 localStorage。浏览器禁用存储时，当前播放器实例仍可改键。改键不影响手柄、触屏和其他程序。
