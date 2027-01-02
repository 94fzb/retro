# Mythroad 公共资源

从 [VMRP](https://github.com/vmrp/vmrp/tree/ffe01e9fc203a830ad55b6b9636500e0fdc971b4/wasm/dist/fs/mythroad) 按原路径原样复制。上游项目声明 GPL-3.0，三个预编译 MRP 的独立再分发授权尚未核实。阅读器原包包含 payment.mr，未另加支付插件。上游许可证见 LICENSE。

| File | Bytes | SHA-256 |
|---|---:|---|
| plugins/flaengine.mrp | 103214 | e8cf02e024c451368f8d2dd8af868a287b4e2aa5f278c231a749c2f1920e5d0d |
| plugins/ose/brwcore.mrp | 99357 | 5f312bce40cad9570a9e49f5d6c6e96561251b7470391a6fe292c5eabfa426c4 |
| system/gb12.uc2 | 1179630 | f8e9a443e28eecce3a99f0ebf26a197b1ef5e65bab5406054ff7e985d48274b3 |
| system/gb16.uc2 | 2097152 | 6a6d819025765b4b967aa9dd5c7efc5c86b06265b73a14db91869b22bf3d2dd5 |
| ydqtwo.mrp | 69149 | 2b79762e5bd51780e20ebb0fb5a39872d2d9987db884f64f44044a5bc52a0684 |

## 添加公共依赖

把需要随插件分发的文件放进 `mythroad/` 下与手机相同的相对路径。例如，程序请求 `C:\mythroad\plugins\helper.mrp` 时，对应工程文件是 `src/vendor/mrp/mythroad/plugins/helper.mrp`。重新构建运行库和插件 BIN 即可，文件路径和校验值由构建工具生成。仅放置可分发的资源，在此记录来源和许可。

构建支持 .mrp、.uc2、.dat、.pak、.ext 和 .bin。单个文件上限 8 MiB，总计 32 MiB。不要使用符号链接或仅大小写不同的名称。资源在插件的 `assets/engine/mrp/mythroad/` 下随包提供。用户存档优先，首次读取后在同源 IndexedDB 中缓存。缺少的文件不会向外部网站请求。
