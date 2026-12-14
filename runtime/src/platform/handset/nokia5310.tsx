import {Fragment,useId,useMemo,type ReactNode} from 'react';
import {frontKeypad,musicKeys,volumeKeys,switches} from '../../core/handset/nokia5310-keys';
import {handsetFace, handsetKeyLegendMarkup, handsetKeypadLightMarkup} from './nokia5310-artwork';
import './5310-keys.css';
import './nokia5310.css';
export {handsetFace,handsetKeypadLightMarkup,switches,musicKeys,volumeKeys};

// Nokia's 2007 data sheet: 103.8 × 44.7 × 9.9 mm, 2.0-inch QVGA LCD.
// https://www.manualslib.com/manual/409519/Nokia-5310-White.html
// A 3:4 rectangle with a 50.8 mm diagonal has a 30.48 × 40.64 mm active area.
export const HANDSET_SCREEN_FRACTION = 30.48 / 44.7;
export const handsetScreenWidth = (width: number, height: number) => Math.max(width, height * 3 / 4);
// The responsive runtime container sets the size; scale the whole shell together.
export function handsetAperture(containerWidth: number, homepage = false) {
  // Embedded players reserve a shadow gutter. The homepage budgets its own safe area.
  const width = homepage ? containerWidth : containerWidth - 16;
  return Math.max(24, width * HANDSET_SCREEN_FRACTION);
}

type PhysicalKey = typeof switches[number];
export function HandsetControls({button, children}: {button: (key: PhysicalKey) => ReactNode; children?: ReactNode}) {
  const lightId = useId();
  const light = useMemo(() => ({__html: handsetKeypadLightMarkup(lightId)}), [lightId]);
  return <div className="phone-controls">{frontKeypad<ReactNode>(
    (name, keys) => <div key={name} className={name}>{keys}</div>,
    key => <Fragment key={key.id}>{button(key)}</Fragment>,
  )}<svg className="keypad-light" viewBox="5.25 61 34.2 38.05" preserveAspectRatio="none" aria-hidden="true" focusable="false"
    dangerouslySetInnerHTML={light}/>{children}</div>;
}

// Widths of the printed groups in 5310-case.svg, on the common 76-unit line.
const printWidths: Record<string, number> = {
  '1': 126, '2': 154, '3': 149, '4': 142, '5': 151, '6': 160,
  '7': 163, '8': 156, '9': 170, '*': 125, '0': 146, '#': 172,
};
export function KeyLegend({ value }: { value: string }) {
  const width = printWidths[value];
  if (!width) return <span className="key-number">{value}</span>;
  const id = value === '*' ? 'star' : value === '#' ? 'hash' : value === '0' ? 'zero' : value;
  return <span className="key-number key-print"><span>{value}</span>
    <svg aria-hidden="true" focusable="false" viewBox={'0 0 ' + width + ' 76'} fill="currentColor"
      dangerouslySetInnerHTML={{__html: handsetKeyLegendMarkup(id)}}/>
  </span>;
}


export function Nokia5310({children,button,lit=false,showCase=true,mtkFace}:{
  mtkFace?:string;
  children:ReactNode;button:(key:PhysicalKey)=>ReactNode;lit?:boolean;showCase?:boolean;
}){
  return <div className={showCase?'nokia5310':undefined} data-handset={showCase?(mtkFace?'mtk':'5310'):undefined} data-lit={lit}
    role="group" aria-label={showCase?(mtkFace?'MTK 双卡触屏手机':'Nokia 5310 XpressMusic'):'手机屏幕'}>
    {showCase&&<img className="nokia5310-face" src={mtkFace??handsetFace} alt="" draggable={false}/>}
    <div className={showCase?'nokia5310-lcd':undefined}>{children}</div>
    {showCase&&<>
      {!mtkFace&&<div className="music-side-keys">{musicKeys.map(k=><Fragment key={k.id}>{button(k)}</Fragment>)}</div>}
      {!mtkFace&&<div className="volume-side-keys">{volumeKeys.map(k=><Fragment key={k.id}>{button(k)}</Fragment>)}</div>}
      <HandsetControls button={button}/>
    </>}
  </div>;
}
