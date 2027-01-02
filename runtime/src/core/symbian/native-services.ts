// SPDX-License-Identifier: MIT
import {ArmService as Op} from '../handset/arm-services';
import type {LibraryCall} from './linker';

// Only leaves with no guest callback, allocation or external device state.
// An unsupported operand still reaches the normal TypeScript implementation.
export function nativeService({library,ordinal:n}:LibraryCall){
  switch(library){
    case 'drtaeabi.dll':
      if(n===135)return Op.SignedDiv;
      if(n===155)return Op.UnsignedDiv;
      break;
    case 'dfpaeabi.dll':
      if(n===7||n===8||n===10||n>=12&&n<=25||n===27||n>=29&&n<=42||n===45||n===46)
        return Op.FloatBase+n;
      break;
    case 'euser.dll':
      switch(n){
        case 758:return Op.Append8;
        case 966:return Op.Append16;
        case 1733:return Op.Compare8;
        case 1822:return Op.Compare16;
        case 1718:return Op.At8;
        case 1806:return Op.At16;
        case 1719:return Op.Ptr8;
        case 1807:return Op.Ptr16;
        case 1510:case 1593:return Op.Count;
        case 1507:return Op.ArrayAt;
        case 1590:return Op.PointerAt;
        case 1649:return Op.Width;
        case 1651:return Op.Height;
      }
      break;
    case 'gdi.dll':
      switch(n){
        case 131:return Op.From565;
        case 221:return Op.To565;
        case 128:return Op.SetBlue;
        case 132:return Op.SetGreen;
        case 124:return Op.SetRed;
        case 286:return Op.SetAlpha;
        case 288:return Op.Count; // TRgb::Color16MA() is also a checked 32-bit load at +0.
      }
  }
}
