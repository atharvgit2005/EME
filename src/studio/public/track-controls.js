/* Track management uses the same revision-checked, undoable edit path as timeline gestures. */
(() => {
  const dialog = document.getElementById('tracks-dialog');
  let selected = null, lastKey = '';
  const esc = value => escape(String(value ?? ''));
  const busy = () => !!(working || state?.busy || state?.proposal);
  function render(force = false) {
    if (!dialog.open || !state) return;
    const p=state.project, key=JSON.stringify([p.revision,busy()]);
    if (!force && key===lastKey) return;
    lastKey=key;
    const tracks=[...p.tracks].sort((a,b)=>a.kind===b.kind?b.zIndex-a.zIndex:a.kind==='visual'?-1:1);
    const visuals=tracks.filter(t=>t.kind==='visual');
    document.getElementById('tracks-list').innerHTML=tracks.map(t=>{
      const count=p.clips.filter(c=>c.trackId===t.id).length, i=visuals.indexOf(t), disabled=busy()?'disabled':'';
      return `<article class="track-manager-row ${t.id===selected?'selected':''}" data-manager-track="${esc(t.id)}"><span class="track-manager-kind">${t.kind==='audio'?'♫ Audio':'▣ Visual'} · ${count} clip${count===1?'':'s'}</span><label>Track name<input data-track-name="${esc(t.id)}" maxlength="100" value="${esc(t.name||t.id)}" ${disabled||t.locked?'disabled':''}></label><div class="track-manager-actions"><button data-track-save="${esc(t.id)}" ${disabled||t.locked?'disabled':''}>Rename</button><button data-track-up="${esc(t.id)}" ${disabled||t.locked||i<=0?'disabled':''} title="Move visual layer up">↑</button><button data-track-down="${esc(t.id)}" ${disabled||t.locked||i<0||i===visuals.length-1?'disabled':''} title="Move visual layer down">↓</button><button data-track-lock="${esc(t.id)}" ${disabled}>${t.locked?'Unlock':'Lock'}</button><button data-track-output="${esc(t.id)}" ${disabled||t.locked?'disabled':''}>${t.muted?'Enable':'Mute'}</button><button data-track-remove="${esc(t.id)}" ${disabled||t.locked||count?'disabled':''} title="Only empty, unlocked tracks can be removed">Remove empty</button></div></article>`;
    }).join('')||'<p class="muted">No tracks yet. Add a visual or audio track below.</p>';
    for(const el of dialog.querySelectorAll('[data-track-save]'))el.onclick=()=>run({action:'track',trackId:el.dataset.trackSave,name:[...dialog.querySelectorAll('[data-track-name]')].find(x=>x.dataset.trackName===el.dataset.trackSave).value});
    for(const el of dialog.querySelectorAll('[data-track-up],[data-track-down]'))el.onclick=()=>run({action:'reorder_track',trackId:el.dataset.trackUp||el.dataset.trackDown,direction:el.dataset.trackUp?'up':'down'});
    for(const el of dialog.querySelectorAll('[data-track-lock]'))el.onclick=()=>{const t=p.tracks.find(t=>t.id===el.dataset.trackLock);run({action:'track',trackId:t.id,locked:!t.locked})};
    for(const el of dialog.querySelectorAll('[data-track-output]'))el.onclick=()=>{const t=p.tracks.find(t=>t.id===el.dataset.trackOutput);run({action:'track',trackId:t.id,muted:!t.muted})};
    for(const el of dialog.querySelectorAll('[data-track-remove]'))el.onclick=()=>run({action:'remove_track',trackId:el.dataset.trackRemove});
    document.getElementById('track-add').disabled=busy();
  }
  async function run(edit){await window.emeEditor.edit(edit);render(true)}
  function open(id){selected=id||null;lastKey='';if(!dialog.open)dialog.showModal();render(true);if(id)dialog.querySelector(`[data-manager-track="${CSS.escape(id)}"]`)?.scrollIntoView({block:'nearest'})}
  document.getElementById('manage-tracks').onclick=()=>open();
  document.getElementById('track-add').onclick=async()=>{const kind=document.getElementById('track-new-kind').value,name=document.getElementById('track-new-name').value.trim();if(!name)return toast('Enter a track name.');await run({action:'add_track',kind,name});};
  document.getElementById('track-headers').addEventListener('dblclick',e=>{const row=e.target.closest('[data-header]');if(row&&!e.target.closest('button'))open(row.dataset.header)});
  window.emeTrackControls={open,render};
})();
