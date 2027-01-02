// SPDX-License-Identifier: MIT
// Browser input modes are keyboard hints. The original SDK constraints
// remain authoritative when accepting a value into either VM.
const modes=['text','email','numeric','tel','url','decimal'] as const;
export type HandsetInputMode=typeof modes[number];
export type TextInputRequest={
  id:number; title:string; text:string; maxLength:number; password:boolean;
  multiline:boolean; inputMode:'text'|'numeric'; error?:string;
};

export function midpTextOptions(constraints=0){
  return {
    inputMode:modes[constraints&65535]??'text',
    password:!!(constraints&65536),
    readOnly:!!(constraints&131072),
  };
}

export function mrpTextOptions(type:number){
  return {
    inputMode:type===1?'numeric' as const:'text' as const,
    password:type===2,
    multiline:type===0,
  };
}

// Java numbers may start with a sign. MR_EDIT_NUMERIC accepts digits only.
// The MRP API returns a NUL-terminated UTF-16BE string. Java uses a length.
function validText(value:unknown,maxLength:number,mode:HandsetInputMode,mrp:boolean):value is string{
  if(typeof value!=='string'||value.length>maxLength||(mrp&&value.includes('\0')))return false;
  if(!value)return true;
  switch(mode){
    case 'numeric':return mrp?/^\d+$/.test(value):/^[+-]?\d+$/.test(value);
    case 'tel':return /^[\d+*#pwPW ()-]+$/.test(value);
    case 'decimal':return /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(value);
    default:return true;
  }
}
export function validMidpText(value:unknown,maxSize:number,constraints:number):value is string{
  return validText(value,maxSize,midpTextOptions(constraints).inputMode,false);
}
export function validHandsetText(value:unknown,{maxLength,inputMode}:Pick<TextInputRequest,'maxLength'|'inputMode'>):value is string{
  return validText(value,maxLength,inputMode,true);
}
export const validMrpText=validHandsetText;

export function textCaret(value:string,caret?:number){
  return Number.isInteger(caret)?Math.min(value.length,Math.max(0,caret!)):value.length;
}

// SDK offsets count UTF-16 code units. Keypad movements must not leave a
// caret between the two halves of a supplementary character.
export function moveTextCaret(value:string,caret:number,direction:-1|1){
  const at=textCaret(value,caret);
  if(direction===1)return Math.min(value.length,at+(value.codePointAt(at)!>0xffff?2:1));
  return Math.max(0,at-(at>1&&value.codePointAt(at-2)!>0xffff?2:1));
}

export function editorKey(event:{key:string;isComposing?:boolean;keyCode?:number;ctrlKey?:boolean;metaKey?:boolean},
    composing:boolean,multiline:boolean){
  if(composing||event.isComposing||event.keyCode===229||event.key==='Process')return 'compose';
  if(event.key==='Escape'||event.key==='F2')return 'cancel';
  if(event.key==='F1'||(event.key==='Enter'&&(!multiline||event.ctrlKey||event.metaKey)))return 'accept';
  return 'edit';
}
