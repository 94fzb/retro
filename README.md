# Retro

Retro 在浏览器中运行经典手机软件、游戏和固件。同一仓库维护三个模块。

| 模块 | 职责与交付 |
| --- | --- |
| [homepage](homepage/README.md) | Cloudflare Pages 上的静态官网。介绍平台，直接链接到官方 Playground。 |
| [runtime](runtime/README.md) | 浏览器运行库和设备接口。以 Maven JAR 供 Playground、ZrLog 插件与其他宿主集成。 |
| [playground](playground/README.md) | 日常开发和兼容性验证的试玩应用，可独立部署。官方服务的部署目标是 AWS Lambda。 |

## 在 Playground 开发

在仓库根目录使用 JDK 17+、Node.js 22.12+ 和 npm 构建运行库及试玩服务。

```sh
./mvnw clean package
java -jar playground/target/retro-software-playground-0.0.1-SNAPSHOT.jar
```

打开 http://localhost:6068/ 试玩。修改运行库后，使用 `./mvnw -pl runtime install` 将同一版本安装到本机 Maven 仓库，再从 ZrLog 插件验证集成。插件自行提供 UI、设置和业务逻辑。内部开发版本为 `com.hibegin:retro-software-runtime:0.0.1-SNAPSHOT`。确定对外发布时，将 runtime 的正式版本发布到 Maven Central，由宿主显式升级依赖。

静态主页可单独执行 `npm ci` 和 `npm run build:homepage` 构建。Cloudflare Pages 使用 `homepage/site` 作为输出目录，通过 `VITE_PLAYGROUND_URL` 配置官方试玩地址。

## 兼容性验证

构建后执行 `npm run test:compat`。浏览器对 Java ME、冒泡 MRP 和 NES 分别执行输入、画面和进度恢复检查。设置 `RETRO_RM303_DIR` 可额外检查本地 Nokia 5310 固件。测试报告写入 `playground/target/compatibility/report.json`，包含样本哈希、浏览器版本和分阶段耗时。未提供固件时 S40 会明确跳过。自动化结果仅适用于被测版本和操作。

- [测试样本与回归方法](playground/test/README.md)
- [运行库接口与宿主集成](runtime/README.md)
- [MT6225 显示与键盘的验证范围](runtime/docs/mt6225.md)
- [离线运行和版本更新](playground/OFFLINE.md)

官网和 Playground 使用同一份平台目录。soft.pxmux.com 继续负责软件收录、文章和百宝箱。两个站点的本地存档、键位与存储卡相互独立。
