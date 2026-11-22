/* Shared mask geometry for the Studio preview and native renderer.
 * Coordinates belong to the untransformed project canvas. Feather is an
 * inward/outward smooth edge measured against the canvas's shorter dimension.
 */
(function(root, factory) {
  const api = factory(typeof module === 'object' && module.exports ? require('./animation-curves.js') : root.emeAnimationCurves);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.emeLayerMask = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function(curves) {
  'use strict';
  const NUMERIC_FIELDS = ['cx','cy','width','height','feather'];
  const ANIMATION_PROPERTIES = Object.freeze(NUMERIC_FIELDS.map(k=>'properties.layer_mask.'+k));
  const isAnimatedProperty = property => ANIMATION_PROPERTIES.includes(property);
  const isMaskProperty = property => typeof property==='string' && property.startsWith('properties.layer_mask.');
  function validateAnimation(mask,property,keyframes,duration) {
    if(!isAnimatedProperty(property))throw Error('INVALID_MASK_ANIMATION_PROPERTY: numeric mask geometry only');
    if(!mask)throw Error('MASK_NOT_FOUND: set a layer mask before animating it');
    const clean=validateMask(mask),field=property.slice('properties.layer_mask.'.length);
    curves.validateKeyframes(keyframes,duration);
    for(const key of keyframes){
      if(!curves.nativeEasing(key.easing))throw Error('INVALID_MASK_ANIMATION_EASING: bounded native curves required');
      validateMask({...clean,[field]:key.value});
    }
  }
  function evaluateMask(mask,animations,clipId,offsetTick) {
    const clean=validateMask(mask),seen=new Set();
    if(!Number.isFinite(offsetTick))throw Error('INVALID_MASK_ANIMATION_TIME');
    for(const track of animations||[]){
      if(track.clipId!==clipId || !isMaskProperty(track.property))continue;
      if(!isAnimatedProperty(track.property)||seen.has(track.property))throw Error('INVALID_MASK_ANIMATION_CHANNEL');
      seen.add(track.property);const field=track.property.slice('properties.layer_mask.'.length);
      clean[field]=curves.evaluateChannel(track.keyframes,offsetTick,clean[field]);
    }
    return validateMask(clean);
  }
  const FIELDS = ['shape','cx','cy','width','height','feather','invert'];
  function validateMask(mask) {
    if (!mask || typeof mask !== 'object' || Array.isArray(mask) ||
        Object.keys(mask).length !== FIELDS.length + (mask.shape==='path'?1:0) || (mask.shape==='path'&&!Object.hasOwn(mask,'points')) || FIELDS.some(k => !Object.hasOwn(mask,k)) ||
        !['rectangle','ellipse','path'].includes(mask.shape) || typeof mask.invert !== 'boolean')
      throw Error('INVALID_LAYER_MASK: provide shape, cx, cy, width, height, feather and invert');
    for (const key of ['cx','cy','width','height','feather'])
      if (!Number.isFinite(mask[key])) throw Error('INVALID_LAYER_MASK: finite numeric geometry required');
    if (mask.cx < 0 || mask.cx > 1 || mask.cy < 0 || mask.cy > 1 ||
        mask.width <= 0 || mask.width > 2 || mask.height <= 0 || mask.height > 2 ||
        mask.feather < 0 || mask.feather > .5)
      throw Error('INVALID_LAYER_MASK: center 0–1, size above 0 through 2, feather 0–0.5');
    const clean=Object.fromEntries(FIELDS.map(k => [k,mask[k]]));
    if(mask.shape==='path')clean.points=validatePoints(mask.points);
    return clean;
  }
  const PATH_LIMITS=Object.freeze({minKnots:3,maxKnots:32,flatnessPixels:.2,maxDepth:16,maxSegments:4096,maxWork:134217728});
  function validatePoints(points) {
    const fail=()=>{throw Error('INVALID_MASK_PATH: 3–32 knots {x,y,in:{x,y},out:{x,y}}; anchors 0–1 and handles -2–3 required');};
    if(!Array.isArray(points)||points.length<3||points.length>32)fail();
    const xy=(p,min,max)=>{if(!p||typeof p!=='object'||Array.isArray(p)||Object.keys(p).length!==2||!Number.isFinite(p.x)||!Number.isFinite(p.y)||p.x<min||p.x>max||p.y<min||p.y>max)fail();return{x:p.x,y:p.y};};
    return points.map(p=>{if(!p||typeof p!=='object'||Array.isArray(p)||Object.keys(p).length!==4||!Object.hasOwn(p,'in')||!Object.hasOwn(p,'out'))fail();const a=xy({x:p.x,y:p.y},0,1);return{...a,in:xy(p.in,-2,3),out:xy(p.out,-2,3)};});
  }
  function defaultPathPoints(){return [[0,0],[1,0],[1,1],[0,1]].map(([x,y])=>({x,y,in:{x,y},out:{x,y}}));}
  function pathKnots(mask,width,height){const m=validateMask(mask);dimensions(width,height);if(m.shape!=='path')throw Error('MASK_PATH_REQUIRED');const map=p=>({x:(m.cx-m.width/2+p.x*m.width)*width,y:(m.cy-m.height/2+p.y*m.height)*height});return m.points.map(p=>({...map(p),in:map(p.in),out:map(p.out)}));}
  function pathSvg(mask,width,height){const p=pathKnots(mask,width,height);return `M ${p[0].x} ${p[0].y} `+p.map((a,i)=>{const b=p[(i+1)%p.length];return `C ${a.out.x} ${a.out.y} ${b.in.x} ${b.in.y} ${b.x} ${b.y}`;}).join(' ')+' Z';}
  function segmentDistanceSquared(p,a,b){const dx=b.x-a.x,dy=b.y-a.y,l=dx*dx+dy*dy,t=l?Math.max(0,Math.min(1,((p.x-a.x)*dx+(p.y-a.y)*dy)/l)):0;return (p.x-a.x-t*dx)**2+(p.y-a.y-t*dy)**2;}
  function flattenPath(mask,width,height){
    const knots=pathKnots(mask,width,height),points=[{x:knots[0].x,y:knots[0].y}],mid=(a,b)=>({x:(a.x+b.x)/2,y:(a.y+b.y)/2});
    function add(a,b,c,d,depth){
      if(points.length>PATH_LIMITS.maxSegments)throw Error('MASK_PATH_LIMIT: too many flattened segments; simplify the curve or reduce resolution');
      if(Math.max(segmentDistanceSquared(b,a,d),segmentDistanceSquared(c,a,d))<=PATH_LIMITS.flatnessPixels**2){points.push({x:d.x,y:d.y});return;}
      if(depth>=PATH_LIMITS.maxDepth)throw Error('MASK_PATH_LIMIT: curve subdivision limit exceeded');
      const ab=mid(a,b),bc=mid(b,c),cd=mid(c,d),abc=mid(ab,bc),bcd=mid(bc,cd),center=mid(abc,bcd);add(a,ab,abc,center,depth+1);add(center,bcd,cd,d,depth+1);
    }
    for(let i=0;i<knots.length;i++){const a=knots[i],b=knots[(i+1)%knots.length];add(a,a.out,b.in,b,0);}return points;
  }
  function pathGeometry(mask,width,height){
    const p=flattenPath(mask,width,height),lines=new Map(),segments=[];
    // Even-odd geometry cancels retraced bridges and coincident edge portions.
    // Group collinear flattened edges, sweep their projected endpoints modulo
    // two, then retain only effective boundary intervals for feather distance.
    for(let i=1;i<p.length;i++){
      const a=p[i-1],b=p[i],length=Math.hypot(b.x-a.x,b.y-a.y);if(length<1e-8)continue;
      let ux=(b.x-a.x)/length,uy=(b.y-a.y)/length;if(ux<0||(ux===0&&uy<0)){ux=-ux;uy=-uy;}
      const normal=-uy*a.x+ux*a.y,key=[Math.round(ux*1e10),Math.round(uy*1e10),Math.round(normal*1e7)].join(':');
      if(!lines.has(key))lines.set(key,{ux,uy,normal,events:[]});const line=lines.get(key);line.events.push(a.x*line.ux+a.y*line.uy,b.x*line.ux+b.y*line.uy);
    }
    for(const line of lines.values()){
      const events=line.events.sort((a,b)=>a-b);let inside=false,start=0;
      for(let i=0;i<events.length;){const value=events[i];let j=i+1;while(j<events.length&&Math.abs(events[j]-value)<1e-7)j++;
        if((j-i)%2){if(!inside)start=value;else{const at=t=>({x:line.ux*t-line.uy*line.normal,y:line.uy*t+line.ux*line.normal}),a=at(start),b=at(value);segments.push({a,b,minX:Math.min(a.x,b.x),maxX:Math.max(a.x,b.x),minY:Math.min(a.y,b.y),maxY:Math.max(a.y,b.y)});}inside=!inside;}i=j;
      }
    }
    const build=ss=>{const node={minX:Infinity,minY:Infinity,maxX:-Infinity,maxY:-Infinity};for(const s of ss){node.minX=Math.min(node.minX,s.minX);node.minY=Math.min(node.minY,s.minY);node.maxX=Math.max(node.maxX,s.maxX);node.maxY=Math.max(node.maxY,s.maxY);}if(ss.length<=8)node.segments=ss;else{const k=node.maxX-node.minX>node.maxY-node.minY?'X':'Y';ss.sort((a,b)=>(a['min'+k]+a['max'+k])-(b['min'+k]+b['max'+k]));const mid=ss.length>>1;node.left=build(ss.slice(0,mid));node.right=build(ss.slice(mid));}return node;};
    return{segments,tree:segments.length?build(segments):null};
  }
  function workBudget(){let work=0;return()=>{if(++work>PATH_LIMITS.maxWork)throw Error('MASK_PATH_LIMIT: raster work limit exceeded; simplify the path, lower feather or reduce resolution');};}
  function boxDistance(p,n){return Math.max(n.minX-p.x,0,p.x-n.maxX)**2+Math.max(n.minY-p.y,0,p.y-n.maxY)**2;}
  function nearestDistance(p,tree,maximum,budget){if(!tree)return maximum;let best=maximum*maximum;function visit(n){budget();if(boxDistance(p,n)>best)return;if(n.segments){for(const s of n.segments){budget();best=Math.min(best,segmentDistanceSquared(p,s.a,s.b));}}else{let a=n.left,b=n.right;if(boxDistance(p,a)>boxDistance(p,b))[a,b]=[b,a];visit(a);visit(b);}}visit(tree);return Math.sqrt(best);}
  function pathInside(p,segments){let inside=false;for(const s of segments){const a=s.a,b=s.b;if(segmentDistanceSquared(p,a,b)<1e-18)return true;if((a.y>p.y)!==(b.y>p.y)&&p.x<(b.x-a.x)*(p.y-a.y)/(b.y-a.y)+a.x)inside=!inside;}return inside;}
  function pathAlpha(inside,distance,feather,invert){if(distance<1e-9)distance=0;const t=feather===0?(inside?1:0):Math.max(0,Math.min(1,.5+(inside?distance:-distance)/(2*feather))),a=feather===0?t:t*t*(3-2*t);return invert?1-a:a;}
  function rasterizePath(mask,width,height){
    const geometry=pathGeometry(mask,width,height),budget=workBudget(),bytes=new Uint8ClampedArray(width*height),feather=mask.feather*Math.min(width,height);
    // Scanline parity establishes the sign once per row. Distance queries use a
    // segment BVH, capped to the feather band, rather than scanning every edge.
    const starts=new Map(),ends=new Map();
    geometry.segments.forEach((s,i)=>{if(s.a.y===s.b.y)return;const lo=Math.max(0,Math.ceil(s.minY-.5)),hi=Math.min(height,Math.ceil(s.maxY-.5));if(lo>=hi)return;for(const[map,key]of[[starts,lo],[ends,hi]]){if(!map.has(key))map.set(key,[]);map.get(key).push(i);}});
    const active=new Set();
    for(let y=0;y<height;y++){
      for(const i of ends.get(y)||[])active.delete(i);for(const i of starts.get(y)||[])active.add(i);
      const xs=[];for(const i of active){budget();const s=geometry.segments[i];xs.push(s.a.x+(y+.5-s.a.y)*(s.b.x-s.a.x)/(s.b.y-s.a.y));}xs.sort((a,b)=>a-b);
      if(!feather){if(mask.invert)bytes.fill(255,y*width,(y+1)*width);for(let j=0;j+1<xs.length;j+=2){const start=Math.max(0,Math.ceil(xs[j]-.5-1e-9)),end=Math.min(width-1,Math.floor(xs[j+1]-.5+1e-9));if(start<=end)bytes.fill(mask.invert?0:255,y*width+start,y*width+end+1);}continue;}
      let j=0;for(let x=0;x<width;x++){const p={x:x+.5,y:y+.5};while(j<xs.length&&xs[j]<p.x)j++;const inside=(j%2)===1,distance=nearestDistance(p,geometry.tree,feather,budget);bytes[y*width+x]=Math.round(255*pathAlpha(inside,distance,feather,mask.invert));}
    }
    if(!feather){
      const value=mask.invert?0:255,centerIndex=value=>{const i=Math.round(value-.5);return Math.abs(i+.5-value)<1e-9?i:null;};
      for(const s of geometry.segments){
        for(const p of [s.a,s.b]){const x=centerIndex(p.x),y=centerIndex(p.y);if(x!==null&&y!==null&&x>=0&&x<width&&y>=0&&y<height)bytes[y*width+x]=value;}
        if(Math.abs(s.a.y-s.b.y)<1e-9){const y=centerIndex(s.a.y);if(y!==null&&y>=0&&y<height){const start=Math.max(0,Math.ceil(s.minX-.5-1e-9)),end=Math.min(width-1,Math.floor(s.maxX-.5+1e-9));if(start<=end)bytes.fill(value,y*width+start,y*width+end+1);}}
      }
    }
    return bytes;
  }
  function dimensions(width,height) {
    if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1 || width*height > 16777216)
      throw Error('INVALID_MASK_CANVAS: positive integer dimensions up to 16 megapixels required');
  }
  function coverage(mask,x,y,width,height) {
    const dx=Math.abs(x-mask.cx*width),dy=Math.abs(y-mask.cy*height);
    const rx=mask.width*width/2,ry=mask.height*height/2;
    let distance;
    if(mask.shape==='rectangle') {
      const qx=dx-rx,qy=dy-ry;
      distance=Math.hypot(Math.max(qx,0),Math.max(qy,0))+Math.min(Math.max(qx,qy),0);
    } else {
      // Radial ellipse distance: feather follows the same normalized ellipse
      // in both renderers; it is not an exact Euclidean offset of an ellipse.
      distance=(Math.hypot(dx/rx,dy/ry)-1)*Math.min(rx,ry);
    }
    const feather=mask.feather*Math.min(width,height);
    const t=feather===0 ? (distance<=0?1:0) : Math.max(0,Math.min(1,.5-distance/(2*feather)));
    const alpha=feather===0?t:t*t*(3-2*t);
    return mask.invert?1-alpha:alpha;
  }
  function alphaAt(mask,x,y,width,height) {
    const clean=validateMask(mask);dimensions(width,height);
    if(!Number.isFinite(x)||!Number.isFinite(y)) throw Error('INVALID_MASK_POINT');
    if(clean.shape==='path'){const g=pathGeometry(clean,width,height),f=clean.feather*Math.min(width,height);return pathAlpha(pathInside({x,y},g.segments),f?nearestDistance({x,y},g.tree,f,workBudget()):0,f,clean.invert);}
    return coverage(clean,x,y,width,height);
  }
  function rasterizeAlpha(mask,width,height) {
    const clean=validateMask(mask);dimensions(width,height);
    if(clean.shape==='path')return rasterizePath(clean,width,height);
    const bytes=new Uint8ClampedArray(width*height);
    for(let y=0;y<height;y++)for(let x=0;x<width;x++)bytes[y*width+x]=Math.round(255*coverage(clean,x+.5,y+.5,width,height));
    return bytes;
  }
  function rasterizeMask(mask,width,height) {
    const alpha=rasterizeAlpha(mask,width,height),rgba=new Uint8ClampedArray(alpha.length*4);
    for(let i=0;i<alpha.length;i++){rgba[i*4]=rgba[i*4+1]=rgba[i*4+2]=255;rgba[i*4+3]=alpha[i];}
    return rgba;
  }
  return {PATH_LIMITS,defaultPathPoints,pathSvg,flattenPath,ANIMATION_PROPERTIES,isAnimatedProperty,isMaskProperty,validateAnimation,evaluateMask,validateMask,alphaAt,rasterizeAlpha,rasterizeMask};
});
