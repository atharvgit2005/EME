/* Canonical timing curves. The destination key owns the preceding segment. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.emeAnimationCurves = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const NATIVE_EASINGS = Object.freeze(['linear','hold','easeIn','easeOut','easeInOut','power2.out','power3.out']);
  const cache = new Map();
  function invalid(message, code='INVALID_EASING') { throw Object.assign(new Error(message),{code}); }
  function parseEasing(easing) {
    if (cache.has(easing)) return cache.get(easing);
    if (typeof easing !== 'string') invalid('Easing must be a string');
    let parsed;
    if (NATIVE_EASINGS.includes(easing) || easing === 'spring') parsed={type:easing};
    else {
      const match=/^cubic-bezier\(\s*([^,]+),\s*([^,]+),\s*([^,]+),\s*([^,]+)\s*\)$/.exec(easing);
      if (!match) invalid('Unknown animation easing');
      if(match.slice(1).some(x=>!/^\s*[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?\s*$/i.test(x)))invalid('Bezier controls must be numeric');
      const controls=match.slice(1).map(Number);
      if (controls.some(x=>!Number.isFinite(x)||x<0||x>1)) invalid('Bezier controls must be finite values from 0 to 1');
      parsed={type:'cubic-bezier',controls:Object.freeze(controls)};
    }
    parsed=Object.freeze(parsed);if(cache.size>256)cache.clear();cache.set(easing,parsed);return parsed;
  }
  function validateEasing(easing) { try {parseEasing(easing);return true;}catch{return false;} }
  function nativeEasing(easing) { return validateEasing(easing) && easing !== 'spring'; }
  function ease(easing, p) {
    const d=parseEasing(easing);p=Math.max(0,Math.min(1,p));
    if(p===0||p===1)return p;
    switch(d.type){
      case 'linear':return p;
      case 'hold':return 0;
      case 'easeIn':return p*p*p;
      case 'easeOut':case 'power2.out':return 1-Math.pow(1-p,3);
      case 'power3.out':return 1-Math.pow(1-p,4);
      case 'easeInOut':return p<.5?4*p*p*p:1-Math.pow(-2*p+2,3)/2;
      case 'spring':{const q=p-1;return 1+2.7*q*q*q+1.7*q*q;}
      case 'cubic-bezier':{
        const [x1,y1,x2,y2]=d.controls;
        const bez=(t,a,b)=>3*(1-t)*(1-t)*t*a+3*(1-t)*t*t*b+t*t*t;
        let lo=0,hi=1;
        for(let i=0;i<40;i++){const t=(lo+hi)/2;if(bez(t,x1,x2)<p)lo=t;else hi=t;}
        return bez((lo+hi)/2,y1,y2);
      }
    }
  }
  function validateDomain(domain) {
    if(domain===undefined)return;
    if(!Array.isArray(domain)||domain.length!==2||domain.some(v=>!Number.isFinite(v))||domain[0]<0||domain[1]>1||domain[0]>=domain[1])invalid('easingDomain must be [start,end] with 0 <= start < end <= 1');
  }
  function validateKeyframes(keys,duration=Number.MAX_SAFE_INTEGER) {
    if(!Array.isArray(keys)||!keys.length)invalid('At least one animation keyframe is required','INVALID_KEYFRAME_TIME');
    let last=-1;
    for(const k of keys){
      if(!k||!Number.isSafeInteger(k.offsetTick)||k.offsetTick<0||k.offsetTick>duration||k.offsetTick<=last)invalid('Animation offsets must be unique increasing integer ticks inside the clip','INVALID_KEYFRAME_TIME');
      if(!Number.isFinite(k.value))invalid('Animation values must be finite numbers','INVALID_KEYFRAME_VALUE');
      parseEasing(k.easing);validateDomain(k.easingDomain);last=k.offsetTick;
    }
    return true;
  }
  function segmentProgress(key,p){
    const [start,end]=key.easingDomain||[0,1];
    const lo=ease(key.easing,start),hi=ease(key.easing,end);
    if(hi===lo)return p===1?1:0;
    return (ease(key.easing,start+p*(end-start))-lo)/(hi-lo);
  }
  function evaluateChannel(keys,tick,fallback=0){
    if(!keys?.length)return fallback;
    if(tick<=keys[0].offsetTick)return keys[0].value;
    for(let i=1;i<keys.length;i++){
      const a=keys[i-1],b=keys[i];
      if(tick<b.offsetTick)return a.value+(b.value-a.value)*segmentProgress(b,(tick-a.offsetTick)/(b.offsetTick-a.offsetTick));
    }
    return keys[keys.length-1].value;
  }
  function sliceChannel(keys,offset,duration){
    const boundaries=[offset,...keys.map(k=>k.offsetTick).filter(t=>t>offset&&t<offset+duration),offset+duration];
    const result=[{offsetTick:0,value:evaluateChannel(keys,offset),easing:'linear'}];
    for(let i=1;i<boundaries.length;i++){
      const lo=boundaries[i-1],hi=boundaries[i],mid=(lo+hi)/2;
      const index=keys.findIndex((k,j)=>j>0&&mid>keys[j-1].offsetTick&&mid<k.offsetTick);
      const item={offsetTick:hi-offset,value:evaluateChannel(keys,hi),easing:'linear'};
      if(index>0){
        const a=keys[index-1],b=keys[index],domain=b.easingDomain||[0,1],len=b.offsetTick-a.offsetTick;
        item.easing=b.easing;
        const start=domain[0]+(domain[1]-domain[0])*(lo-a.offsetTick)/len;
        const end=domain[0]+(domain[1]-domain[0])*(hi-a.offsetTick)/len;
        if(item.easing!=='linear'&&(start!==0||end!==1))item.easingDomain=[start,end];
        if(ease(item.easing,start)===ease(item.easing,end)&&item.easing==='spring')invalid('Spring subsegment has equal endpoints but nonconstant motion','UNSUPPORTED_ANIMATION_SLICE');
      }
      result.push(item);
    }
    return result;
  }
  return Object.freeze({NATIVE_EASINGS,parseEasing,validateEasing,nativeEasing,ease,validateDomain,validateKeyframes,evaluateChannel,sliceChannel});
});
