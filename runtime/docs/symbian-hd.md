# S60v3 的 MBM 高清素材

在 `runtime` 目录使用 Node.js 22.12+ 和项目已安装的依赖。仅处理本地自制或有授权的安装包与图片。以下步骤全程离线，工具不执行安装脚本或应用代码。原始安装包、导出图片、编辑稿和成品都留在本地，示例用 Git 忽略的 `target/` 保存。

## 1. 清点安装包里的图片

```sh
mkdir -p target
node --import tsx tools/symbian-hd.ts extract /path/to/app.sisx --out target/art-v1
```

也支持 Symbian OS 9 的 `.sis`。输出目录必须尚不存在，父目录须已存在且路径中没有符号链接。工具拒绝覆盖旧稿。生成的目录中有以下内容。

- `inventory.json` 记录原包 `gameSha256`、语言、组件选择、挂载提示、MBM 位图总数 `frames` 和去重后的 `entries`。
- `originals/<sourceSha256>-<宽>x<高>.png` 保存原始尺寸的 RGBA 图。每个条目的 `original` 指向对应文件。`records` 列出该图在虚拟盘上的所有路径、从 0 开始的位图序号及 Symbian 显示模式。即使 MBM 压缩方式不同，像素和尺寸相同的图也只输出一份。
- 空的 `edited/` 留给选定的编辑稿。

工具用 `readSis` 与 `SymbianDrives` 选择实际挂载的主包文件，默认设备和语言与[试玩台](symbian-s60v3.md)一致。可给两个命令都追加 `--options 1,3` 指定从 1 开始的可选组件编号，或用 `--options none` 明确不选。省略这个参数会跳过依赖未决选项的分支。只支持文件存储格式的 MBM，包括大小写不同的扩展名和带相同文件头的其他文件名。暂不处理 MIF、嵌套安装包、私有资源容器或程序动态绘制的图片。

`gameSha256` 是所选 SIS 或 SISX 完整字节的 SHA-256。原图用 `mbmRecord` 和 `bitmapRgba` 展开，按 `identifyRgba` 的约定，`sourceEncoding` 为 `rgba8`，`sourceSha256` 对整张图从上到下、逐行紧密排列的 RGBA 字节计算，包含 alpha 和解码器保留的透明像素 RGB。PNG 编码、行填充、文件名和坐标均不参与计算。独立灰度遮罩单独保留，无法从相邻序号推断遮罩极性或动画顺序。

## 2. 编辑并准备打包

从 `originals/` 选图，制作统一 2、3 或 4 倍的非隔行 8 位 RGB 或 RGBA PNG。用相同的文件名将成品放到 `edited/`，目录里只放准备打包的 PNG。保留原图边界、透明度与子图位置。允许只编辑部分条目。同一原图的所有使用位置共用这张替换图。

```sh
node --import tsx tools/symbian-hd.ts prepare /path/to/app.sisx \
  --edited target/art-v1/edited --factor 2 --out target/pack-v1
```

再次使用原安装包和相同的组件选择。工具重新计算原图标识，校验编辑图的尺寸、区块校验和及扫描行，在新目录生成 `manifest.json` 和按成品 PNG 哈希命名的文件。索引使用整图图集 `atlas: true` 和 `region: [0, 0, 原宽, 原高]`，不会把本机或虚拟盘路径写进成品。同一串 RGBA 在不同宽高下的原图会分别导出。现行高清包对每个源哈希只能登记一组尺寸，这种情况下请只选择其中一种。

## 3. 使用现有插件打包工具

插件前端需已安装依赖且有本地 Runtime 构建产物。将下方插件路径换成本机路径，向命令传入成品目录的绝对路径。

```sh
npm --prefix /path/to/retro-software-plugin/src/main/frontend run package:hd -- "$PWD/target/pack-v1"
```

打包工具更新成品目录的 manifest，并写出两个 bin。按 `manifest.distribution.file` 取 `<gameSha256>.bin`，这是包含索引和 PNG 数据的 RHDPAK1 文件。`manifest.bundle.file` 只含拼接后的 PNG。请在实际应用中检查显示路径是否命中，以及透明边缘、局部裁剪和动画位置。静态清点无法证明运行时覆盖率。

## 限额与验证

- 安装包上限 64 MiB。每张原图边长至多 2048 像素。累计至多 4096 个记录，含重复记录的解压扫描行与 RGBA 合计至多 128 MiB，导出的原始 PNG 合计至多 64 MiB。资源损坏、超限或无可用 MBM 时命令会报错。
- 成品最多 512 个条目，单张 PNG 至多 2 MiB、边长至多 4096 像素，解码总量至多 64 MiB。容器索引上限 256 KiB，整包上限 32 MiB。
- 先通过数据检查再创建输出目录，最后写入清单。若磁盘写入中断，请保留旧稿，改用新目录重试。

用自制 SIS 和诊断像素验证导出、去重、组件选择、内容校验与运行时匹配。

```sh
node --import tsx --test test/symbian-hd-tool.test.ts test/symbian-mbm.test.ts
```
