/* Sequence time drives video and clip-local Web Audio gain envelopes. */
(() => {
 let running=false,anchorTime=0,anchorCursor=0,request=null,inTick=false,muted=false,preparing=false,generation=0,context=null,master=null,anchorAudioTime=0,useAudioClock=false;
 const audio=new Map(),player=$("player");
 const isRunning=()=>running;
 function button(){ $("play").textContent=running||!player.paused?'Ⅱ':'▶'; }
 function audioGraph(){
  if(context)return context;const Constructor=window.AudioContext||window.webkitAudioContext;if(!Constructor)throw Error('This browser cannot preview audio automation.');
  context=new Constructor({sampleRate:48000});master=context.createGain();master.gain.value=muted?0:1;master.connect(context.destination);return context;
 }
 function quiet(record){record.media.pause();record.signature=null;if(context){record.gain.gain.cancelScheduledValues(context.currentTime);record.gain.gain.setValueAtTime(0,context.currentTime);}}
 function recordFor(c){
  let record=audio.get(c.id);const url='/api/media/'+encodeURIComponent(c.source.assetId);
  if(!record){const ctx=audioGraph(),media=new Audio(),source=ctx.createMediaElementSource(media),gain=ctx.createGain();gain.gain.value=0;source.connect(gain);gain.connect(master);media.preload='auto';media.volume=1;media.muted=false;record={media,source,gain,signature:null,url};audio.set(c.id,record);
   const ready=()=>{const current=state?.project?.clips.find(x=>x.id===c.id);if(current&&cursor<seconds(current.startTick)&&media.readyState>0&&!media.seeking&&Math.abs(media.currentTime-seconds(current.source.trimInTick||0))>.001){media.currentTime=seconds(current.source.trimInTick||0);return;}if(running&&!preparing&&mode==='source')syncAudio();};media.addEventListener('loadeddata',ready);media.addEventListener('seeked',ready);
   media.addEventListener('error',()=>{quiet(record);if(running)toast('Audio preview could not load this source.');});media.src=url;
  }else if(record.url!==url){quiet(record);record.url=url;record.media.src=url;}
  return record;
 }
 function active(c){return c.type==='audio'&&!state.project.tracks.find(t=>t.id===c.trackId)?.muted&&cursor>=seconds(c.startTick)&&cursor<seconds(c.startTick+c.durationTicks);}
 function syncAudio(force=false){
  if(!state)return;const activeIds=new Set(),present=new Set(state.project.clips.filter(c=>c.type==='audio').map(c=>c.id));
  for(const c of state.project.clips){if(!active(c))continue;activeIds.add(c.id);const record=recordFor(c),media=record.media,desired=seconds(c.source.trimInTick||0)+cursor-seconds(c.startTick);
   if(!running||preparing||mode!=='source'){quiet(record);continue;}
   if(media.readyState<2||media.seeking){record.signature=null;record.gain.gain.cancelScheduledValues(context.currentTime);record.gain.gain.setValueAtTime(0,context.currentTime);continue;}
   if(Math.abs(media.currentTime-desired)>.06){quiet(record);media.currentTime=Math.max(0,desired);continue;}
   const signature=JSON.stringify([c.source,c.startTick,c.durationTicks,c.audio||{}]);
   if(force||record.signature!==signature||media.paused){window.emeAudioEnvelope.schedule(record.gain.gain,c.audio,Math.round((cursor-seconds(c.startTick))*120000),context.currentTime,context.sampleRate,c.durationTicks);record.signature=signature;}
   if(media.paused&&!record.playingPromise){record.playingPromise=media.play().catch(e=>{if(running)toast(e.message)}).finally(()=>{record.playingPromise=null});}
  }
  for(const [id,record]of audio){if(!activeIds.has(id))quiet(record);if(!present.has(id)){record.source.disconnect();record.gain.disconnect();record.media.src='';record.media.load();audio.delete(id);}}
 }
 function waitForMedia(record,desired){
  const media=record.media;return new Promise((resolve,reject)=>{
   const timer=setTimeout(()=>finish(Error('Audio source did not become ready for playback.')),15000);
   function finish(error){clearTimeout(timer);for(const event of ['loadeddata','seeked','canplay','error'])media.removeEventListener(event,check);error?reject(error):resolve();}
   function check(){if(media.error){finish(Error('Audio source unavailable.'));return;}if(media.readyState<2)return;if(media.seeking)return;if(Math.abs(media.currentTime-desired)>.001){media.currentTime=Math.max(0,desired);return;}finish();}
   for(const event of ['loadeddata','seeked','canplay','error'])media.addEventListener(event,check);check();
  });
 }
 function pause(){generation++;running=false;preparing=false;if(request)cancelAnimationFrame(request);request=null;player.pause();for(const record of audio.values())quiet(record);window.emeCompositor?.stop();button();}
 function tick(now){
  if(!running)return;if(mode!=='source'){running=false;for(const record of audio.values())quiet(record);button();return;}const end=seconds(state.project.timebase.durationTicks),at=anchorCursor+(useAudioClock?context.currentTime-anchorAudioTime:(now-anchorTime)/1000);inTick=true;seek(Math.min(at,end));inTick=false;
  if(at>=end){pause();return;}player.muted=true;if(activeClip&&player.paused)player.play().catch(()=>{});syncAudio();button();request=requestAnimationFrame(tick);
 }
 async function play(){
  if(!state)return;if(mode==='media'&&mediaPreview?.type==='image')return;
  if(mode!=='source'){pause();player.muted=muted;player.play().catch(e=>toast(e.message));return;}
  const end=seconds(state.project.timebase.durationTicks);if(cursor>=end-.001)seek(0);running=true;preparing=true;const current=++generation;button();player.muted=true;
  try{
   const initial=state.project.clips.filter(active),audible=state.project.clips.filter(c=>c.type==='audio'&&!state.project.tracks.find(t=>t.id===c.trackId)?.muted);if(audible.length){const ctx=audioGraph();await ctx.resume();for(const c of audible){const record=recordFor(c);if(cursor<seconds(c.startTick)&&record.media.readyState>0&&!record.media.seeking)record.media.currentTime=seconds(c.source.trimInTick||0);}await Promise.all(initial.map(c=>waitForMedia(recordFor(c),seconds(c.source.trimInTick||0)+cursor-seconds(c.startTick))));}
   if(current!==generation||!running)return;preparing=false;anchorTime=performance.now();anchorCursor=cursor;useAudioClock=audible.length>0;anchorAudioTime=context?.currentTime||0;syncAudio(true);if(activeClip)player.play().catch(()=>{});button();request=requestAnimationFrame(tick);
  }catch(e){if(current===generation){pause();toast(e.message);}}
 }
 function seeked(){if(preparing){pause();return;}if(running&&!inTick){anchorTime=performance.now();anchorAudioTime=context?.currentTime||0;anchorCursor=cursor;syncAudio(true);}else if(!running)for(const record of audio.values())quiet(record);}
 $("play").onclick=()=>{if(running||!player.paused)pause();else play();};
 $("mute").onclick=()=>{muted=!muted;player.muted=mode==='source'?true:muted;if(master)master.gain.setValueAtTime(muted?0:1,context.currentTime);$("mute").textContent=muted?'×':'♪';$("mute").setAttribute('aria-pressed',String(muted));};
 player.onplay=button;player.onpause=button;player.ontimeupdate=()=>{if(mode==='source')return;if(mode==='export')cursor=player.currentTime;updateOverlay();};player.onended=()=>{if(mode!=='source')button();};
 window.addEventListener('pagehide',()=>{pause();if(context)context.close().catch(()=>{});});document.addEventListener('visibilitychange',()=>{if(document.hidden)pause();});
 window.emePlayback={pause,play,isRunning,seeked,audioStatus:()=>({running,preparing,muted,sampleRate:context?.sampleRate,contextTime:context?.currentTime,masterGain:master?.gain.value,clips:[...audio].map(([clipId,r])=>({clipId,time:r.media.currentTime,paused:r.media.paused,gain:r.gain.gain.value,ready:r.media.readyState}))})};
})();
