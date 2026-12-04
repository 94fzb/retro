export type FullscreenMode = 'off' | 'native' | 'page';

/** The host styles its player for page mode and keeps its canvas mounted in all modes. */
export function createFullscreenController(element: HTMLElement, onChange: (mode: FullscreenMode) => void) {
  const doc = element.ownerDocument;
  let mode: FullscreenMode = 'off';
  let disposed = false, entering = false, wanted = false;

  function change(next: FullscreenMode) {
    if (mode === next || disposed) return;
    mode = next;
    onChange(next);
  }

  async function leaveNative() {
    if (doc.fullscreenElement === element) await doc.exitFullscreen();
  }

  function sync() {
    if (doc.fullscreenElement === element) {
      if (wanted) change('native');
    } else if (mode === 'native' || (mode === 'page' && doc.fullscreenElement)) {
      wanted = false;
      change('off');
    }
  }
  doc.addEventListener('fullscreenchange', sync);

  async function exit() {
    wanted = false;
    if (mode === 'page') change('off');
    await leaveNative();
    sync();
  }
  function escape(event: KeyboardEvent) {
    if (event.key !== 'Escape' || event.defaultPrevented || mode === 'off') return;
    event.preventDefault();
    void exit().catch(sync);
  }
  doc.addEventListener('keydown', escape);

  return {
    async enter() {
      if (disposed || entering || mode !== 'off' || !element.isConnected) return;
      wanted = entering = true;
      try {
        if (element.requestFullscreen && doc.fullscreenEnabled !== false) {
          try {
            await element.requestFullscreen();
          } catch {
            // Embedding policy or the browser may deny native fullscreen.
          }
        }
        if (!wanted || disposed || !element.isConnected) await leaveNative();
        else if (doc.fullscreenElement === element) change('native');
        else if (!doc.fullscreenElement) change('page');
      } finally {
        entering = false;
      }
    },
    exit,
    dispose() {
      disposed = true;
      wanted = false;
      doc.removeEventListener('fullscreenchange', sync);
      doc.removeEventListener('keydown', escape);
      void leaveNative().catch(() => {});
    },
  };
}
