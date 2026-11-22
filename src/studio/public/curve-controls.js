/* Editable incoming timing curves; the evaluator is shared with export. */
(() => {
 const presets=['linear','hold','easeIn','easeOut','easeInOut','power2.out','power3.out'];
 function markup(){return `<fieldset id="curve-fields" class="curve-fields" data-edit-control><legend>Curve into this keyframe</legend><select id="key-easing" data-edit-control>${presets.map(v=>`<option value="${v}">${v}</option>`).join('')}<option value="custom">Custom Bezier</option></select><svg id="curve-graph" viewBox="0 0 280 160" role="img" aria-label="Timing curve: horizontal time, vertical progress"><path d="M20 10V140H270" stroke="#777" fill="none"/><path id="curve-handles" stroke="#9b814d" fill="none"/><path id="curve-path" stroke="#e3b45d" stroke-width="3" fill="none"/><circle id="curve-h1" r="6" fill="#e3b45d"/><circle id="curve-h2" r="6" fill="#e3b45d"/><text x="130" y="157" fill="#aaa" font-size="10">Time →</text></svg><div id="curve-custom" class="curve-custom" hidden>${['x1','y1','x2','y2'].map((v,i)=>`<label>${v}<input id="curve-${v}" type="number" min="0" max="1" step="0.01" value="${[.25,.1,.25,1][i]}" data-edit-control></label>`).join('')}</div><p class="small muted">Change the rate of motion into the selected keyframe. Drag the Bezier handles or enter control points, then Set keyframe.</p></fieldset>`;}
 function mount(){
  const $=id=>document.getElementById(id), select=$('key-easing'), fields=['x1','y1','x2','y2'].map(v=>$('curve-'+v));
  let domain;
  const points=()=>fields.map(el=>Number(el.value));
  function get(){const value=select.value==='custom'?`cubic-bezier(${points().join(',')})`:select.value;if(!window.emeAnimationCurves.validateEasing(value))throw Error('Use a valid curve; Bezier control points must be between 0 and 1.');return value;}
  function draw(){
   $('curve-custom').hidden=select.value!=='custom';let easing;try{easing=get();}catch{return;}
   const keys=[{offsetTick:0,value:0,easing:'linear'},{offsetTick:100000,value:1,easing,...(domain?{easingDomain:domain}:{})}], dots=[];
   for(let i=0;i<=100;i++){const y=window.emeAnimationCurves.evaluateChannel(keys,i*1000,0);dots.push(`${i?'L':'M'}${20+i*2.5},${140-y*130}`);}
   $('curve-path').setAttribute('d',dots.join(' '));
   const [x1,y1,x2,y2]=points();
   for(const [id,x,y] of [['curve-h1',x1,y1],['curve-h2',x2,y2]]){const el=$(id);el.setAttribute('cx',20+x*250);el.setAttribute('cy',140-y*130);el.style.display=select.value==='custom'?'':'none';}
   $('curve-handles').setAttribute('d',select.value==='custom'?`M20 140L${20+x1*250} ${140-y1*130}M270 10L${20+x2*250} ${140-y2*130}`:'');
  }
  function set(value='linear',easingDomain){domain=easingDomain;const match=/^cubic-bezier\(([^)]+)\)$/.exec(value);if(match){select.value='custom';match[1].split(',').forEach((v,i)=>fields[i].value=Number(v));}else select.value=presets.includes(value)?value:'linear';draw();}
  select.onchange=()=>{domain=undefined;draw();};fields.forEach(el=>el.oninput=()=>{domain=undefined;draw();});
  for(const [id,index] of [['curve-h1',0],['curve-h2',2]]){
   const handle=$(id);let dragging=false;
   handle.onpointerdown=e=>{if($('curve-fields').disabled)return;domain=undefined;dragging=true;handle.setPointerCapture(e.pointerId);e.preventDefault();};
   handle.onpointermove=e=>{if(!dragging||$('curve-fields').disabled)return;const rect=$('curve-graph').getBoundingClientRect(),x=(e.clientX-rect.left)/rect.width*280,y=(e.clientY-rect.top)/rect.height*160;fields[index].value=Math.max(0,Math.min(1,(x-20)/250)).toFixed(3);fields[index+1].value=Math.max(0,Math.min(1,(140-y)/130)).toFixed(3);draw();};
   handle.onpointerup=handle.onpointercancel=()=>dragging=false;
  }
  draw();return {get,set,getDomain:()=>domain};
 }
 window.emeCurveControls={markup,mount};
})();
