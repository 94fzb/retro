// SPDX-License-Identifier: Apache-2.0
// Assemble either image for ARMv4T. Define START_TILES for the checkerboard.
.syntax unified
.cpu arm7tdmi
.arm
.text
.global _start
_start:
    ldr r0, =0x80040000      @ disable the watchdog while polling the keypad
    mov r1, #0x2200
    strh r1, [r0]
    ldr r0, =0x90004000      @ parallel LCD command port
    mov r1, #0x22            @ select GRAM, default window 240 x 320
    strh r1, [r0]
    add r0, r0, #0x100       @ LCD data port
    ldr r1, =0x80110000      @ active keypad register
    adr r2, palette
    mov r3, #0               @ palette offset

redraw:
    mov r4, #0               @ row
row:
    mov r5, #0               @ column
pixel:
    mov r6, r4, lsr #5
.ifdef START_TILES
    eor r6, r6, r5, lsr #5
.else
    add r6, r6, r5, lsr #6
.endif
    add r6, r6, r3
    and r6, r6, #7
    add r6, r2, r6, lsl #1
    ldrh r7, [r6]
    strh r7, [r0]
    add r5, r5, #1
    cmp r5, #240
    bne pixel
    add r4, r4, #1
    cmp r4, #320
    bne row

released:
    ldrh r6, [r1]
    cmp r6, #0
    bne released
pressed:
    ldrh r6, [r1]
    cmp r6, #0
    beq pressed
    add r3, r3, #1
    b redraw

.balign 4
palette:
.ifdef START_TILES
    .hword 0x0946, 0x12a9, 0x2c8d, 0x9e97, 0xdfdb, 0xec6a, 0x94ae, 0x3330
.else
    .hword 0x20ea, 0x3a31, 0x5398, 0x8c7b, 0xee39, 0xfd6d, 0xdc8b, 0x932d
.endif
.ltorg
