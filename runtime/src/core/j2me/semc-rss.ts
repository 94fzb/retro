import type { PhoneFiles } from '../../platform/j2me';
// Original compact artwork for the optional SEMC firmware RSS directory.
const images = [
  'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAh0lEQVR4nJ2TwQ2AIAxFfxkBjjonzKBz4lFX0IsQbFMo/qQJgfb1pymEV+e23JhQSAcBALXFPuZP0rWvQwi1nTnAAqKe9RaoQboAC8iNinvdBcDHXEOD8DfVgRXieEIJDcKlOtAg/L47RIsTMcRZVUApnoWIVR7tvwAA8z+xKKSDXDn8KQaAB0YOSOpZRNHnAAAAAElFTkSuQmCC',
  'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAa0lEQVR4nGNgGPKAkYGBgUHBtfL//fbnJGlUrJRkeLC7nZGJgYGB4X77cwbFSkmSNMMsZIIJEmsIsmYUA5ANwWUQumYMA2CGYHMNNs1YDUB3DT7NeA1ANgRfDOE1AGYIPkDQAEKAYgOGAQAAiqAvrl/93FIAAAAASUVORK5CYII=',
  'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAa0lEQVR4nGNgGPKAkYGBgUHBtfL/lOZ4kjTm1C5keLC7nZGJgYGBYUpzPENO7UKSNMMsZIIJEmsIsmYUA5ANwWUQumYMA2CGYHMNNs1YDUB3DT7NeA1ANgRfDOE1AGYIPkDQAEKAYgOGAQAACVguAPfLpJEAAAAASUVORK5CYII=',
  'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAN0lEQVR4nGNgGPKAkYGBgeHzBqf/uBTwBuxjxGcAE1Vc8P9WIk4X4NWsNp+RYheMGjAYDBgGAAAL8ggT2M1ElgAAAABJRU5ErkJggg==',
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAFACAYAAAB9Zhb0AAAAM0lEQVR4nGPQSFn4n4mBgYEBD/H/Px7Z/3hlKTeAsPEDagCtvT8afqPhNxp+o+E3SA0AADFZfjFgKkveAAAAAElFTkSuQmCC',
  'iVBORw0KGgoAAAANSUhEUgAAAAMAAAAQCAYAAADTasWKAAAAH0lEQVR4nGMs2/zmPwMUsPz9+5eBRpw/f/7QymhkDgBJ1C/IPAeZIwAAAABJRU5ErkJggg==',
  'iVBORw0KGgoAAAANSUhEUgAAAAMAAAAWCAYAAAAFMyaXAAAAJElEQVR4nGMs2/zmPwMUsPz794+BCM7fv3+JUUaOHhoaTYYeAADDQd3EJVj5AAAAAElFTkSuQmCC',
  'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAdklEQVR4nMVS2w2AIBBrnU+2wKlkC9yvfp3hcRhITOwXXPrIXQr8DdpDkpaEJKvBrEFUVsndVlKjsgDgwPXMlgwMJ/Z1A0tPDNXuUwYm9tAZtOTy36Z3Bkb2Ej0x0PSAJGfExnVXSAwcpb3CK9LoeCX3uyr/hhvJx0ZWKD4TiAAAAABJRU5ErkJggg==',
];
export function rssDefaults(root: string) {
  const base = 'file:///javaapp:/rss/';
  const data = new TextEncoder().encode(
    `<properties><default_path>${base}</default_path><storage_path>${base}</storage_path><opml_path>${base}</opml_path><opml_path_mem_stick_1>file:///MemoryCard/</opml_path_mem_stick_1><opml_path_mem_stick_2>file:///MemoryCard/</opml_path_mem_stick_2><micro_locale>zh-ZS</micro_locale><accept_language>zh-ZS</accept_language><user_agent>Retro</user_agent><feed_limit>30</feed_limit><language_set>app_store</language_set></properties>`
  );
  const attrs = { hidden: false, readable: true, writable: true, modified: 0 };
  const files: PhoneFiles = {
    [root]: { ...attrs, directory: true },
    [root + '/images']: { ...attrs, directory: true },
    [root + '/properties.xml']: { ...attrs, directory: false, data },
  };
  const icons: Record<string, number> = {
    dummyIcon_7: 0, popmenu_1_1pxW: 5,
    'NR_bg_1x320px_2-0': 4,
    iconOnline: 0,
    iconOpmlFeeds: 0,
    icon_read_1: 2,
    icon_unread_1: 1,
    iconCategoryO: 3,
    iconCategoryC: 3,
    iconMark: 7,
    iconMarkPartial: 7,
    icon_checkBox: 7,
  };
  for (const end of ['Left', 'Middle', 'Right']) {
    icons['NR-small-wing' + end] = 5;
    icons['NR-large-wing' + end] = 6;
  }
  for (const [name, i] of Object.entries(icons))
    files[root + '/images/' + name] = {
      ...attrs,
      directory: false,
      data: Uint8Array.from(atob(images[i]), (c) => c.charCodeAt(0)),
    };
  return files;
}
