import { createHash } from 'node:crypto'
import { strict as assert } from 'node:assert'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { createRecordingStreamHandlers } from '../../desktop/electron/recording-stream.ts'
import { fixture as makeFixture, mp3 } from './recording-directory-fixture.test-support.mjs'

const fixture = t => makeFixture(t, createRecordingStreamHandlers)

// 0.25s stereo silence generated with FFmpeg/libmp3lame at 44.1 kHz and 128 kbps.
// Its generated ID3v2 header and ID3v1 trailer both contain title=Fixture.
const ff = await readFile(new URL('./fixtures/synthetic-silence-id3.mp3', import.meta.url))
const start=10+ff.subarray(6,10).reduce((a,b)=>a*128+b,0)
const lead=ff.subarray(0,start),tag=ff.subarray(-128),audio=ff.subarray(start,-128),none=Buffer.alloc(0)
assert.equal(tag.toString('ascii',0,3),'TAG')
const concat=(...args)=>Buffer.concat(args)
function nativeStatus(events){
 const pending=new Set()
 let failure,who
 let directory = false
 for(const e of events){
  if (e.directory) { directory = Boolean(e.failed); continue }
  if(e.code==='recording_pending_frame')pending.add(e.recordingId)
  else{
   if(e.frameComplete||e.terminal)pending.delete(e.recordingId)
   if(e.failed){failure=e.code;who=e.recordingId}
   else if(e.frameComplete&&e.recordingId&&who===e.recordingId)failure=null
  }
 }
 return directory ? 'recording_directory_unavailable' : pending.size ? 'pending' : failure || 'ok'
}
async function drain(f,n=4){
 await f.pulse(31000)
 for(let i=0;i<n;i++)await f.pulse(2000)
}
function suffixFor(tail) {
  return ({
    none, id3v1: tag, tag127: tag.subarray(0, 127),
    frame83: mp3('D').subarray(0, 83), invalid128: Buffer.alloc(128),
  })[tail]
}

function finalIssues(tail, target, files, state, partial, reports) {
  if (tail === 'invalid128') return files.length ? ['invalidPublished'] : []
  const issues = []
  if (files.length !== 1 || files[0].interrupted || !files[0].data.equals(target)) issues.push('file')
  if (state !== 'ok') issues.push('state')
  if (!partial && reports.includes('recording_pending_frame')) issues.push('falseWarning')
  return issues
}

const methods=['online','offline31','drop-chunk','drop-publish','restart']
for(const header of [none,lead])for(const tail of ['none','id3v1','tag127','frame83','invalid128'])for(const network of methods){
 const ident=(header.length?'id3v2':'bare')+'/'+tail+'/'+network
 test(ident,async t=>{
  const f=await fixture(t)
  f.put(concat(header,audio.subarray(0,417)));await f.pulse()
  const suffix = suffixFor(tail)
  if(network==='offline31')f.offline(true)
  if(network==='drop-chunk')f.loseAck()
  if(network==='drop-publish')f.losePublish()
  f.put(concat(header,audio,suffix));await f.pulse()
  if(network==='restart')f.restart()
  if(network==='offline31')f.offline(false)
  await drain(f)
  const interim=await f.received(true),partial=['tag127','frame83','invalid128'].includes(tail)
  const interimState=nativeStatus(f.events)
  const issues=[]
  if(partial&&(interim.length||interimState!=='pending'))issues.push('partial')
  let target=audio
  if(tail==='tag127'||tail==='frame83'){
   if(tail==='frame83')target=concat(audio,mp3('D'))
   f.put(concat(header,target,tail==='tag127'?tag:none));await f.pulse();await drain(f)
  }
  await drain(f,2)
  const files=await f.received(true),state=nativeStatus(f.events)
  issues.push(...finalIssues(tail, target, files, state, partial, f.reports))
  const bytes=f.events.filter(e=>!e.failed).reduce((a,e)=>a+(e.bytes||0),0)
  if(bytes!==target.length)issues.push('bytes')
  t.diagnostic(JSON.stringify({ident,issues,bytes,interim:interim.length,interimState,published:files.length,attempts:f.publishedCount(),state,events:f.events.map(e=>e.code||[e.bytes,e.frameComplete])}))
  assert.deepEqual(issues,[])
 })
}
function validLongOutput(files, edit, altered) {
  if (edit !== 'append') return files.length === 0
  return files.length === 1 && files[0].data.equals(altered) && !files[0].interrupted
}

function beforeLongPulse(f, round, drop) {
  if (round === 26 && drop === 'offline') f.offline(true)
  if (round === 26 && drop === 'ack') f.loseAck()
  if (round === 27 && drop === 'reboot') f.restart()
  if (round === 29 && drop === 'offline') { f.offline(false); f.restart() }
}

for(const edit of ['append','middle','swap'])for(const drop of ['offline','ack','reboot']){
 const ident='long-60/'+edit+'/'+drop
 test(ident,async t=>{
  const f=await fixture(t),seed=mp3('A'.repeat(77*60+1))
  f.put(concat(lead,seed.subarray(0,417)));await f.pulse()
  let exact=0,missed=0
  for(let i=1;i<=60;i++){
    const boundary=(77*i+1)*417, last=f.accepted()
    beforeLongPulse(f, i, drop)
    f.put(concat(lead,seed.subarray(0,boundary)));await f.pulse()
    if(f.accepted()===boundary)exact++
    if((i<26||i>32)&&last===f.accepted())missed++
  }
  const before=f.accepted()
  const altered=concat(seed,mp3('D'))
  if(edit==='middle')mp3('X').copy(altered,500*417)
  if(edit==='swap')mp3('Y').copy(altered,500*417)
  const inode=edit==='swap'?'other':'original'
  f.put(concat(lead,altered,tag),undefined,inode);await f.pulse()
  if(drop==='reboot')f.restart()
  await drain(f,12)
  const files=await f.received(true)
  const valid = validLongOutput(files, edit, altered)
  const issues=[]
  if(!valid)issues.push('published')
  if(before!==seed.length||missed)issues.push('backlog')
  if(edit==='append'&&nativeStatus(f.events)!=='ok')issues.push('state')
  t.diagnostic(JSON.stringify({ident,issues,before,exact,missed,valid,state:nativeStatus(f.events),published:files.length,reports:f.reports.filter(Boolean)}))
  assert.deepEqual(issues,[])
 })
}
for(const fault of ['list','snapshot','read','version'])for(const plan of ['stop','restart','replace','long']){
 const ident=fault+'/'+plan
 test(ident,async t=>{
  const f=await fixture(t)
  const initial=concat(lead,mp3('A'))
  f.put(initial);await f.pulse()
  f.put(concat(initial,mp3('B')));await f.pulse()
  assert.equal(f.accepted(),834)
  const final=concat(lead,mp3('ABC'),tag)
  f.put(final);f.failOnce(fault);await f.pulse()
  const interrupted=(await f.received()).some(x=>x.interrupted)
  if(plan==='restart')f.restart()
  if(plan==='replace')f.put(concat(lead,mp3('XYZW'),tag),undefined,'new-id')
  await f.pulse(2000)
  if(plan==='long')for(let i=0;i<18;i++){
    f.put(concat(lead,mp3('ABC'+'D'.repeat(i+1))));await f.pulse()
  }
  const liveState=nativeStatus(f.events)
  if (plan !== 'replace' && fault === 'snapshot') {
    const progress = f.events.filter(e => e.bytes > 0).map(e => e.recordingId)
    assert.equal(new Set(progress).size, 1, 'retry retained the same recording ID')
  }
  if (plan !== 'replace' && ['list', 'version'].includes(fault)) {
    assert.deepEqual(f.events.filter(e => e.directory).map(e => [!!e.failed, e.epoch]), [[true, f.proof.epoch], [false, f.proof.epoch]])
  }
  await drain(f);await drain(f)
  const files=await f.received(true),stage=await f.received()
  const state=nativeStatus(f.events),issues=[]
  const exact=files.length===1&&files[0].data.equals(mp3(plan==='long'?'ABC'+'D'.repeat(18):'ABC'))
  if(plan==='replace'){
   if(files.length||stage.some(x=>x.data.includes(Buffer.from('XYZ'))||x.data.includes(Buffer.from('XXX'))))issues.push('unexpectedCopy')
  }else{
   if(!exact)issues.push('file')
   if(interrupted)issues.push('interrupted')
   if(state!=='ok')issues.push('state')
  }
  t.diagnostic(JSON.stringify({ident,issues,exact,published:files.map(x=>x.data.length),stage:stage.map(x=>[x.data.length,x.interrupted]),liveState,state,events:f.events.filter(e=>e.failed||e.frameComplete).map(e=>[e.code||'recovered',!!e.recordingId])}))
  assert.deepEqual(issues,[])
 })
}
for(const plan of ['split-tag','edited','replace','true-partial','resume','tag-nonframe']){
 test('boundary/'+plan,async t=>{
  const f=await fixture(t)
  const frames=mp3('M'.repeat(235))
  const id3=Buffer.alloc(96*1024-frames.length-42)
  id3.write('ID3');id3[3]=3;id3[8]=(id3.length-10)>>7;id3[9]=(id3.length-10)&127
  f.put(concat(id3,frames.subarray(0,417)));await f.pulse()
  f.loseAck()
  const partial=plan==='true-partial'||plan==='resume'
  const suffix=partial?mp3('D').subarray(0,127):plan==='tag-nonframe'?concat(tag,Buffer.alloc(1)):tag
  f.put(concat(id3,frames,suffix));await f.pulse()
  f.restart();await f.pulse(4000)
  if(plan==='edited'){const edit=Buffer.from(frames);mp3('Z').copy(edit,55*417);f.put(concat(id3,edit,mp3('E'),tag));await f.pulse()}
  if(plan==='replace'){f.put(concat(id3,mp3('X'.repeat(245)),tag),undefined,'new');await f.pulse()}
  await drain(f)
  if(plan==='resume'){f.put(concat(id3,frames,mp3('D'),tag));await f.pulse();await drain(f)}
  const files=await f.received(true)
  const ok=plan==='split-tag'||plan==='good'||plan==='resume'
  t.diagnostic(JSON.stringify({plan,published:files.map(x=>x.data.length),state:nativeStatus(f.events)}))
  if(ok){
    assert.equal(files.length,1)
    assert.ok(files[0].data.equals(plan==='resume'?concat(frames,mp3('D')):frames))
    assert.equal(nativeStatus(f.events),'ok')
  }else assert.equal(files.length,0)
 })
}
for(const plan of ['offline','lost-chunk','partial-then-clean','mixed']){
 test('active/'+plan,{ todo: 'P2: leave status pending until the quiet verification' },async t=>{
  const f=await fixture(t)
  f.put(concat(lead,mp3('A')));await f.pulse()
  if(plan==='offline')f.offline(true)
  if(plan==='lost-chunk')f.loseAck()
  const partial=plan==='partial-then-clean'||plan==='mixed'
  f.put(concat(lead,mp3('AB'),partial?mp3('C').subarray(0,77):none));await f.pulse()
  if(partial)await f.pulse(31000)
  if(plan==='mixed'){f.loseAck();f.restart()}
  f.offline(false)
  for(let i=0;i<35;i++){
    f.put(concat(lead,mp3('ABC'+'D'.repeat(i))));await f.pulse()
  }
  const active=nativeStatus(f.events)
  const exact=f.accepted()===37*417
  await drain(f)
  const state=nativeStatus(f.events)
  t.diagnostic(JSON.stringify({plan,active,exact,state,final:f.accepted(),events:f.events.filter(e=>e.failed||e.frameComplete).length}))
  assert.ok(exact);assert.equal(state,'ok');assert.equal(active,'ok','stale warning during ongoing successful appends')
 })
}
for(const dropped of ['none','chunk','publish']){
 test('concurrent/'+dropped,async t=>{
  const f=await fixture(t)
  const ids=['a.mp3','b.mp3']
  for(const id of ids)f.put(concat(lead,mp3('A')),id)
  await f.pulse()
  for(const id of ids)f.put(concat(lead,mp3('ABC'),tag.subarray(0,127)),id)
  await f.pulse();await drain(f)
  const warnings=f.events.filter(e=>e.code==='recording_pending_frame').map(e=>e.recordingId)
  assert.equal(new Set(warnings).size,2)
  f.restart()
  if(dropped==='chunk')f.loseAck()
  if(dropped==='publish')f.losePublish()
  f.put(concat(lead,mp3('ABCD'),tag),ids[0]);await f.pulse();await drain(f);await drain(f)
  const remain=nativeStatus(f.events)
  f.put(concat(lead,mp3('ABC'),tag),ids[1]);await f.pulse();await drain(f);await drain(f)
  const files=await f.received(true)
  const restored=f.events.filter(e=>e.frameComplete).map(e=>e.recordingId)
  t.diagnostic(JSON.stringify({dropped,remain,status:nativeStatus(f.events),restored:restored.length,publish:files.length}))
  assert.equal(remain,'pending')
  assert.deepEqual(files.map(x=>x.data.length).sort(),[1251,1668])
  assert.deepEqual(restored.sort(),warnings.sort())
  assert.equal(nativeStatus(f.events),'ok')
 })
}
for(const variant of ['mtime','header','tag','edited-audio','replacement','replayed-meta']){
 test('close/'+variant,async t=>{
  const f=await fixture(t)
  f.put(concat(lead,audio.subarray(0,417)));await f.pulse()
  const complete=concat(lead,audio,tag)
  if(variant==='replayed-meta')f.loseAck()
  f.put(complete);await f.pulse()
  assert.equal(f.accepted(),audio.length)
  const bytes=Buffer.from(complete)
  if(variant==='header'||variant==='replayed-meta')bytes[bytes.indexOf('Fixture')]^=1
  if(variant==='tag')bytes[bytes.length-125]^=1
  if(variant==='edited-audio')bytes[lead.length+952]^=1
  f.put(bytes,undefined,variant==='replacement'?'new-id':'original');await f.pulse()
  if(variant==='replayed-meta')f.restart()
  await drain(f);await drain(f)
  const output=await f.received(true)
  const expected=variant!=='edited-audio'&&variant!=='replacement'
  const exact=output.length===1&&output[0].data.equals(audio)
  t.diagnostic(JSON.stringify({variant,hasTitle:complete.indexOf('Fixture'),audioMatches:bytes.subarray(lead.length,-128).equals(audio),chunkCount:f.counts.chunk,expected,exact,published:output.length,events:f.reports.filter(Boolean)}))
  if(expected)assert.ok(exact)
  else assert.equal(output.length,0)
  assert.equal(f.counts.chunk,1)
 })
}

test('directory recovery after host restart does not clear an independent incomplete recording', async t => {
  const f = await fixture(t)
  f.put(mp3('A')); await f.pulse()
  f.put(concat(mp3('AB'), tag.subarray(0, 127))); await f.pulse(); await drain(f)
  assert.equal(nativeStatus(f.events), 'pending')
  f.failOnce('version'); await f.pulse()
  assert.equal(nativeStatus(f.events), 'recording_directory_unavailable')
  f.restart(); await f.pulse(); await f.pulse()
  assert.equal(nativeStatus(f.events), 'pending')
  assert.deepEqual(f.events.filter(event => event.directory).map(event => [Boolean(event.failed), event.epoch]),
    [[true, f.proof.epoch], [false, f.proof.epoch]])
  f.put(concat(mp3('AB'), tag)); await f.pulse(); await drain(f)
  assert.equal(nativeStatus(f.events), 'ok')
  assert.deepEqual(await f.received(true), [{ data: mp3('AB'), interrupted: false }])
})

const metadataPlans = [
  { label: 'mtime', allowed: true },
  { label: 'title', title: true, allowed: true },
  { label: 'title after restart', title: true, restart: true, allowed: true },
  { label: 'lost ACK after desktop write', title: true, afterWrite: true, restart: true, allowed: true },
  { label: 'edited pending audio', editAt: 955 },
  { label: 'edited acknowledged prefix', editAt: 512 },
  { label: 'same-name different identity', replacement: true },
  { label: 'invalid leading tag range', badHeader: true },
]

function alteredMetadata(complete, plan) {
  const source = Buffer.from(complete)
  if (plan.title) source[source.indexOf('Fixture')] ^= 1
  if (plan.editAt) source[lead.length + plan.editAt] ^= 1
  if (plan.badHeader) source[9] += 1
  return source
}

async function pendingAudio(f) {
  const rows = await f.transfers()
  return rows.find(row => row.pending)
}

for (const plan of metadataPlans) {
  test(`final pending fragment after equal-length change: ${plan.label}`, async t => {
    const f = await fixture(t)
    const firstTwoFrames = 835
    f.put(concat(lead, audio.subarray(0, 417))); await f.pulse()
    f.put(concat(lead, audio.subarray(0, firstTwoFrames))); await f.pulse()
    assert.equal(f.accepted(), firstTwoFrames)
    const complete = concat(lead, audio, tag)
    if (plan.afterWrite) f.loseAck()
    else f.offline(true)
    f.put(complete); await f.pulse()
    const before = await pendingAudio(f)
    assert.equal(before.offset, firstTwoFrames)
    assert.equal(before.pending.end, audio.length)
    const digest = createHash('sha256').update(audio.subarray(firstTwoFrames)).digest('hex')
    assert.equal(before.pending.digest, digest)
    const received = plan.afterWrite ? audio.length : firstTwoFrames
    assert.equal(f.accepted(), received)
    assert.deepEqual(await f.received(), [{ data: audio.subarray(0, received), interrupted: false }])
    f.offline(false)
    f.put(alteredMetadata(complete, plan), undefined, plan.replacement ? 'distinct inode' : 'original')
    if (plan.restart) f.restart()
    for (let i = 0; i < 60; i += 1) await f.pulse(2_000)
    const published = await f.received(true)
    t.diagnostic(JSON.stringify({ before: received, after: f.accepted(), published: published.map(file => file.data.length), sends: f.counts.chunk }))
    if (!plan.allowed) {
      assert.equal(f.accepted(), firstTwoFrames)
      assert.deepEqual(published, [])
      assert.equal(f.counts.chunk, 1)
      return
    }
    assert.deepEqual(published, [{ data: audio, interrupted: false }])
    assert.equal(await pendingAudio(f), undefined)
    assert.deepEqual(f.events.filter(event => event.bytes > 0).map(event => [event.bytes, event.recordingId]),
      [[firstTwoFrames, before.id], [audio.length - firstTwoFrames, before.id]])
    assert.equal(f.counts.chunk, 2)
    assert.deepEqual(f.events.filter(event => event.frameComplete).map(event => [event.bytes, event.recordingId]), [[0, before.id]])
  })
}

const receivedIntegrityPlans = [
  { label: 'same-length finalization, corrupt prefix', corrupt: 512, offline: true, title: true },
  { label: 'ordinary reconnect, corrupt prefix', corrupt: 512, offline: true },
  { label: 'lost ACK, corrupt pending block', corrupt: 1_700, lostAck: true },
  { label: 'still connected, publish must verify', corrupt: 1_700 },
  { label: 'normal retry, intact prefix', offline: true, title: true },
  { label: 'lost ACK, intact pending block', lostAck: true },
  { label: 'ordinary publish, intact recording' },
]
for (const plan of receivedIntegrityPlans) {
  test(`desktop staged bytes: ${plan.label}`, async t => {
    const f = await fixture(t)
    f.put(concat(lead, audio.subarray(0, 417))); await f.pulse()
    f.put(concat(lead, audio.subarray(0, 835))); await f.pulse()
    assert.equal(f.accepted(), 835)
    if (plan.offline) f.offline(true)
    if (plan.lostAck) f.loseAck()
    const complete = concat(lead, audio, tag)
    f.put(complete); await f.pulse()
    if (plan.title) f.put(alteredMetadata(complete, plan))
    if (plan.corrupt) await f.corruptStage(plan.corrupt)
    const before = f.counts.chunk
    f.offline(false)
    await drain(f, 60)
    const output = await f.received(true)
    const credited = f.events.reduce((total, event) => total + (event.bytes ?? 0), 0)
    t.diagnostic(JSON.stringify({ credited, transmitted: f.counts.chunk - before, published: output.length,
      firstMismatch: output[0]?.data.findIndex((byte, i) => audio[i] !== byte) }))
    if (plan.corrupt) {
      assert.equal(output.length, 0)
      assert.equal(f.counts.chunk, before)
      assert.ok(f.reports.includes('recording_conflict'))
      if (plan.lostAck || plan.offline) assert.equal(credited, 835)
      return
    }
    assert.deepEqual(output, [{ data: audio, interrupted: false }])
    assert.equal(f.counts.chunk, 2)
    assert.equal(credited, audio.length)
  })
}

test('a corrupt extended stage cannot overwrite the last verified playback snapshot', async t => {
  const f = await fixture(t)
  f.put(concat(lead, audio.subarray(0, 417))); await f.pulse()
  f.put(concat(lead, audio)); await f.pulse(); await drain(f)
  assert.deepEqual(await f.received(true), [{ data: audio, interrupted: false }])
  f.put(concat(lead, audio, mp3('Z'), tag)); await f.pulse()
  assert.equal(f.accepted(), audio.length + 417)
  await f.corruptStage(1_700)
  await drain(f)
  assert.ok(f.reports.includes('recording_conflict'))
  assert.deepEqual(await f.received(true), [{ data: audio, interrupted: false }])
})
