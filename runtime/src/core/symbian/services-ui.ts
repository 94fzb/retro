// EABI imports with a handler for at least one call path. Include conditional
// dispatch, but exclude virtual slots and thunks with no implementation.
export const uiServices:Record<string,string>={
  'commonengine.dll':'1-2 5 11 14 16-17 20 26 29', // StringLoader
  'aknnotify.dll':'2 4 8-9 11-15 20 22-26 46-48 51 54-58 70-71 73-78 116-123',
  'commonui.dll':'20 24 27-32 36-37 41-47 54-62',
  'aknswallpaperutils.dll':'1-2',
  'aknskins.dll':'1-3 5-8 15-17 35 63-67 87 91 95 99', // skins.ts: basic contexts and unskinned drawing
  'eikdlg.dll':'20 27 38 96 106 108-109 111 116-117 119-120 196 217 230',
  'avkon.dll':[
    '120', // AknTextUtils::WrapToStringAndClipL
    '1-11 14 208 210 2998-2999', // fixed fonts, CompleteWithAppPath, fullscreen and layout awareness
    '2933', // CAknAppUi::HideApplicationFromFSW
    '216 329-330 3001', // CAknAppUiBase and CAknSgcClient fade state
    '379 4135', // ui.ts: AknLayoutUtils::FontFromId
    '4068-4069 4072-4073', // fonts.ts: AknFontAccess
    '2107-2108', // CAknNumericSecretEditor
    '238-242', // column-list.ts: CAknIconArray
    '2310-2311 2313 2315 2322 2564-2565 2584-2585 3283 3286 3321 3377 3383', // graphic-lists.ts
    '2086 2090-2091 2094-2096 2613 2621 2624 2627-2629 2631 3235 3237-3238 4009-4011 4026-4027', // navigation pane
    '31 33-34 37 40', // avkon-dialog.ts: derived custom-control dialogs
    '1515-1520', // wait-note.ts: MAknBackgroundProcess
    '1947 1949 1951-1952 1962 1964 1969-1970 1975-1978', // avkon-query.ts: CAknMessageQueryDialog
    // process.ts: events, queries, views and modal setting lists.
    '35 212 215 369-370 373 777 783 806 809-812 815-816 818-822 1407 1416 1420 2900 2902-2904 2925-2926 2928 2931 3022 3832 3947-3948',
    // ui.ts: environment, view lifecycle, dialogs, notes and key sounds.
    '131 207 217-218 229 351 359-360 367 375 417 1139-1143 1146 1150-1152 1341 1350-1352 1354 1364 1366 1368-1371 1592 3062 3064 3133 3135 3159',
    '1421-1425 1544 1803-1812 1996 2816 2825 2898 2914 2919 2924 2927 2936 2994 2996-2997 3002 3200-3201 3417-3418 3420-3421 4136-4137 4198 4381',
    // settings.ts: list and item state (#1420 is also handled above).
    '846 856 1405-1406 1408 1418-1419 2362-2363 2365-2366 2725-2726 2728-2729 3068 3078 3145',
  ].join(' '),
  // process.ts and ui.ts: EikStart, application and environment.
  // text-formats.ts supplies #244 and #245.
  'eikcore.dll':'34 64 75 153 160 167 169 173-174 190 197-198 244-245 264 266-268 271-273 297-299 315-316 319 322-323 326-327 333 339 346 348 352 354 394 462 472-473 538 541',
  // ui.ts: editors, scrollbars and status pane.
  'eikctl.dll':[
    '249 264 310', // rich text keys and editor resources
    '192 203 206 209 216 221-223 458 466-467 469 482', // column-list.ts
    '453 455 509', // graphic-lists.ts
    '85-87 118 123-125 130 134 138 142 148 151-152 154-156 239 267 269 271-274',
    '289 299-300 313 316 319-321 442 445 447 449-450 491-492 497',
  ].join(' '),
  'eikcoctl.dll':[
    '1050-1051 1058 1476', // CEikEdwin scrollbar frame, resources and input capabilities
    '619 1116-1120 1128-1132 1134-1139 1500 1502-1504', // labels.ts: aligned text and native label drawing
    '210 212 401-407 409-417 759-760 898-900 1205 1209 1212-1213 1271-1279 1281 1434 1440 1875',
    '7-8 13 15-17 25 29 32 35 39-40 46 58 389 396-400 654 1140-1141 1144 1148 1153 1157 1160-1161 1165-1166 1177-1178 1270', // graphic-lists.ts
    '604-612 1339-1343 1657-1659 1661-1663', // CTextListBoxModel and its secondary interface
    '76 86 90 93 133 140 160', // CEikMenuBar and CEikMenuPane
    '324 330-331 693 695 701 703 1373 1375 1377 1379-1380',
    '869 875 880 886 889 892 897 1431-1433 1436 1438-1439 1922 1924-1926',
    '618 1097-1098 1101 1105-1114 1154 1162 1171 1495-1497',
    '660 1353 699-700 715-716 950 954 958 961-962 966 969-973 975-976 980 993 995 1000 1006 1017 1021 1023',
    '1026-1027 1034-1035 1052 1054 1057 1062 1064-1068 1070 1074 1082-1083 1088 1090 1093-1095',
    '1371 1376 1456-1458 1470 1473 1481 1485-1486 1488 1490-1491',
  ].join(' '),
  'cone.dll':[
    '29 56 93 396-397', // ui.ts: MObjectProvider and CCoeControl thunks
    '640 643-645 648-649 652 657', // stateless observer and context base constructors
    '27 34 49 261 283 620', // CCoeControl context, local colours and rectangle redraw
    '265 592 607 616 715', // CCoeControl empty component array
    // process.ts: key events, resources and active view.
    '150 156 163 165 167 169 171 174 183 204-205 444 227 250 343 346 348-350 353',
    // ui.ts: CCoeControl, static data, resource files and view registration.
    '2-8 11 16-19 21-26 32 35 39 42 50 52 54 57-58 60-68 137 148 153 158 168 170 180-182 202-203 206-207',
    '209-211 213 219 252 256-257 262 270 272-273 275-277 279-280 284-287 289-290 311 314-315 327 336-337 339-340 342 344-345 355-358 655-656 660-664 672',
  ].join(' '),
  // process.ts: application list, MIME types and features. ui.ts supplies
  // TApaApplicationFactory and foreground task operations.
  'apparc.dll':'22 25 56-57 59 65 67-70 132 135 137 139-140 171 199-200 224 239 243 246 250-256 258 300 303 324-325',
  'apgrfx.dll':'13 17-21 25-29 45-47 51-52 55-56 58 60-61 63-71 112 115 117-118 121 123-124 143-144 147-149 152-153 172-173 191-192 194-198 201 212-213 323 332',
  'apmime.dll':'59 61 63 65',
  'featdiscovery.dll':'1-4 13 16',

  // ui.ts and bitmaps.ts: bitmap loading, handles, storage and TBitmapUtil.
  'fbscli.dll':'10 14-15 22 24-27 30-32 34-37 41 44-57 107-110 117 121 130-133 136 168-174 176-178 180-183 186-187 221-222 225 249-250',
  'imageconversion.dll':'30-34 36 38 45-47 229-238 287 295 298-299 358-359 365 367',
  'animation.dll':'6 8-10 22-27 29', // animation.ts: GIF provider and CBasicAnimation
  'commondialogs.dll':'18-20 35-39 41 45-48 65-67 70 75-78', // common-dialogs.ts
  'mediaclientimage.dll':'2-3 5-9 18-20 29-32 41-42',
  'scdv.dll':'7 10 43', // screen-device.ts: CDirectScreenBitmap::NewL, RHardwareBitmap::GetInfo
  'bitgdi.dll':[
    // ui.ts / screen-device.ts: direct access and application LCD contexts.
    '52-53 56 58-62 115 161 190 247',
    // bitmaps.ts: deviceCall and bitmap-text.ts.
    '14 41 43-45 48-49 80-82 84-86 89-91 94 98-100 103 105 107-108 116-117 120 127-128',
    '133-136 146 150-156 160 162-164 167 183 199-201',
    // bitmaps.ts: transferSlots maps direct imports to drawing operations.
    '77-79 92 137-142 149 231 246 265',
  ].join(' '),
  // egul.ts: gradient and unit conversions. ui.ts and fonts.ts: TRgb and fonts.
  'egul.dll':'21 49-56 94-102 106 108-109 117 143-145',
  'gdi.dll':'12 14-19 32 35-39 97-98 121-135 164 169-172 178-179 181-184 186-189 203-206 211 219 221-226 250 255 257-259 286-288 310-315 317-321 323 325-330 337',
  // ui.ts: windows and groups. direct-screen.ts: WS sessions and direct access.
  'ws32.dll':'1 5 23 28 32 39 68-70 72 76-77 80-82 85 87 88 91-92 96 99 106-107 132-133 140-141 146-148 151 153-154 156-170 184-185 187 189-191 206 211-212 216-224 233-234 236 263-266 269-270 274-281 292-295 306-307 332-335 341 357-373 387-389 392 398 401 414-416 421-422 451-452 467 469-470 485-486 501',

  'etext.dll':[
    // process.ts: NewLC. ui.ts and text-formats.ts: formatting and layers.
    '77 87-88 110 112-113 116-118 120 122-123 274 276 281 284',
    // etext.ts: plain, global and rich text, including scalar CParaFormat.
    '29 31-35 38-40 57-61 67-69 72-75 78-79 82-86 97 111 146 152 154 163-164 168 178 182-186 188 191-194',
    '202 205-206 208 210 214 219-222 226 236-238 240-241 243-245 294-295 299-303 305 312 314 316 318 325',
    // etext.ts: MLayDoc and MFormatText thunks. #351 targets unhandled #239.
    '348-350 352-360 365-368',
  ].join(' '),
  // ui.ts: editor-owned text views.
  'form.dll':'159 163 167 181 234',
};
