import java from './phones/java.png';
import mrp from './phones/mrp.png';
import firmware from './phones/firmware.png';
import nes from './phones/nes.png';

export const environments = {
  java:{
    name:'Java ME',
    format:'JAR',
    badge:'JAR · MIDP 2.0',
    demo:'蹦球传说',
    icon:java,
    description:'试玩《蹦球传说》与 AI 重绘版，也可打开自己的 JAR。',
  },
  mrp:{
    name:'冒泡 MRP',
    format:'MRP',
    badge:'MTK · 触屏',
    demo:'方块采集',
    icon:mrp,
    description:'启动冒泡应用，用键盘或触屏操作，试听原程序的 WAV 音频。',
  },
  firmware:{
    name:'Nokia S40',
    format:'RM-303',
    badge:'RM-303 · 固件',
    demo:'Nokia 5310 · 09.42',
    icon:firmware,
    description:'从网络镜像或本地文件启动 Nokia 5310 原厂固件。',
  },
  nes:{
    name:'NES',
    format:'NES',
    badge:'8 位卡带',
    demo:'棋盘测试卡',
    icon:nes,
    description:'载入 8 位卡带，使用虚拟手柄，随时保存和恢复进度。',
  },
} as const;
export type Environment = keyof typeof environments;
export const repository='https://github.com/94fzb/retro';
