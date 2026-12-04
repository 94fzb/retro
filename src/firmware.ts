export {boardFor} from './core/s40/boards';
export {loadFirmware,mapFlash} from './core/s40/firmware';
export {createMachine as createRm303Machine} from './core/rm303/machine';
export {runH888System} from './core/mt6225/h888-system';
export {runA6668System} from './core/mt6225/a6668-system';
export {runI68System} from './core/mt6225/i68-system';
export {readOt708Package} from './core/mt6225/ot708';
export {traceOt708System} from './core/mt6225/ot708-system';

export {readFirmwarePackage, parseFirmwareManifest, type FirmwareManifest} from './core/handset/firmware-package';
export {isRm303Standby} from './core/rm303/lcd-text';
