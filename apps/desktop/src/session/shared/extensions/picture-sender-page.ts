/**
 * @@@picture-video - Every watched picture leaves a computer as WebRTC video. A source still hands over still frames (a
 * page's screencast, an App's publications); this script, in a blank page of a browser (a Gugu server's headless
 * Chromium, a desktop's hidden window), draws each on a canvas and sends the canvas to every viewer of that source over
 * its own peer connection.
 *
 * Which frame a viewer sees is told beside the video, on a data channel: the RTP timestamp of each encoded picture and the
 * source frame drawn on it. Input and decorations then name source frames, as the source does.
 */
export const PICTURE_SENDER_SCRIPT = `(() => {
  if (window.guguPictures) return true;
  const streams = new Map(), viewers = new Map();
  let events = [], wake;
  const say = event => { events.push(event); wake?.(); wake = undefined; };
  const transform = URL.createObjectURL(new Blob(['onrtctransform = event => event.transformer.readable.pipeThrough(new TransformStream({ transform(frame, out) { postMessage(frame.getMetadata().rtpTimestamp ?? frame.timestamp); out.enqueue(frame); } })).pipeTo(event.transformer.writable)'], { type: 'text/javascript' }));
  // A canvas sends a picture only when painted, and an encoder drops some, most of all while a connection warms up: once
  // 100 ms pass with no new one, the latest is painted again until every viewer says it has shown it. Its source waits for
  // that before capturing the next.
  const again = stream => {
    if (!stream.frame || ![...stream.viewers].some(viewer => viewers.get(viewer).shown < stream.frame.sequence)) return;
    stream.context.globalAlpha = 0; stream.context.fillRect(0, 0, 1, 1); stream.context.globalAlpha = 1; stream.track.requestFrame();
  };
  const streamOf = id => {
    let stream = streams.get(id);
    if (stream) return stream;
    const canvas = document.createElement('canvas'), context = canvas.getContext('2d');
    const media = canvas.captureStream(0);
    stream = { canvas, context, media, track: media.getVideoTracks()[0], frame: null, turn: Promise.resolve(), viewers: new Set() };
    streams.set(id, stream);
    return stream;
  };
  const leave = viewer => {
    const peer = viewers.get(viewer);
    if (!peer) return;
    viewers.delete(viewer);
    peer.stream.viewers.delete(viewer);
    peer.worker.terminate();
    peer.connection.close();
  };
  window.guguPictures = {
    draw(id, frame, data) {
      const stream = streamOf(id);
      // In order: an earlier picture that decodes slowly never replaces a later one.
      return stream.turn = stream.turn.then(async () => {
        const picture = await createImageBitmap(await (await fetch('data:' + frame.mime + ';base64,' + data)).blob());
        if (streams.get(id) !== stream) return;
        if (stream.canvas.width !== picture.width || stream.canvas.height !== picture.height) { stream.canvas.width = picture.width; stream.canvas.height = picture.height; }
        stream.context.drawImage(picture, 0, 0);
        picture.close();
        stream.frame = { sequence: frame.sequence, width: frame.width, height: frame.height, target: frame.target };
        stream.track.requestFrame();
        clearInterval(stream.still);
        stream.still = setInterval(() => again(stream), 100);
      });
    },
    async offer(id, viewer, iceServers) {
      leave(viewer);
      const stream = streamOf(id), connection = new RTCPeerConnection({ iceServers });
      const sender = connection.addTrack(stream.track, stream.media);
      const channel = connection.createDataChannel('frames');
      const worker = new Worker(transform);
      worker.onmessage = event => { if (stream.frame && channel.readyState === 'open') channel.send(JSON.stringify({ rtp: event.data >>> 0, ...stream.frame })); };
      sender.transform = new RTCRtpScriptTransform(worker, {});
      const codecs = RTCRtpSender.getCapabilities('video').codecs;
      connection.getTransceivers()[0].setCodecPreferences([...codecs.filter(c => c.mimeType === 'video/H264'), ...codecs.filter(c => c.mimeType !== 'video/H264')]);
      const peer = { stream, connection, worker, shown: 0 };
      viewers.set(viewer, peer);
      stream.viewers.add(viewer);
      connection.onicecandidate = event => { if (event.candidate) say({ viewer, candidate: event.candidate.toJSON() }); };
      connection.onconnectionstatechange = async () => {
        if (connection.connectionState === 'failed') say({ viewer, failed: true });
        if (connection.connectionState !== 'connected') return;
        const stats = await connection.getStats();
        for (const report of stats.values()) {
          if (report.type !== 'transport') continue;
          const pair = stats.get(report.selectedCandidatePairId);
          const relayed = [pair?.localCandidateId, pair?.remoteCandidateId].some(id => stats.get(id)?.candidateType === 'relay');
          say({ viewer, route: relayed ? 'relay' : 'direct' });
        }
      };
      // The viewer says which frame it has shown: its source captures the next at the viewer's pace.
      channel.onmessage = event => { peer.shown = Number(event.data); say({ viewer, shown: peer.shown }); };
      await connection.setLocalDescription(await connection.createOffer());
      // Text must stay readable: a slow link lowers the frame rate, never the size.
      const parameters = sender.getParameters();
      parameters.degradationPreference = 'maintain-resolution';
      await sender.setParameters(parameters);
      return connection.localDescription.sdp;
    },
    async answer(viewer, sdp) { await viewers.get(viewer)?.connection.setRemoteDescription({ type: 'answer', sdp }); },
    async ice(viewer, candidate) { await viewers.get(viewer)?.connection.addIceCandidate(candidate); },
    leave,
    close(id) {
      const stream = streams.get(id);
      if (!stream) return;
      for (const viewer of [...stream.viewers]) leave(viewer);
      clearInterval(stream.still);
      stream.track.stop();
      streams.delete(id);
    },
    /** What happened since the last call; waits until something has. */
    async next() {
      if (!events.length) await new Promise(resolve => { wake = resolve; });
      return events.splice(0);
    },
  };
  return true;
})()`;
