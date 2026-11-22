(function(root,factory){const api=factory();if(typeof module==='object'&&module.exports)module.exports=api;else root.emeMaskGeometry=api;})(typeof globalThis==='object'?globalThis:this,function(){
 const clamp=(v,min,max)=>Math.max(min,Math.min(max,v)),round=v=>Math.round(v*1e6)/1e6;
 function mapping(canvas,transform={}){
  const width=canvas.width,height=canvas.height,x=transform.x??0,y=transform.y??0,sx=(transform.scaleX??1)*(transform.scale??1),sy=(transform.scaleY??1)*(transform.scale??1),angle=(transform.rotation??0)*Math.PI/180;
  if(![width,height,x,y,sx,sy,angle].every(Number.isFinite)||width<=0||height<=0||sx<=0||sy<=0)throw Error('Mask handles need finite positive layer scales.');
  const cos=Math.cos(angle),sin=Math.sin(angle),cx=width/2+x,cy=height/2+y;
  const forward=(u,v)=>{const px=(u-.5)*width*sx,py=(v-.5)*height*sy;return{x:cx+px*cos-py*sin,y:cy+px*sin+py*cos};};
  const inverse=point=>{const dx=point.x-cx,dy=point.y-cy;return{x:.5+(dx*cos+dy*sin)/(width*sx),y:.5+(-dx*sin+dy*cos)/(height*sy)};};
  return{forward,inverse,matrix:[cos*sx,sin*sx,-sin*sy,cos*sy,cx-(cos*sx*width-sin*sy*height)/2,cy-(sin*sx*width+cos*sy*height)/2]};
 }
 function geometry(canvas,transform,mask){const map=mapping(canvas,transform),x=mask.cx-mask.width/2,y=mask.cy-mask.height/2;return{...map,center:map.forward(mask.cx,mask.cy),corners:[[x,y],[x+mask.width,y],[x+mask.width,y+mask.height],[x,y+mask.height]].map(p=>map.forward(...p)),localCanvas:[[0,0],[1,0],[1,1],[0,1]].map(p=>map.forward(...p))};}
 function move(mask,from,to){return{...mask,cx:round(clamp(mask.cx+to.x-from.x,0,1)),cy:round(clamp(mask.cy+to.y-from.y,0,1))};}
 function resize(mask,point,corner){if(!Number.isInteger(corner)||corner<0||corner>3)throw Error('Unknown mask size handle.');const sx=[-1,1,1,-1][corner],sy=[-1,-1,1,1][corner];return{...mask,width:round(clamp(2*sx*(point.x-mask.cx),.001,2)),height:round(clamp(2*sy*(point.y-mask.cy),.001,2))};}
 const copy=m=>JSON.parse(JSON.stringify(m)),lerp=(a,b,t)=>({x:a.x+(b.x-a.x)*t,y:a.y+(b.y-a.y)*t});
 function boxPoint(mask,local){return{x:(local.x-mask.cx+mask.width/2)/mask.width,y:(local.y-mask.cy+mask.height/2)/mask.height};}
 function localPoint(mask,p){return{x:mask.cx-mask.width/2+p.x*mask.width,y:mask.cy-mask.height/2+p.y*mask.height};}
 function knot(mask,index){if(mask.shape!=='path'||!Number.isInteger(index)||!mask.points?.[index])throw Error('Select a path point.');return mask.points[index];}
 function movePoint(mask,index,kind,delta){const next=copy(mask),p=knot(next,index);if(!['anchor','in','out'].includes(kind))throw Error('Unknown path handle.');
  if(kind==='anchor'){for(const axis of ['x','y']){const d=clamp(delta[axis],Math.max(-p[axis],-2-p.in[axis],-2-p.out[axis]),Math.min(1-p[axis],3-p.in[axis],3-p.out[axis]));p[axis]+=d;p.in[axis]+=d;p.out[axis]+=d;}}
  else for(const axis of ['x','y'])p[kind][axis]=clamp(p[kind][axis]+delta[axis],-2,3);return next;
 }
 function splitPoint(mask,index,t=.5){const a=knot(mask,index),b=mask.points[(index+1)%mask.points.length];if(mask.points.length>=32)throw Error('A path supports at most 32 points.');if(!(t>0&&t<1))throw Error('Split inside an edge.');const ab=lerp(a,a.out,t),bc=lerp(a.out,b.in,t),cd=lerp(b.in,b,t),abc=lerp(ab,bc,t),bcd=lerp(bc,cd,t),mid=lerp(abc,bcd,t);
  // Cubic handles may extend beyond the box. A split outside the anchor bounds
  // cannot be represented by the contract without changing the curve.
  if(mid.x<0||mid.x>1||mid.y<0||mid.y>1)throw Error('This curve lies outside the mask box here. Add a point on a section inside the box.');
  const next=copy(mask);next.points[index].out=ab;next.points[(index+1)%next.points.length].in=cd;next.points.splice(index+1,0,{...mid,in:abc,out:bcd});return next;
 }
 function removePoint(mask,index){knot(mask,index);if(mask.points.length<=3)throw Error('A closed path needs at least 3 points.');const next=copy(mask);next.points.splice(index,1);return next;}
 function pointMode(mask,index,smooth){const next=copy(mask),p=knot(next,index);if(!smooth){p.in={x:p.x,y:p.y};p.out={x:p.x,y:p.y};return next;}const prev=next.points[(index+next.points.length-1)%next.points.length],after=next.points[(index+1)%next.points.length];const dx=after.x-prev.x,dy=after.y-prev.y,length=Math.hypot(dx,dy);if(length<1e-8)throw Error('Adjacent points must differ to smooth this point.');const distance=Math.min(Math.hypot(p.x-prev.x,p.y-prev.y),Math.hypot(after.x-p.x,after.y-p.y))/3;for(const [kind,sign]of [['in',-1],['out',1]])p[kind]={x:clamp(p.x+sign*dx/length*distance,-2,3),y:clamp(p.y+sign*dy/length*distance,-2,3)};return next;}
 function cubic(a,b,t){const q=1-t;return{x:q*q*q*a.x+3*q*q*t*a.out.x+3*q*t*t*b.in.x+t*t*t*b.x,y:q*q*q*a.y+3*q*q*t*a.out.y+3*q*t*t*b.in.y+t*t*t*b.y};}
 function nearestEdge(mask,point,project){let best={distance:Infinity};for(let i=0;i<mask.points.length;i++){const a=mask.points[i],b=mask.points[(i+1)%mask.points.length];let tBest=0;for(let n=0;n<=64;n++){const t=n/64,p=project(cubic(a,b,t)),distance=Math.hypot(p.x-point.x,p.y-point.y);if(distance<best.distance){best={index:i,t,distance};tBest=t;}}if(best.index!==i)continue;let lo=Math.max(0,tBest-1/64),hi=Math.min(1,tBest+1/64);const dist=t=>{const p=project(cubic(a,b,t));return Math.hypot(p.x-point.x,p.y-point.y);};for(let n=0;n<20;n++){const u=lo+(hi-lo)/3,v=hi-(hi-lo)/3;if(dist(u)<dist(v))hi=v;else lo=u;}const t=(lo+hi)/2;best={index:i,t,distance:dist(t)};}return best;}
 function defaultPoints(shape='rectangle'){if(shape==='ellipse'){const k=.2761423749153967;return[{x:.5,y:0,in:{x:.5-k,y:0},out:{x:.5+k,y:0}},{x:1,y:.5,in:{x:1,y:.5-k},out:{x:1,y:.5+k}},{x:.5,y:1,in:{x:.5+k,y:1},out:{x:.5-k,y:1}},{x:0,y:.5,in:{x:0,y:.5+k},out:{x:0,y:.5-k}}];}return[[0,0],[1,0],[1,1],[0,1]].map(([x,y])=>({x,y,in:{x,y},out:{x,y}}));}
 return Object.freeze({mapping,geometry,move,resize,boxPoint,localPoint,movePoint,splitPoint,removePoint,pointMode,cubic,nearestEdge,defaultPoints});
});
