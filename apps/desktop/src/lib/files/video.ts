/**
 * The phone's and the page's video work, on the platform's own codecs (WebCodecs) through mediabunny: the smaller copy an
 * album video is sent as, a video's picture size, and the frame it is shown by.
 */
/** 720p, either way up: what phone encoders take (a 1280 square is refused by some). */
const MAX_LONG_EDGE = 1280
const MAX_SHORT_EDGE = 720
const MAX_FRAME_RATE = 30
const BITS_PER_PIXEL = 0.1
/**
 * H.264 Constrained Baseline, level 3.1 (720p at 30 fps). Android guarantees only Baseline encoding, and some of
 * its encoders lack the High profile mediabunny would ask for, so the profile is named here.
 */
const H264 = 'avc1.42e01f'
/** Past the black frames many recordings open with. */
const POSTER_AT_SECONDS = 1

const even = (value: number) => Math.max(2, Math.round(value / 2) * 2)

/** A video read a part at a time (`end` excluded): only what is asked of it leaves where it is kept. */
export type RangedVideo = { size: number; read: (start: number, end: number) => Promise<Uint8Array> }

async function openVideo(file: Blob | RangedVideo) {
  const media = await import('mediabunny')
  const source = file instanceof Blob ? new media.BlobSource(file)
    // Reads ahead as from a disk, in small steps: nothing streams on past what was asked.
    : new media.CustomSource({ getSize: () => file.size, read: file.read, prefetchProfile: 'fileSystem' })
  const input = new media.Input({ source, formats: media.ALL_FORMATS })
  const track = await input.getPrimaryVideoTrack()
  if (!track) { input.dispose(); throw new Error('The file has no video track') }
  return { media, input, track }
}

/**
 * The copy an album video is sent as: MP4 with H.264 video and AAC audio, at most 720p and 30 fps, without
 * the recording's metadata (where and on what it was taken). Throws when this device cannot convert it; it is then not sent
 * compressed (Original sends the file as it is).
 */
export async function compressVideo(file: File): Promise<File> {
  const { media, input, track } = await openVideo(file)
  try {
    const [width, height, stats] = await Promise.all([track.getDisplayWidth(), track.getDisplayHeight(), track.computePacketStats(120)])
    const scale = Math.min(1, MAX_LONG_EDGE / Math.max(width, height), MAX_SHORT_EDGE / Math.min(width, height))
    const size = { width: even(width * scale), height: even(height * scale) }
    const frameRate = Math.min(MAX_FRAME_RATE, stats.averagePacketRate || MAX_FRAME_RATE)
    const target = new media.BufferTarget()
    // No metadata is written: the recording's (where and on what it was taken) stays behind.
    const output = new media.Output({ format: new media.Mp4OutputFormat({ fastStart: 'in-memory' }), target })
    // Never more than the recording itself spent.
    const bitrate = Math.round(Math.min(size.width * size.height * frameRate * BITS_PER_PIXEL, stats.averageBitrate || Infinity))
    const picture = new media.VideoSampleSource({ codec: 'avc', fullCodecString: H264, bitrate, transform: { ...size, fit: 'fill', frameRate } })
    output.addVideoTrack(picture)
    // The sound is copied or re-encoded to AAC by the library's conversion, into the same output.
    const sound = await input.getPrimaryAudioTrack() && await media.Conversion.init({
      input, output, composable: true, trim: { start: 0 }, video: { discard: true }, audio: { codec: 'aac' }, showWarnings: false,
    })
    // Never send a video that lost its sound on the way.
    const lost = sound ? sound.discardedTracks.find(({ track: dropped, reason }) => dropped.type === 'audio' && !reason.startsWith('max_track_count')) : undefined
    if (sound && (!sound.isValid || lost)) throw new Error(`This device cannot convert the video's sound${lost ? ` (${lost.reason})` : ''}`)
    await output.start()
    await Promise.all([
      (async () => {
        for await (const frame of new media.VideoSampleSink(track).samples(0)) {
          try { await picture.add(frame) } finally { frame.close() }
        }
        picture.close()
      })(),
      sound ? sound.execute() : undefined,
    ])
    await output.finalize()
    if (!target.buffer) throw new Error('The video conversion wrote nothing')
    return new File([target.buffer], (file.name || 'video').replace(/\.[^.]+$/, '') + '.mp4', { type: 'video/mp4', lastModified: file.lastModified })
  } finally { input.dispose() }
}

export type VideoSize = { width: number; height: number }

/** A video's picture as it is shown (rotation applied); undefined when this device cannot read the file. */
export async function videoSize(file: Blob): Promise<VideoSize | undefined> {
  try {
    const { input, track } = await openVideo(file)
    try { return { width: await track.getDisplayWidth(), height: await track.getDisplayHeight() } }
    finally { input.dispose() }
  } catch { return undefined }
}

/**
 * The frame a video is shown by, as a canvas no wider than `maxWidth`: from about a second in, past the black frames many
 * recordings open with. A video read a part at a time is shown by its opening frame instead, the one that costs least to
 * read (a second of a phone's recording is megabytes, and some files tell their length only at their end).
 */
export async function videoFrame(file: Blob | RangedVideo, maxWidth: number): Promise<HTMLCanvasElement | OffscreenCanvas> {
  const { media, input, track } = await openVideo(file)
  try {
    const [width, start] = await Promise.all([track.getDisplayWidth(), track.getFirstTimestamp()])
    const after = file instanceof Blob ? Math.min(POSTER_AT_SECONDS, (await track.computeDuration() - start) / 2) : 0
    const sink = new media.CanvasSink(track, { width: Math.min(maxWidth, width) })
    const frame = await sink.getCanvas(start + after)
    if (!frame) throw new Error('The video has no frame to show')
    return frame.canvas
  } finally { input.dispose() }
}
