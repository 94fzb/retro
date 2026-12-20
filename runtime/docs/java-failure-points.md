# Java 原始故障点复测

2026-12-20 导出包，离线 Chrome，本地百宝箱页面，新建浏览器上下文。旧表 java-20261220.md 只记录前一轮启动观测。以下结果按原始故障点人工核对，未做长期存档或通关验证。

|样本|原始问题和输入|本轮复核|
|---|---|---|
|owoemu-151、157、1169|启动直接退出。等待声音选项，右软键关闭，标题按确定|三个原包都看到剧情。原事件表用值相同的不同对象查找标识，修正 Hashtable 的 hashCode、equals 调用|
|fantasy-warring-states、fantasy-warring-states-2|声音确认，选择新的旅程|第一作显示开场文字，第二作出现洞窟人物与对话|
|castlevania-rpg-blood-summon|声音确认，选择新的故事|已显示开场故事|
|tiangua-fumolu-2、owoemu-575|左软键选择是，等移动开场结束|修复前复现 ag.c @53，修复后两作均进入标题|
|owoemu-2686|左软键确认，等发行商画面结束|修复前复现 ab.e @53，修复后进入教程选择|
|owoemu-1934|选择新的游戏|复现 b.l @82。修正 ByteArrayInputStream 对后写入数据的读取后，进入滚动剧情|
|paladin-2004|新的开始，等待资源解包|进入客栈，确定键可推进多段对话|
|owoemu-2056|声音确认，新的征途，确认覆盖新上下文的空进度|两次出现 h.aS @201，最新构建按三种时机均进入第一段剧情。偶发原因尚未确认|
|owoemu-3078|第一章，推进对话|通过任务简报进入战场，方向键选中防御，未再遇到 getPixels 报错|
|照片助手|访问 javaapp 私有目录|原路径错误消失，后续模块初始化仍出现空指针|

AMR-NB 支持头部、帧长度与播放时长解析，输出依赖浏览器解码能力。未确认实际出声。虚拟 javaapp 仅在按应用隔离的存储下使用，不映射共享卡。未确认旧站百宝箱的 IndexedDB 异常已彻底解决。

在 runtime 目录完成构建并按照 java-20261220.md 解包后，可复跑表中游戏的按键序列。

```sh
CHROME=/opt/google/chrome/chrome node --import tsx tools/check-java-export.ts target/java --replay
```

工具使用独立 worker、禁用外部请求、存档仅应答，无持久写入。checkpoints 记录按键前的帧计数。review 表示按键序列完成待查画面，定时按键受机器性能影响。它不能证明进入目标场景。
