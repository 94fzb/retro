# Retro Software Runtime

在浏览器中运行 Java ME、MRP、NES 软件及支持的手机固件。宿主负责选择文件、显示操作界面、保存用户设置和配置网络服务。运行器接收软件字节和运行参数。各机型共用浏览器的 microSD、电量、LCD 和音频接口。

## 本地 Maven 开发

需要 JDK 17 或更新版本、Node.js 22.12 或更新版本及 npm。在此目录运行 `./mvnw install`（Windows 使用 `mvnw.cmd install`）。Maven 安装前端依赖、编译 TypeScript / Vite、运行内核测试，并将开发 JAR 安装到本机 Maven 仓库。内部坐标为 `com.hibegin:retro-software-runtime:0.0.1-SNAPSHOT`。

浏览器模块位于 JAR 中的 `META-INF/retro-runtime/browser/`。将该目录完整挂载到同源静态路径，保留 Worker、Wasm 和模块的相对位置。宿主从 `runtime.js` 导入 J2ME、MRP、NES 和设备接口，从 `firmware.js` 导入机型接口。JAR 包含这些接口的 TypeScript 源码、ARM 适配源码和第三方许可，以供集成开发使用。

## 网页示例

Maven 构建完成后运行 `java -jar target/retro-software-runtime-0.0.1-SNAPSHOT.jar`，在浏览器打开 `http://127.0.0.1:6068/`。如端口已占用，可在命令末尾指定其他端口。开发网页时也可以运行 `npm run dev`。选择自有 JAR 或打开随示例提供的 Pocket Counter。点「+1」，重新打开同一个 JAR 可读回该浏览器保存的计数。示例的源码在 `examples/web/`，配套 MIDlet 源码在 `samples/counter/`。

`npm run build:pages` 将同一份运行器和示例生成到 `site/`，可由静态服务器或 GitHub Pages 托管。示例从本地文件或同源静态资源启动。市场接入由宿主提供同源后端，ZrLog 适配项目以此访问 soft.pxmux.com。原厂固件由用户自行提供。

## 共享 microSD

打开试玩页的「管理存储卡」，可以新建文件夹，导入、导出和删除文件。浏览器按站点在 IndexedDB 保存修改过的 32 KiB 块。RM-303 以 SD 扇区读写这张 256 MiB FAT16 卡，Java ME 通过 JSR-75 的 `file:///E:/` 或 `file:///MemoryCard/` 访问同一目录。容量受浏览器给该站点的可用配额约束。切换运行器或刷新管理目录可以看到其他入口保存的数据。

宿主调用 `J2meCore.load` 时传入 `sharedCardId`（JAR 的 SHA-256），即可使用同一张卡。首次访问会迁移旧版 16 MiB RM-303 卡；首次打开各 JAR 的文件接口时合并该应用的旧文件。遇到同名文件，将该应用的旧目录放入卡上的 `Java-<应用标识>` 文件夹。RMS 继续按应用保存。

S40 原厂浏览器访问互联网为当前缺项。试玩资源使用 `soft.pxmux.com` 的公开资源库，通过开发服务同源转发。Pages 部署待后续确定转发服务后处理。

## 许可

本项目原创代码采用 Apache-2.0。第三方组件及此前已有的许可声明见 [NOTICE](NOTICE) 和 [THIRD_PARTY.md](THIRD_PARTY.md)。
