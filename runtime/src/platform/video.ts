// Local clips only. The video layer is painted in logical MIDP coordinates.
export class VideoLayer {
  private clips = new Map<
    number,
    { element: HTMLVideoElement; url: string; serial: number; layout?: any; failed?: boolean }
  >();
  private frame = 0;
  constructor(private canvas: HTMLCanvasElement, private scale: () => number) {}
  command(c: any) {
    if (c.action === 'create') {
      const element = document.createElement('video'),
        url = URL.createObjectURL(new Blob([c.bytes], { type: 'video/mp4' }));
      element.playsInline = true;
      element.muted = true;
      const clip = { element, url, serial: c.serial, failed: false };
      this.clips.set(c.id, clip);
      const report = (extra: Record<string, unknown>) =>
        c.report?.({ id: c.id, serial: clip.serial, position: element.currentTime, ...extra });
      element.onplaying = () => report({ playing: true });
      element.onended = () => report({ ended: true });
      element.ontimeupdate = () => report({ playing: !element.paused });
      element.onerror = () => {
        report({ error: '浏览器无法解码视频' });
        clip.failed = true;
        this.paint();
      };
      element.onloadeddata = () => this.paint();
      element.src = url;
      return;
    }
    const clip = this.clips.get(c.id);
    if (!clip) return;
    const { element: v } = clip;
    if (c.serial !== undefined) clip.serial = c.serial;
    if (c.action === 'layout') clip.layout = c;
    if (c.action === 'close') {
      v.pause();
      v.onended = v.onplaying = v.ontimeupdate = null;
      v.onerror = null;
      v.onloadeddata = null;
      v.removeAttribute('src');
      v.load();
      URL.revokeObjectURL(clip.url);
      this.clips.delete(c.id);
    }
    if (c.action === 'stop') v.pause();
    if (c.action === 'start' || c.action === 'seek') v.currentTime = c.position;
    if (c.action === 'start') {
      if (clip.failed) {
        c.report?.({ id: c.id, serial: c.serial, error: '浏览器无法解码视频' });
        return;
      }
      v.loop = c.loops === -1;
      void v.play().catch(() => {
        if (v.error) clip.failed = true;
      });
    }
    this.paint();
  }
  paint() {
    for (const { layout: l, element: v, failed } of this.clips.values()) {
      if (!l?.visible) continue;
      const ctx = this.canvas.getContext('2d')!,
        s = this.scale();
      ctx.save();
      ctx.setTransform(s, 0, 0, s, 0, 0);
      if (v.readyState >= 2) ctx.drawImage(v, l.x, l.y, l.width, l.height);
      else if (failed) {
        ctx.fillStyle = '#152335';
        ctx.fillRect(l.x, l.y, l.width, Math.min(16,l.height));
        ctx.fillStyle = 'white';
        ctx.fillText('浏览器无法解码视频', l.x + 4, l.y + 12, l.width);
      }
      ctx.restore();
      if (!this.frame && !v.paused && !v.ended)
        this.frame = requestAnimationFrame(() => {
          this.frame = 0;
          this.paint();
        });
    }
  }
  dispose() {
    for (const id of this.clips.keys()) this.command({ id, action: 'close' });
    cancelAnimationFrame(this.frame);
  }
}
