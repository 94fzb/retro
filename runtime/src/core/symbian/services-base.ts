// Static EABI inventory. Count an ordinal if at least one path handles it,
// including explicit guest errors. Exclude internal virtual method slots.
export const baseServices:Record<string,string>={
  'euser.dll':[
    // allocators.ts: local chunk heaps and MAllocator.
    '31-37 618 665 694-695 698 1363 1604-1606',
    // process.ts: process, thread, TLS, synchronization, chunks and handles.
    '308-317 320-321', // message-queues.ts
    '63-65 69-71 120 214 458-463 583-585 601-602 604-605 619-620 622 629 633-635 640-641 645 670-671 674 903 905 907-908 914-915 917-919 922-923',
    '1153 1155 1158-1160 1195-1196 1199 1202 1210-1211 1232 1235 1237 1307-1311 1324-1325 1360 1547-1549',
    '1436-1441 1448-1449 1452 1700-1709 1783 1785-1786 1789-1791 1793-1795 1799 1838 1844 1850 1853-1855 1987',
    // process.ts: heap, cleanup stack, leaves, CBase and memory primitives.
    '196 202-205 207-209 521 586-587 590 593 599 644 646 648-654 656 660-663 667-669 677',
    '1951-1956 2060-2061 2082 2124-2126',
    // process.ts: geometry, UIDs and versions.
    '821-848 1021-1025 1139-1152 1346-1353 1355-1358 1600-1602 1616 1646-1663 1746-1753 1860',
    // process.ts + array-sort.ts: RArrayBase, RPointerArrayBase.
    '46-51 53-55 57 59 61 466 469-475 477-478 480-481 483-484 1507 1510-1511 1582 1584 1586 1588 1590-1591 1593-1594',
    // fixed-arrays.ts, descriptor-arrays.ts and settings.ts share At/Count.
    '217-223 239-240 242-248 250-251 253-268 1550 1553 1556-1558 1599',
    // queues.ts, objects.ts.
    '149 151-152 154-158 170-172 174-177 392 394-399 401 409 412-414 1521-1522',
    '1106-1114 1775-1776 2129',
    // active.ts + process.ts: scheduler, nested waits, active objects and timers.
    '424-428 430-434 505-512 617 881-882 884-887 889-890 924-925 927-930 1086-1091 1093-1094 1597 2080',
    // callbacks.ts, local-servers.ts, notifiers.ts and direct-screen.ts (#1088 also above).
    '9-17 342-350 678-679 681 685-687 1378-1379 1381 1384-1386',
    '159 211 216 402-406 637 1284-1294 1387-1388 1392-1396 1540 1544',
    '119 1320 1420-1435 1485-1486 2064',
    '1177 1179-1180 1183-1184 1186-1190 1193-1194 1829-1833 2195 2103 2169-2170 666',
    // time.ts: timeCall. soft-float.ts: symbianMath. process.ts: Math::Random.
    '855 857-866 869-874 877-880 1474 1476 1478 1481-1484 1666-1672 1677-1681 1683-1684 1687-1692 1695-1698 2087',
    // buffers.ts: CBufBase, CBufSeg and CBufFlat.
    '1095-1105 1238-1246 1251-1262 1834-1836',
    '532 535 539-540 542 548-550 557',
    // descriptors.ts: TChar casing, TBuf(C), TPtr(C), TLex, lengths and substrings.
    '523-528 642-643 655 672 675-676',
    '723-724 726 748 753-754 757 762-764 769-770 772 931-932 934 956 961-962 965 969-971 975-976 978',
    '1607-1610 1612-1615 1617-1618 1621-1628 1630 1632-1635 1711-1714 1723-1725 1730 1735 1811-1814 1819 1824-1825',
    '785-814 991-1020 1636-1644 1737-1745', // TLex8/16
    '79-94 123-130 163-168 595-596 815-820 1026-1039 1169-1176 1466-1473 2104-2111',
    // descriptors.ts: TDes8, TDes16, TDesC8 and TDesC16.
    '725 728 733-747 749-752 755-756 758-761 765 767-768 771 774-775 777-784',
    '933 936 941-955 957-960 963-964 966-968 972-974 977 980-981 983-990',
    '1715-1716 1718-1721 1726-1727 1729 1731 1733-1734 1736 1803-1804 1806-1809 1815-1816 1818 1820 1822-1823 1826',
    // process.ts: HBufC, descriptor allocation and RBuf.
    '891-901 1116-1126 1722 1728 1732 1810 1817 1821',
    '2011-2014 2019-2027 2030 2033-2037 2042-2050 2053 2056',
  ].join(' '),

  // process.ts: C/C++ runtime. RVCT #28 is a Thumb switch in the trap loop.
  // DRTAEABI #206/#207 are exception metadata, without callable handlers.
  'scppnwdl.dll':'1 3 5 7',
  'drtaeabi.dll':'135-137 139-144 146-147 149-150 152 155-157 161-164 167-168 180 183 186-188 194 198 200 202 204',
  'drtrvct2_2.dll':'28 43-67 69-73',
  // soft-float.ts: softFloat repeats the double operations at offset 17.
  'dfpaeabi.dll':'1-48',
  'estlib.dll':'1 17-18 20 22 32-34 108 113 116 119 122 130-131 133-136 140-145 148 152-154 166 169-170 179-180 182-184 186-191 196 198 200 202-203 207 211 214-215 217-218 224 233 240-242 244-247 249-251 254-263 265-266 270 273-275 278 280 287-289 291 295 363-366 368 370-371 373-375 377 382-383 385 388-390 392-393',
  // Open C: process environment, stdio, read-only file descriptors,
  // C-locale conversion and ESTLIB-compatible calls in process.ts.
  'libc.dll':[
    '6 17-18 20 26 28 36-37 47 51 57-58 67 75 79-81 83 90 92-94 97-98 102 104 106 113 117',
    '124-127 151 153 161-162 181-182 184-189 191-193 207 218-221 231-232 251-252 259 269-273 276 289',
    '308 313 337 340-344 346 348-350 352-354 361-362 364-365 369 371 373-374 378 380 384 397 401-402 409 412 417 429 481 501',
  ].join(' '),
  'libm.dll':'22 26 31 38 43 58 66 101-102 122 141 145',
  // ezlib.ts: CEZDecompressor::DecompressL, crc32, inflate, inflateEnd, inflateInit2_, inflateInit_, inflateReset.
  'ezip.dll':'1-3 6-8 11-14 17 20-27',
  'ezlib.dll':'32 51 61-65 69',
  'efsrv.dll':[
    // file-server.ts: RFs, RFile and path parsing (including pathField).
    '2-8 12-13 16 24 26-27 32-34 44 52 56-58 63 65-70 93 96-105 107-109 111 115-119',
    '170-175 184-206 216 225 231-235 240 245 255-264 268-274 300 305 359',
    // directory.ts: CDir, CDirScan, CFileMan, TEntry and RFs::GetDir.
    '80 85-87 110 112 114 124-132 137 139 141 143 145 147 210 237-239 247-248',
    '176-183', // find-file.ts: TFindFile, exact and wildcard queries
  ].join(' '),
  'estor.dll':[
    '395-404 615-617', // CStreamDictionary
    '491-492', // HBufC16 from a file or store stream
    '324-328', // RBufWriteStream: flat and segmented buffers
    // file-streams.ts: scalar widths, descriptor transfers and stream lifecycle.
    '7 13 66-67 70 95-101 103-105 107-108 110-113 160-171 174-178 332-335 374 376-380 515 517-529 531-534',
    // dictionary.ts: CDictionaryFileStore and streams share scalar ordinals.
    '3 15 26-27 33-34 38 40 44-48 53-55 149-153 155 363 384-385 408-409 411 413-415 428 433 435-437 442-444 612 620',
    '102 179 354-359 453-454 474-477 609-610',
  ].join(' '),
  'bafl.dll':[
    '59-72 315-328 423 456', // RResourceFile and CResourceFile
    '220-224 349-350', // CCommandLineArguments
    '242-247', // CEnvironmentChangeNotifier
    // descriptor-arrays.ts: 8 and 16 bit descriptor arrays.
    '12-19 22-24 37-44 47-49 77-81 98-107 169-173 294-297 309-312 393-394 397-398 401-410 413-414',
    // string-pools.ts and process.ts (file existence).
    '31-34 301-304 307-308 256-258 260 263 272 280 288',
    // ui.ts: TResourceReader
    '151-154 156-168',
  ].join(' '),
  // process.ts: HAL, PathInfo:: paths, RFileLogger and character converters.
  'hal.dll':'1-2 4-5',
  'sysutil.dll':'9',
  'platformenv.dll':'1-6 10 12 14 17',
  'flogger.dll':'1-5 7 9-11 13-14',
  'charconv.dll':'2 4 6 8 14 16 19-25 28-36 38-39',
};
