ENTRY(mrp_load)
SECTIONS {
  . = 0x01010000;
  .header : { BYTE(0x4d) BYTE(0x52) BYTE(0x50) BYTE(0x47) BYTE(0x43) BYTE(0x4d) BYTE(0x41) BYTE(0x50) }
  .entry : { KEEP(*(.entry)) }
  .text : { *(.text*) }
  .rodata : { *(.rodata*) }
  .data : { *(.data*) }
  .bss : { *(.bss*) *(COMMON) }
  /DISCARD/ : { *(.ARM.exidx*) *(.ARM.extab*) *(.comment*) *(.note*) }
}
