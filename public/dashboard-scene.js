/* Dashboard Home picture (v4.1.0): a small 3D bot drawn live by the phone's graphics chip. No library and no picture files.
   One canvas is made once and moved into each newly drawn Home. It stops when it is off screen or the page is hidden, runs at
   30 pictures a second to save battery, stays still with Reduce Motion, and if 3D is not available the soft background stays. */
(function () {
  'use strict';
  var cv = null, gl = null, R, T, L, running = false, seen = true, last = 0, dead = false;
  var still = !!(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches);
  var vs = 'attribute vec2 p;void main(){gl_Position=vec4(p,0.,1.);}';
  var fs=`precision highp float;uniform vec2 R;uniform float T,L;
float sm(float a,float b,float k){float h=clamp(.5+.5*(b-a)/k,0.,1.);return mix(b,a,h)-k*h*(1.-h);}
float box(vec3 p,vec3 b,float r){vec3 q=abs(p)-b+r;return length(max(q,0.))+min(max(q.x,max(q.y,q.z)),0.)-r;}
float ell(vec3 p,vec3 r){float a=length(p/r),b=length(p/(r*r));return a*(a-1.)/b;}
float cap(vec3 p,vec3 a,vec3 b,float r){vec3 u=p-a,v=b-a;return length(u-v*clamp(dot(u,v)/dot(v,v),0.,1.))-r;}
vec2 U(vec2 a,float d,float m){return d<a.x?vec2(d,m):a;}
mat2 rot(float a){return mat2(cos(a),-sin(a),sin(a),cos(a));}
vec2 map(vec3 w){
 vec3 p=w-vec3(.95,.62+.05*sin(T*1.6),0.);p.xz*=rot(.28+.22*sin(T*.7));
 vec3 h=p-vec3(0.,.22,0.);h.xy*=rot(.06*sin(T*1.1));
 vec2 d=vec2(box(h,vec3(.5,.39,.38),.27),1.);
 d=U(d,box(h-vec3(0.,-.01,.34),vec3(.38,.25,.07),.07),3.);
 float bl=step(.95,fract(T*.28));
 vec3 e=h-vec3(0.,.015,.42);e.x=abs(e.x)-.15;
 d=U(d,ell(e,vec3(.06,mix(.085,.012,bl),.035)),4.);
 vec3 s=h;s.x=abs(s.x)-.52;d=U(d,box(s,vec3(.07,.17,.15),.065),2.);
 d=U(d,cap(h,vec3(0.,.38,0.),vec3(0.,.58,0.),.025),2.);
 d=U(d,length(h-vec3(0.,.63,0.))-.075,5.);
 d=U(d,cap(p,vec3(0.,-.1,0.),vec3(0.,-.22,0.),.12),3.);
 d=U(d,ell(p-vec3(0.,-.52,0.),vec3(.38,.37,.3)),1.);
 d=U(d,ell(p-vec3(0.,-.5,.275),vec3(.11,.11,.045)),4.);
 vec3 hr=vec3(.68+.07*sin(T*5.),-.12,.12),hl=vec3(-.55,-.75,.1);
 d=U(d,cap(p,vec3(.36,-.4,0.),hr,.075),2.);d=U(d,length(p-hr)-.12,1.);
 d=U(d,cap(p,vec3(-.36,-.4,0.),hl,.075),2.);d=U(d,length(p-hl)-.11,1.);
 vec3 b=w-vec3(-.02,.5+.08*sin(T*1.2+1.),-.2);b.xz*=rot(-.35);
 d=U(d,sm(box(b,vec3(.27,.18,.09),.09),cap(b,vec3(.1,-.14,0.),vec3(.22,-.27,0.),.02),.08),6.);
 vec3 q=b-vec3(0.,0.,.1);q.x-=clamp(floor(q.x/.13+.5),-1.,1.)*.13;d=U(d,length(q)-.038,1.);
 vec3 c=w-vec3(.18,1.2+.07*sin(T*1.5),-.3);c.xz*=rot(-.3);
 d=U(d,box(c,vec3(.19,.15,.08),.08),7.);
 d=U(d,min(cap(c,vec3(-.08,0.,.09),vec3(-.025,-.05,.09),.022),cap(c,vec3(-.025,-.05,.09),vec3(.085,.06,.09),.022)),1.);
 return d;}
vec3 nor(vec3 p){vec2 e=vec2(.0015,-.0015);return normalize(e.xyy*map(p+e.xyy).x+e.yyx*map(p+e.yyx).x+e.yxy*map(p+e.yxy).x+e.xxx*map(p+e.xxx).x);}
vec3 bg(vec2 uv){
 vec3 c=mix(vec3(.020,.020,.024),vec3(.075,.06,.16),smoothstep(-.45,.35,uv.y));
 c+=vec3(.22,.16,.55)*exp(-9.*dot(uv-vec2(.28,.2),uv-vec2(.28,.2)));
 vec2 g=floor(uv*70.);float n=fract(sin(dot(g,vec2(12.9,78.2)))*43758.5);
 c+=step(.992,n)*smoothstep(.45,.1,length(fract(uv*70.)-.5))*(.45+.3*sin(T*2.+n*90.))*smoothstep(-.1,.2,uv.y);
 vec3 day=mix(vec3(.965,.965,.976),vec3(.80,.78,.98),smoothstep(-.45,.4,uv.y));
 day=mix(day,vec3(.93,.92,1.),exp(-9.*dot(uv-vec2(.28,.2),uv-vec2(.28,.2))));
 return mix(c,day,L);}
void main(){
 vec2 uv=(gl_FragCoord.xy-.5*R)/R.y;
 uv.x-=(R.x/R.y-1.133)*.4;
 vec3 ro=vec3(0.,0.,6.),rd=normalize(vec3(uv,-1.8)),col=bg(uv);
 float t=3.5;
 if(uv.y>-.14&&uv.x>-.16)for(int i=0;i<90;i++){vec3 p=ro+rd*t;vec2 h=map(p);
  if(h.x<.0012){vec3 n=nor(p),v=-rd,l=normalize(vec3(-.5,.8,.7));float m=h.y;
   vec3 a=m<1.5?vec3(.82,.82,.9):m<2.5?vec3(.36,.28,.85):m<3.5?vec3(.015,.015,.04):m<4.5?vec3(.2,.9,1.):m<5.5?vec3(1.,.35,.65):m<6.5?vec3(.24,.18,.62):vec3(.03,.42,.52);
   float dif=max(dot(n,l),0.),ao=clamp(map(p+n*.12).x/.12,0.,1.)*.55+.45;
   float spec=pow(max(dot(n,normalize(l+v)),0.),70.);
   float fr=pow(1.-max(dot(n,v),0.),3.);vec3 r=reflect(rd,n);
   vec3 env=mix(vec3(.04,.03,.1),vec3(.55,.55,.85),smoothstep(-.2,.9,r.y))+vec3(1.)*smoothstep(.9,.97,dot(r,normalize(vec3(.6,.5,.6))));
   col=a*(.2+.75*dif+.18*max(n.y,0.))*ao+spec*.7+env*(m>2.5&&m<3.5?.28:.07)+fr*vec3(.45,.35,1.)*.8;
   col+=a*max(dot(n,normalize(vec3(.8,-.1,-.4))),0.)*vec3(.3,.7,1.)*.35;
   if(m>3.5&&m<5.5)col=a*(.95+.3*dif)+spec;
   break;}
  t+=h.x*.85;if(t>9.)break;}
 gl_FragColor=vec4(col,1.);}`;
  function setup() {
    function sh(t, s) { var o = gl.createShader(t); gl.shaderSource(o, s); gl.compileShader(o); return o; }
    var pr = gl.createProgram(); gl.attachShader(pr, sh(35633, vs)); gl.attachShader(pr, sh(35632, fs)); gl.linkProgram(pr);
    if (!gl.getProgramParameter(pr, gl.LINK_STATUS)) return false;
    gl.useProgram(pr);
    gl.bindBuffer(34962, gl.createBuffer()); gl.bufferData(34962, new Float32Array([-1, -1, 3, -1, -1, 3]), 35044);
    var a = gl.getAttribLocation(pr, 'p'); gl.enableVertexAttribArray(a); gl.vertexAttribPointer(a, 2, 5126, false, 0, 0);
    R = gl.getUniformLocation(pr, 'R'); T = gl.getUniformLocation(pr, 'T'); L = gl.getUniformLocation(pr, 'L');
    return true;
  }
  function paint(ms) {
    var k = Math.min(window.devicePixelRatio || 1, 2), w = Math.round(cv.clientWidth * k), h = Math.round(cv.clientHeight * k);
    if (!w || !h) return;
    if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
    gl.viewport(0, 0, w, h);
    gl.uniform2f(R, w, h); gl.uniform1f(T, still ? 1 : ms / 1000);
    gl.uniform1f(L, document.documentElement.getAttribute('data-theme') === 'light' ? 1 : 0);
    gl.drawArrays(4, 0, 3);
  }
  function frame(ms) {
    if (dead || !seen || document.hidden || !cv.isConnected) { running = false; return; }
    if (ms - last >= 32) { last = ms; paint(ms); }
    if (still) { running = false; return; }
    requestAnimationFrame(frame);
  }
  function wake() { if (cv && !running && !dead) { running = true; last = -100; requestAnimationFrame(frame); } }
  function make() {
    cv = document.createElement('canvas'); cv.className = 'dh-bot3d';
    gl = cv.getContext('webgl', { antialias: false, powerPreference: 'low-power' });
    if (!gl || !setup()) { dead = true; return; }
    cv.addEventListener('webglcontextlost', function (e) { e.preventDefault(); dead = true; if (cv.parentNode) cv.parentNode.removeChild(cv); cv = null; });
    if (window.IntersectionObserver) new IntersectionObserver(function (es) { seen = es[es.length - 1].isIntersecting; if (seen) wake(); }).observe(cv);
    document.addEventListener('visibilitychange', wake);
    window.addEventListener('tfx-theme', wake); window.addEventListener('resize', wake);
  }
  window.TFBot = {
    mount: function (holder) {
      if (!cv) { if (dead) return; make(); }
      if (dead) return;
      holder.appendChild(cv); wake();
    }
  };
})();
