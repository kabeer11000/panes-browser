/**
 * The camera mirrored for websites (Settings, Mirror camera): what a page gets from getUserMedia is flipped left to
 * right, as a mirror shows you, so the page's preview and what others in a call see match how you see yourself.
 * Each video frame is drawn flipped on an OffscreenCanvas between Chromium's MediaStreamTrackProcessor and
 * MediaStreamTrackGenerator; audio passes as it is. The mirrored track stands in for the camera's: stopping it stops
 * the camera, the camera ending ends it, and its settings, capabilities and constraints are the camera's. Installed
 * after the capture shim (shared/capture.ts), so that shim still sees, and can stop, the camera itself.
 *
 * Self-contained (no imports or outer names): Electron runs it from its source text in the page's world.
 */
export function mirrorShim(
  bridge: { mirror: () => Promise<boolean> },
  g: typeof globalThis = globalThis
): void {
  const proto = g.MediaDevices?.prototype
  type Proc = new (o: { track: MediaStreamTrack }) => { readable: ReadableStream<VideoFrame> }
  type Gen = new (o: {
    kind: 'video'
  }) => MediaStreamTrack & { writable: WritableStream<VideoFrame> }
  const w = g as unknown as { MediaStreamTrackProcessor?: Proc; MediaStreamTrackGenerator?: Gen }
  const Processor = w.MediaStreamTrackProcessor
  const Generator = w.MediaStreamTrackGenerator
  if (!proto?.getUserMedia || !Processor || !Generator || !g.OffscreenCanvas || !g.VideoFrame)
    return

  const flipped = (camera: MediaStreamTrack): MediaStreamTrack => {
    const out = new Generator({ kind: 'video' })
    let canvas: OffscreenCanvas | null = null
    let ctx: OffscreenCanvasRenderingContext2D | null = null
    const flip = new g.TransformStream<VideoFrame, VideoFrame>({
      transform(frame, ctl) {
        const width = frame.displayWidth
        const height = frame.displayHeight
        if (!canvas || canvas.width !== width || canvas.height !== height) {
          canvas = new g.OffscreenCanvas(width, height)
          ctx = canvas.getContext('2d')
        }
        if (!ctx) return ctl.enqueue(frame)
        ctx.setTransform(-1, 0, 0, 1, width, 0)
        ctx.drawImage(frame, 0, 0)
        const next = new g.VideoFrame(canvas, { timestamp: frame.timestamp })
        frame.close()
        ctl.enqueue(next)
      }
    })
    new Processor({ track: camera }).readable
      .pipeThrough(flip)
      .pipeTo(out.writable)
      .catch(() => undefined)
    // it stands in for the camera: stopping one stops the other, and it answers as the camera does
    const stop = out.stop.bind(out)
    out.stop = (): void => {
      camera.stop()
      stop()
    }
    camera.addEventListener('ended', () => {
      stop()
      out.dispatchEvent(new Event('ended'))
    })
    out.getSettings = () => camera.getSettings()
    out.getConstraints = () => camera.getConstraints()
    if (camera.getCapabilities) out.getCapabilities = () => camera.getCapabilities()
    out.applyConstraints = (c?: MediaTrackConstraints) => camera.applyConstraints(c)
    return out
  }

  const original = proto.getUserMedia
  proto.getUserMedia = async function (
    this: MediaDevices,
    constraints?: MediaStreamConstraints
  ): Promise<MediaStream> {
    // asked of main alongside the camera, not after it: with main busy (pages loading) that answer came late, and the
    // page waited for it with its camera already open. No answer (the page is going away): the camera as it is.
    const asked = constraints?.video ? bridge.mirror().catch(() => false) : null
    const stream = await original.call(this, constraints)
    if (!asked || stream.getVideoTracks().length === 0) return stream
    const on = await asked
    if (!on) return stream
    return new g.MediaStream(stream.getTracks().map((t) => (t.kind === 'video' ? flipped(t) : t)))
  }
}
