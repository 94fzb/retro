# MRP 许可记录

- `armv4t_emu` 0.1.3：MIT，保留上游完整声明；未修改 crate 源码。
- `log` 0.4.34：上游 MIT OR Apache-2.0，本次选择 MIT。
- Rust 1.90.0 标准库：总体 MIT OR Apache-2.0；随附官方标准库版权报告与许可文本，保留文件级例外。报告覆盖各目标平台，不是当前 Wasm 的链接清单；出现其他平台或可选许可不表示这些组件被链接进当前产物。编译器工具链不随运行器分发。
- `retro-mrp-MIT.txt` 适用于本项目原创 MRP 实现：`native/mrp-arm`、`src/core/mrp`（Wasm 中的第三方部分除外）、`src/platform/mrp.ts`、`src/runtime/MrpRuntimeFrame.tsx`、MRP 构建/检查工具、测试及原创示例。不会改变项目已有组件的许可。

精确 crate 版本与下载校验值在 `native/mrp-arm/Cargo.lock`，Wasm、源码和构建环境记录在 `src/core/mrp/arm.build.json`。新的 MRP 运行依赖未引入 GPL 组件。共用图片增强现采用 MIT xBR，组件与历史版本许可说明见项目 `THIRD_PARTY.md`。
