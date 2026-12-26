/* gl.js - draws the picture with WebGL2 when an effect is on (or when the software decoder is used).
 * With every effect off the normal <video> element is shown and this file does nothing.
 * The "HQ" scaler and the sharpener follow AMD FidelityFX Super Resolution 1.0 (MIT licence). */

const VS = `#version 300 es
out vec2 v; void main(){ vec2 p=vec2((gl_VertexID<<1)&2, gl_VertexID&2); v=p; gl_Position=vec4(p*2.-1.,0.,1.); }`;
const HEAD = `#version 300 es
precision highp float; precision highp int; precision highp sampler2D; in vec2 v; out vec4 o;
`;

const PQ_TONE = `vec3 pq(vec3 x){ x=pow(max(x,0.),vec3(1./78.84375)); return pow(max(x-.8359375,0.)/(18.8515625-18.6875*x),vec3(1./.1593017578125))*10000.; }
vec3 tone(vec3 c){ // to SDR: keeps mid tones, rolls off the highlights
  c/=203.; float m=max(max(c.r,c.g),c.b); if(m<=0.) return vec3(0.);
  float w=max(uPeak/203.,1.5), k=.62; float t=m<=k?m:k+(1.-k)*(1.-exp(-(m-k)/(1.-k)))/(1.-exp(-(w-k)/(1.-k)));
  vec3 r=c*(t/m); return mix(r,vec3(t),clamp((m-1.)/(w*1.6),0.,.55)); }`;
/* Dolby Vision profile 5: IPT-PQ-c2 -> normal RGB. The matrices are the fixed ones of that format. */
const DV5 = `vec3 dv5(vec3 i){
  vec3 l=vec3(i.x+.0975689*i.y+.205226*i.z, i.x-.113876*i.y+.133217*i.z, i.x+.0326151*i.y-.676887*i.z);
  l=pq(clamp(l,0.,1.));
  l=vec3(1.0425415*l.r-.0213013*l.g-.0213013*l.b, -.0213013*l.r+1.0425415*l.g-.0213013*l.b, -.0213013*l.r-.0213013*l.g+1.0425415*l.b);
  vec3 c=vec3(3.06441879*l.r-2.16597676*l.g+.10155818*l.b, -.65612108*l.r+1.78554118*l.g-.12943749*l.b, .01736321*l.r-.04725154*l.g+1.03004253*l.b);
  c=mat3(1.6605,-.1246,-.0182,-.5876,1.1329,-.1006,-.0728,-.0083,1.1187)*c;
  return clamp(pow(max(tone(max(c,0.)),0.),vec3(1./2.2)),0.,1.); }`;

const FS_YUV = HEAD + `
uniform sampler2D uY,uU,uV; uniform vec2 uS; uniform vec4 uCrop; uniform int uHi; uniform float uMax,uBits;
uniform int uFull,uSpace,uTrc,uIl,uDv; uniform vec2 uYs; uniform float uPeak;
float g(sampler2D t, vec2 p){ vec4 c=texture(t,p); return uHi==1 ? (c.r*255.+c.g*65280.)/uMax : c.r; }
float lum(vec2 p){
  if(uIl==0) return g(uY,p*uCrop.xy);
  float h=1./uS.y, l=floor(p.y*uS.y), c=g(uY,vec2(p.x,(l+.5)*h)*uCrop.xy);
  if(mod(l,2.)<.5) return c;
  float a=g(uY,vec2(p.x,(l-.5)*h)*uCrop.xy), b=g(uY,vec2(p.x,(l+1.5)*h)*uCrop.xy), m=(a+b)*.5;
  float comb=(a-c)*(b-c); return comb>.0006 ? m : c;
}
vec3 pq(vec3 x){ x=pow(max(x,0.),vec3(1./78.84375)); return pow(max(x-.8359375,0.)/(18.8515625-18.6875*x),vec3(1./.1593017578125))*10000.; }
vec3 hlg(vec3 x){ vec3 r=mix(x*x/3.,(exp((x-.55991073)/.17883277)+.28466892)/12.,step(.5,x));
  float y=dot(r,vec3(.2627,.678,.0593)); return r*pow(max(y,1e-6),.2)*1000.; }
vec3 tone(vec3 c){ // to SDR: keeps mid tones, rolls off the highlights
  c/=203.; float m=max(max(c.r,c.g),c.b); if(m<=0.) return vec3(0.);
  float w=max(uPeak/203.,1.5), k=.62; float t=m<=k?m:k+(1.-k)*(1.-exp(-(m-k)/(1.-k)))/(1.-exp(-(w-k)/(1.-k)));
  vec3 r=c*(t/m); return mix(r,vec3(t),clamp((m-1.)/(w*1.6),0.,.55)); }
DV5
void main(){
  vec2 p=vec2(v.x,1.-v.y); float y=lum(p), u=g(uU,p*uCrop.zw), w=g(uV,p*uCrop.zw);
  float s=exp2(uBits-8.), M=exp2(uBits)-1.;
  if(uDv==1){ o=vec4(dv5(vec3(y,u-128.*s/M,w-128.*s/M)),1.); return; }
  if(uFull==0){ y=(y*M-16.*s)/(219.*s); u=(u*M-128.*s)/(224.*s); w=(w*M-128.*s)/(224.*s); }
  else { u=u-128.*s/M; w=w-128.*s/M; }
  vec3 c;
  if(uSpace==9||uSpace==10) c=vec3(y+1.4746*w, y-.16455*u-.57135*w, y+1.8814*u);
  else if(uSpace==1) c=vec3(y+1.5748*w, y-.18733*u-.46812*w, y+1.8556*u);
  else if(uSpace==0) c=vec3(w+.5,y,u+.5);
  else c=vec3(y+1.402*w, y-.344136*u-.714136*w, y+1.772*u);
  if(uTrc==16||uTrc==18){
    vec3 l=uTrc==16?pq(clamp(c,0.,1.)):hlg(clamp(c,0.,1.));
    l=mat3(1.6605,-.1246,-.0182,-.5876,1.1329,-.1006,-.0728,-.0083,1.1187)*l;
    c=pow(max(tone(max(l,0.)),0.),vec3(1./2.2));
  }
  o=vec4(clamp(c,0.,1.),1.); }`.replace('DV5', DV5);

/* the same for a picture that the browser already turned into RGB as if it were BT.709 */
const FS_DV5 = HEAD + `uniform sampler2D uT; uniform float uPeak; PQ_TONE DV5
void main(){ vec3 c=texture(uT,v).rgb; float y=dot(c,vec3(.2126,.7152,.0722));
  o=vec4(dv5(vec3(y,(c.b-y)/1.8556,(c.r-y)/1.5748)),1.); }`.replace('PQ_TONE', PQ_TONE).replace('DV5', DV5);

const FS_COPY = HEAD + `uniform sampler2D uT; void main(){ o=texture(uT,v); }`;

const FS_DEBAND = HEAD + `
uniform sampler2D uT; uniform vec2 uPx; uniform float uK,uT0;
float h(vec2 p){ return fract(sin(dot(p,vec2(12.9898,78.233))+uT0)*43758.5453); }
void main(){ vec3 c=texture(uT,v).rgb; float r=h(gl_FragCoord.xy);
  for(int i=1;i<=3;i++){ float a=h(gl_FragCoord.xy+float(i)*7.1)*6.2831, d=float(i)*(5.+9.*r);
    vec2 e=vec2(cos(a),sin(a))*d*uPx; vec2 f=vec2(-e.y,e.x);
    vec3 m=(texture(uT,v+e).rgb+texture(uT,v-e).rgb+texture(uT,v+f).rgb+texture(uT,v-f).rgb)*.25;
    vec3 t=vec3(uK*(.022/float(i))); c=mix(c,m,step(abs(m-c),t)); }
  o=vec4(c+(h(gl_FragCoord.yx+3.3)-.5)*(uK*1.6/255.),1.); }`;

const FS_BICUBIC = HEAD + `
uniform sampler2D uT; uniform vec2 uSz;
void main(){ vec2 p=v*uSz, c=floor(p-.5)+.5, f=p-c, f2=f*f, f3=f2*f;
  vec2 w0=-.5*f3+f2-.5*f, w1=1.5*f3-2.5*f2+1., w2=-1.5*f3+2.*f2+.5*f, w3=.5*f3-.5*f2;
  vec2 g=w1+w2, t0=(c-1.)/uSz, t1=(c+w2/g)/uSz, t3=(c+2.)/uSz;
  vec4 r=texture(uT,vec2(t1.x,t0.y))*g.x*w0.y+texture(uT,vec2(t0.x,t1.y))*w0.x*g.y+texture(uT,t1)*g.x*g.y
        +texture(uT,vec2(t3.x,t1.y))*w3.x*g.y+texture(uT,vec2(t1.x,t3.y))*g.x*w3.y;
  float w=g.x*w0.y+w0.x*g.y+g.x*g.y+w3.x*g.y+g.x*w3.y; o=vec4(clamp(r.rgb/w,0.,1.),1.); }`;

const FS_EASU = HEAD + `
uniform sampler2D uT; uniform vec2 uSz; uniform float uWarp;
float L(vec3 c){ return c.b*.5+c.r*.5+c.g; }
void S(inout vec2 d,inout float n,float w,float a,float b,float c,float e,float f){
  float x=max(abs(e-c),abs(c-b)), dx=e-b; d.x+=dx*w; x=clamp(abs(dx)/max(x,1e-5),0.,1.); n+=x*x*w;
  float y=max(abs(f-c),abs(c-a)), dy=f-a; d.y+=dy*w; y=clamp(abs(dy)/max(y,1e-5),0.,1.); n+=y*y*w; }
void T(inout vec3 C,inout float W,vec2 q,vec2 d,vec2 n,float l,float k,vec3 c){
  vec2 u=vec2(dot(q,d),dot(q,vec2(-d.y,d.x)))*n; float r=min(dot(u,u),k);
  float b=.4*r-1., a=l*r-1.; b*=b; a*=a; b=1.5625*b-.5625; float w=b*a; C+=c*w; W+=w; }
#define G(x,y) texelFetch(uT,clamp(ivec2(f)+ivec2(x,y),ivec2(0),ivec2(uSz)-1),0).rgb
void main(){ vec2 p=v*uSz-.5;
  if(uWarp>0.){ // thin the lines (for drawings): move the sampling point away from edges
    vec2 e=1./uSz; float a=L(texture(uT,v+vec2(-e.x,0.)).rgb),b=L(texture(uT,v+vec2(e.x,0.)).rgb),
      c=L(texture(uT,v+vec2(0.,-e.y)).rgb),d=L(texture(uT,v+vec2(0.,e.y)).rgb),m=L(texture(uT,v).rgb);
    vec2 g=vec2(b-a,d-c); float dark=clamp((a+b+c+d)*.25-m,-.25,.25);
    p+=clamp(g*dark*10.*uWarp,-.55,.55); }
  vec2 f=floor(p); p-=f;
  vec3 b=G(0,-1),c=G(1,-1),e=G(-1,0),F=G(0,0),g=G(1,0),h=G(2,0),i=G(-1,1),j=G(0,1),k=G(1,1),l=G(2,1),n=G(0,2),q=G(1,2);
  float bL=L(b),cL=L(c),eL=L(e),fL=L(F),gL=L(g),hL=L(h),iL=L(i),jL=L(j),kL=L(k),lL=L(l),nL=L(n),oL=L(q);
  vec2 d=vec2(0.); float len=0.;
  S(d,len,(1.-p.x)*(1.-p.y),bL,eL,fL,gL,jL); S(d,len,p.x*(1.-p.y),cL,fL,gL,hL,kL);
  S(d,len,(1.-p.x)*p.y,fL,iL,jL,kL,nL); S(d,len,p.x*p.y,gL,jL,kL,lL,oL);
  float r=dot(d,d); if(r<1./32768.) d=vec2(1.,0.); else d*=inversesqrt(r);
  len=len*.5; len*=len; float st=1./max(abs(d.x),abs(d.y)); vec2 n2=vec2(1.+(st-1.)*len,1.-.5*len);
  float lob=.5+(.21-.5)*len, clp=1./lob; vec3 mn=min(min(F,g),min(j,k)), mx=max(max(F,g),max(j,k));
  vec3 C=vec3(0.); float W=0.;
  T(C,W,vec2(0.,-1.)-p,d,n2,lob,clp,b); T(C,W,vec2(1.,-1.)-p,d,n2,lob,clp,c); T(C,W,vec2(-1.,1.)-p,d,n2,lob,clp,i);
  T(C,W,vec2(0.,1.)-p,d,n2,lob,clp,j); T(C,W,vec2(0.,0.)-p,d,n2,lob,clp,F); T(C,W,vec2(-1.,0.)-p,d,n2,lob,clp,e);
  T(C,W,vec2(1.,1.)-p,d,n2,lob,clp,k); T(C,W,vec2(2.,1.)-p,d,n2,lob,clp,l); T(C,W,vec2(2.,0.)-p,d,n2,lob,clp,h);
  T(C,W,vec2(1.,0.)-p,d,n2,lob,clp,g); T(C,W,vec2(1.,2.)-p,d,n2,lob,clp,q); T(C,W,vec2(0.,2.)-p,d,n2,lob,clp,n);
  o=vec4(clamp(C/W,mn,mx),1.); }`;

const FS_AVG = HEAD + `uniform sampler2D uT,uOld; uniform float uA;
void main(){ vec3 c=vec3(0.); for(int y=0;y<6;y++) for(int x=0;x<8;x++) c+=textureLod(uT,(vec2(x,y)+.5)/vec2(8.,6.),4.).rgb;
  float l=dot(c/48.,vec3(.2126,.7152,.0722)); o=vec4(mix(texture(uOld,vec2(.5)).r,l,uA)); }`;

const FS_FINAL = HEAD + `
uniform sampler2D uT,uSrc,uAvg; uniform vec2 uPx; uniform float uSharp,uBri,uCon,uSat,uGam,uWarm,uEn,uSplit,uHdr,uNite;
uniform int uVr,uSt; uniform vec4 uView; uniform float uAsp;
const vec3 Y=vec3(.2126,.7152,.0722);
vec3 rcas(vec2 p){ vec3 e=texture(uT,p).rgb; if(uSharp<=0.) return e;
  vec3 b=texture(uT,p-vec2(0.,uPx.y)).rgb,d=texture(uT,p-vec2(uPx.x,0.)).rgb,f=texture(uT,p+vec2(uPx.x,0.)).rgb,h=texture(uT,p+vec2(0.,uPx.y)).rgb;
  vec3 mn=min(min(b,d),min(f,h)),mx=max(max(b,d),max(f,h));
  vec3 a=mn/max(4.*mx,vec3(1e-4)), c=(1.-mx)/min(4.*mn-4.,vec3(-1e-4)); vec3 l=max(-a,c);
  float k=max(-.1875,min(max(l.r,max(l.g,l.b)),0.))*uSharp; return clamp((k*(b+d+f+h)+e)/(4.*k+1.),0.,1.); }
vec3 look(vec3 c, vec2 p){
  if(uEn>0.){ float m=texture(uAvg,vec2(.5)).r; // smart enhance: lifts dark scenes, adds depth and gentle colour
    float g=mix(1.,clamp(1.+(.36-m)*.85,.9,1.32),uEn); c=pow(max(c,0.),vec3(1./g));
    vec3 bl=textureLod(uSrc,p,4.5).rgb; bl=pow(max(bl,0.),vec3(1./g)); float dl=dot(c,Y)-dot(bl,Y); c+=clamp(dl,-.25,.25)*.22*uEn;
    float l=dot(c,Y),s=max(c.r,max(c.g,c.b))-min(c.r,min(c.g,c.b)); c=mix(vec3(l),c,1.+.34*uEn*(1.-clamp(s*1.2,0.,1.)));
    c=mix(c,c*c*(3.-2.*c),.16*uEn); }
  if(uHdr>0.){ float l=dot(c,Y); vec3 x=c*(1.+.55*uHdr*smoothstep(.45,1.,l)); x=mix(vec3(dot(x,Y)),x,1.+.28*uHdr);
    float w=max(x.r,max(x.g,x.b)); x=w>1.?mix(x/w,vec3(1.),clamp((w-1.)*.5,0.,.6)):x; c=mix(c,x-.018*uHdr*(1.-l),1.); }
  c=(c-.5)*uCon+.5+uBri*.5; c=pow(max(c,0.),vec3(1./uGam)); c=mix(vec3(dot(c,Y)),c,uSat);
  c*=vec3(1.+.12*uWarm,1.+.02*uWarm,1.-.16*uWarm); if(uNite>0.) c*=mix(vec3(1.),vec3(1.,.86,.68),uNite);
  return clamp(c,0.,1.); }
void main(){ vec2 p=v;
  if(uVr>0){ vec2 q=(v*2.-1.)*vec2(uAsp,1.)*tan(uView.z*.5); vec3 r=normalize(vec3(q,-1.));
    float ro=uView.w,cr=cos(ro),sr=sin(ro); r.xy=mat2(cr,sr,-sr,cr)*r.xy;
    float cp=cos(uView.y),sp=sin(uView.y); r=vec3(r.x,cp*r.y-sp*r.z,sp*r.y+cp*r.z);
    float cy=cos(uView.x),sy=sin(uView.x); r=vec3(cy*r.x-sy*r.z,r.y,sy*r.x+cy*r.z);
    float lo=atan(r.x,-r.z), la=asin(clamp(r.y,-1.,1.)); vec2 t=vec2(lo/6.2831853+.5,la/3.14159265+.5);
    if(uVr==2){ t.x=(t.x-.25)*2.; if(t.x<0.||t.x>1.){ o=vec4(0.,0.,0.,1.); return; } }
    if(uVr==3){ float a=acos(clamp(-r.z,-1.,1.)),k=a/3.14159265; vec2 d=length(r.xy)>1e-5?normalize(r.xy):vec2(0.); t=.5+d*k;
      if(k>.5){ o=vec4(0.,0.,0.,1.); return; } }
    if(uSt==1) t.x*=.5; else if(uSt==2) t.y=t.y*.5+.5;
    o=vec4(look(texture(uT,t).rgb,t),1.); return; }
  if(uSplit>=0.&&v.x>uSplit){ o=vec4(texture(uSrc,p).rgb,1.); if(v.x-uSplit<uPx.x*2.) o=vec4(1.); return; }
  o=vec4(look(rcas(p),p),1.); }`;

/* smooth motion: find how blocks moved between two frames, then build the picture in between */
const FS_LUMA = HEAD + `uniform sampler2D uT; void main(){ o=vec4(vec3(dot(textureLod(uT,v,uLodd).rgb,vec3(.299,.587,.114))),1.); }`
  .replace('uniform sampler2D uT;', 'uniform sampler2D uT; uniform float uLodd;');
const FS_ME = HEAD + `
uniform sampler2D uA,uB,uM; uniform vec2 uPx; uniform int uR; uniform float uHas;
float sad(vec2 m){ float s=0.; for(int y=-2;y<=2;y++) for(int x=-2;x<=2;x++){ vec2 q=v+vec2(x,y)*uPx*1.5;
  s+=abs(texture(uA,q-m*.5).r-texture(uB,q+m*.5).r); } return s; }
void main(){ vec2 b=vec2(0.); if(uHas>0.){ b=texture(uM,v).xy; }
  float best=sad(vec2(0.))*.96-.02; vec2 r=vec2(0.); float c0=sad(b); if(c0<best){ best=c0; r=b; }
  if(uHas>0.) for(int i=0;i<4;i++){ vec2 n=texture(uM,v+vec2((i&1)*2-1,(i>>1)*2-1)*uPx*4.).xy; float c=sad(n); if(c<best){ best=c; r=n; } }
  vec2 z=r; for(int y=-uR;y<=uR;y++) for(int x=-uR;x<=uR;x++){ if(x==0&&y==0) continue; vec2 m=z+vec2(x,y)*uPx;
    float c=sad(m)+.004*float(abs(x)+abs(y)); if(c<best){ best=c; r=m; } }
  o=vec4(r,best,1.); }`;
const FS_MC = HEAD + `
uniform sampler2D uA,uB,uM; uniform float uP; uniform vec2 uPx;
void main(){ vec3 m=texture(uM,v).xyz*.4+(texture(uM,v+vec2(uPx.x,0.)).xyz+texture(uM,v-vec2(uPx.x,0.)).xyz+texture(uM,v+vec2(0.,uPx.y)).xyz+texture(uM,v-vec2(0.,uPx.y)).xyz)*.15;
  vec3 a=texture(uA,v-m.xy*uP).rgb, b=texture(uB,v+m.xy*(1.-uP)).rgb; float d=dot(abs(a-b),vec3(.333));
  vec3 c=mix(a,b,uP); float bad=smoothstep(.10,.28,d)+smoothstep(2.2,4.5,m.z); vec3 s=uP<.5?texture(uA,v).rgb:texture(uB,v).rgb;
  o=vec4(mix(c,s,clamp(bad,0.,1.)),1.); }`;

const DEF = {
  brightness: 0, contrast: 1, saturation: 1, gamma: 1, warmth: 0, enhance: 0, upscale: 'off', sharpen: 0, deband: 0,
  dv5: false, force: false, compare: false, split: 0.5, smooth: false, hdr: 0, night: 0, vr: 'off', stereo: 'mono', yaw: 0, pitch: 0, roll: 0, fov: 90
};

export class Painter {
  static supported() {
    try { const c = document.createElement('canvas'); return !!c.getContext('webgl2'); } catch (e) { return false; }
  }
  constructor(canvas) {
    this.canvas = canvas;
    this.o = Object.assign({}, DEF);
    this.progs = {};
    this.tex = {};
    this.fbo = {};
    this.src = null;               // 'video' | 'yuv'
    this.w = this.h = 0;
    this.outW = this.outH = 0;
    this.frameNo = 0;
    this.init();
    canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); this.lost = true; });
    canvas.addEventListener('webglcontextrestored', () => { this.lost = false; this.progs = {}; this.tex = {}; this.fbo = {}; this.init(); });
  }
  init() {
    const gl = this.gl = this.canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, stencil: false, powerPreference: 'high-performance' });
    if (!gl) throw new Error('no webgl2');
    this.half = !!(gl.getExtension('EXT_color_buffer_half_float') || gl.getExtension('EXT_color_buffer_float'));
    gl.getExtension('OES_texture_float_linear');
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    this.vao = gl.createVertexArray();
    gl.bindVertexArray(this.vao);
    this.maxTex = gl.getParameter(gl.MAX_TEXTURE_SIZE);
  }
  set(o) { Object.assign(this.o, o); }
  /** true when the plain <video> cannot show what the user asked for */
  static needed(o) {
    const x = Object.assign({}, DEF, o);
    return x.force || x.dv5 || x.enhance > 0 || x.upscale !== 'off' || x.sharpen > 0 || x.deband > 0 || x.smooth || x.hdr > 0 || x.vr !== 'off' ||
      Math.abs(x.gamma - 1) > 0.001 || Math.abs(x.warmth) > 0.001 || x.night > 0 || x.compare;
  }

  prog(name, fs) {
    if (this.progs[name]) return this.progs[name];
    const gl = this.gl, mk = (t, s) => {
      const x = gl.createShader(t);
      gl.shaderSource(x, s);
      gl.compileShader(x);
      if (!gl.getShaderParameter(x, gl.COMPILE_STATUS) && !gl.isContextLost()) throw new Error(name + ': ' + gl.getShaderInfoLog(x));
      return x;
    };
    const p = gl.createProgram();
    gl.attachShader(p, mk(gl.VERTEX_SHADER, VS));
    gl.attachShader(p, mk(gl.FRAGMENT_SHADER, fs));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS) && !gl.isContextLost()) throw new Error(name + ': ' + gl.getProgramInfoLog(p));
    const u = {}, n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
    for (let i = 0; i < n; i++) { const a = gl.getActiveUniform(p, i); u[a.name] = [gl.getUniformLocation(p, a.name), a.type]; }
    return (this.progs[name] = { p, u });
  }
  texture(name, filter) {
    const gl = this.gl;
    let t = this.tex[name];
    if (!t) {
      t = this.tex[name] = { t: gl.createTexture(), w: 0, h: 0, f: 0 };
      gl.bindTexture(gl.TEXTURE_2D, t.t);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter || gl.LINEAR);
    }
    return t;
  }
  target(name, w, h, fmt) {
    const gl = this.gl, t = this.texture(name);
    fmt = fmt || gl.RGBA8;
    if (t.w !== w || t.h !== h || t.f !== fmt || !this.fbo[name]) {
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, t.t);
      if (fmt === gl.RGBA16F) gl.texImage2D(gl.TEXTURE_2D, 0, fmt, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null);
      else gl.texImage2D(gl.TEXTURE_2D, 0, fmt, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      t.w = w; t.h = h; t.f = fmt;
      if (!this.fbo[name]) this.fbo[name] = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo[name]);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t.t, 0);
    }
    return t;
  }
  run(name, fs, out, w, h, un) {
    const gl = this.gl, P = this.prog(name, fs);
    gl.bindFramebuffer(gl.FRAMEBUFFER, out ? this.fbo[out] : null);
    gl.viewport(0, 0, w, h);
    gl.useProgram(P.p);
    let unit = 0;
    for (const k in un) {
      const l = P.u[k];
      if (!l) continue;
      const val = un[k];
      if (l[1] === gl.SAMPLER_2D) {
        gl.activeTexture(gl.TEXTURE0 + unit);
        gl.bindTexture(gl.TEXTURE_2D, val.t);
        gl.uniform1i(l[0], unit++);
      } else if (l[1] === gl.INT || l[1] === gl.BOOL) gl.uniform1i(l[0], val);
      else if (l[1] === gl.FLOAT) gl.uniform1f(l[0], val);
      else if (l[1] === gl.FLOAT_VEC2) gl.uniform2f(l[0], val[0], val[1]);
      else if (l[1] === gl.FLOAT_VEC4) gl.uniform4f(l[0], val[0], val[1], val[2], val[3]);
    }
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.activeTexture(gl.TEXTURE0);
  }

  /* ---- input ---- */
  swap() { const a = this.tex.cur, f = this.fbo.cur; this.tex.cur = this.tex.prev; this.fbo.cur = this.fbo.prev; this.tex.prev = a; this.fbo.prev = f; }

  /** take the picture that the <video> element shows now */
  grab(video) {
    const gl = this.gl, w = video.videoWidth, h = video.videoHeight;
    if (!w || !h || this.lost || video.readyState < 2) return false;
    if (this.o.smooth) this.swap();
    const k = Math.min(1, this.maxTex / Math.max(w, h));
    const t = this.texture('cur');
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, t.t);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.pixelStorei(gl.UNPACK_ROW_LENGTH, 0);
    try { gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, video); } finally { gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false); }
    t.w = w; t.h = h; t.f = gl.RGBA8;
    if (this.o.dv5) {
      this.target('dv', w, h);
      this.run('dv5', FS_DV5, 'dv', w, h, { uT: t, uPeak: this.peak || 1000 });
      const x = this.tex.cur, f = this.fbo.cur;
      this.tex.cur = this.tex.dv; this.fbo.cur = this.fbo.dv; this.tex.dv = x; this.fbo.dv = f;
    }
    this.w = w; this.h = h; this.src = 'video';
    this.sar = 1;
    this.fresh = true;
    this.frameNo++;
    return k > 0;
  }
  /** a frame of the software decoder */
  setFrame(f) {
    const gl = this.gl;
    if (this.lost) return;
    const hi = f.bits > 8, bpp = hi ? 2 : 1;
    const put = (name, buf, stride, h) => {
      const t = this.texture(name), w = stride / bpp;
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, t.t);
      const fmt = hi ? gl.RG : gl.RED, ifmt = hi ? gl.RG8 : gl.R8, u8 = new Uint8Array(buf);
      gl.pixelStorei(gl.UNPACK_ROW_LENGTH, 0);
      if (t.w !== w || t.h !== h || t.f !== ifmt) { gl.texImage2D(gl.TEXTURE_2D, 0, ifmt, w, h, 0, fmt, gl.UNSIGNED_BYTE, u8); t.w = w; t.h = h; t.f = ifmt; }
      else gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, w, h, fmt, gl.UNSIGNED_BYTE, u8);
      return t;
    };
    const cw = -(-f.w >> f.sx), ch = -(-f.h >> f.sy);
    const y = put('y', f.y, f.l[0], f.h), u = put('u', f.u, f.l[1], ch), vv = put('v', f.v, f.l[2], ch);
    if (this.o.smooth) this.swap();
    const k = Math.min(1, this.maxTex / Math.max(f.w, f.h));
    this.target('cur', Math.round(f.w * k), Math.round(f.h * k));
    let space = f.space;
    if (space === 2 || space === 3) space = f.h >= 720 ? 1 : 6;
    this.run('yuv', FS_YUV, 'cur', this.tex.cur.w, this.tex.cur.h, {
      uY: y, uU: u, uV: vv, uS: [f.w, f.h], uCrop: [f.w / y.w, 1, cw / u.w, 1], uHi: hi ? 1 : 0, uMax: Math.pow(2, f.bits) - 1, uBits: f.bits,
      uFull: f.range === 2 ? 1 : 0, uSpace: space, uTrc: f.trc, uIl: f.il ? 1 : 0, uDv: this.o.dv5 ? 1 : 0, uPeak: f.peak || this.peak || 1000
    });
    this.w = f.w; this.h = f.h; this.src = 'yuv';
    this.sar = f.sar || 1;
    this.fresh = true;
    this.frameNo++;
  }

  /** size of the picture on screen, in real pixels */
  size(w, h) {
    w = Math.max(2, Math.round(w)); h = Math.max(2, Math.round(h));
    const k = Math.min(1, 3840 / w, 2160 / h, this.maxTex / Math.max(w, h));
    this.outW = Math.round(w * k); this.outH = Math.round(h * k);
  }

  paint(phase) {
    const gl = this.gl, o = this.o;
    if (this.lost || !this.w || !this.tex.cur) return false;
    let W = this.outW || this.w, H = this.outH || this.h;
    const up = o.upscale !== 'off' && o.vr === 'off';
    if (!up && o.vr === 'off') { const k = Math.min(1, this.w / W); W = Math.round(W * k); H = Math.round(H * k); }
    if (this.canvas.width !== W || this.canvas.height !== H) { this.canvas.width = W; this.canvas.height = H; }
    let img = this.tex.cur;
    if (o.smooth && phase != null && phase < 1 && this.tex.prev && this.tex.prev.w === img.w && this.tex.prev.h === img.h) {
      this.motion();
      this.target('mid', img.w, img.h);
      this.run('mc', FS_MC, 'mid', img.w, img.h, { uA: this.tex.prev, uB: this.tex.cur, uM: this.tex.mv0, uP: phase, uPx: [1 / this.tex.mv0.w, 1 / this.tex.mv0.h] });
      img = this.tex.mid;
    }
    const src = img;
    if (o.deband > 0) {
      this.target('db', img.w, img.h);
      this.run('deband', FS_DEBAND, 'db', img.w, img.h, { uT: img, uPx: [1 / img.w, 1 / img.h], uK: o.deband, uT0: this.frameNo % 97 });
      img = this.tex.db;
    }
    let sharp = o.sharpen + o.enhance * 0.45;
    if (up) {
      const m = o.upscale, big = W > img.w * 1.02 || H > img.h * 1.02;
      if (big) {
        this.target('up', W, H);
        if (m === 'sharp') this.run('cub', FS_BICUBIC, 'up', W, H, { uT: img, uSz: [img.w, img.h] });
        else this.run('easu', FS_EASU, 'up', W, H, { uT: img, uSz: [img.w, img.h], uWarp: m === 'anime' ? 1 : 0 });
        img = this.tex.up;
      }
      sharp += m === 'sharp' ? 0.75 : m === 'hq' ? 0.5 : 0.35;
    }
    const mip = o.enhance > 0;
    if (mip && (this.fresh || src !== this.tex.cur)) {
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, src.t);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.generateMipmap(gl.TEXTURE_2D);
      const a = this.av ? 'avA' : 'avB', b = this.av ? 'avB' : 'avA', f = this.half ? gl.RGBA16F : gl.RGBA8;
      const first = !this.tex.avA;
      this.target('avA', 1, 1, f); this.target('avB', 1, 1, f);
      this.run('avg', FS_AVG, a, 1, 1, { uT: src, uOld: this.tex[b], uA: first ? 1 : 0.06 });
      this.av = !this.av;
      this.avg = this.tex[a];
    }
    const vr = { off: 0, '360': 1, '180': 2, fisheye: 3 }[o.vr] || 0;
    this.run('final', FS_FINAL, null, W, H, {
      uT: img, uSrc: src, uAvg: this.avg || src, uPx: [1 / img.w, 1 / img.h], uSharp: Math.min(1, sharp), uBri: o.brightness, uCon: o.contrast,
      uSat: o.saturation, uGam: o.gamma, uWarm: o.warmth, uEn: o.enhance, uSplit: o.compare ? o.split : -1, uHdr: o.hdr, uNite: o.night,
      uVr: vr, uSt: { mono: 0, sbs: 1, tb: 2 }[o.stereo] || 0, uView: [o.yaw, o.pitch, o.fov * Math.PI / 180, o.roll], uAsp: W / H
    });
    this.fresh = false;
    return true;
  }
  motion() {
    if (this.mvFrame === this.frameNo) return;
    this.mvFrame = this.frameNo;
    const gl = this.gl, f = this.half ? gl.RGBA16F : 0;
    if (!f) return;
    for (const n of ['prev', 'cur']) {
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.tex[n].t);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.generateMipmap(gl.TEXTURE_2D);
    }
    const c = this.tex.cur, base = Math.max(1, Math.round(c.w / 240));
    const W = Math.round(c.w / base), H = Math.round(c.h / base);
    for (let l = 2; l >= 0; l--) {
      const w = Math.max(8, W >> l), h = Math.max(8, H >> l), lod = Math.log2(base) + l;
      this.target('a' + l, w, h); this.target('b' + l, w, h); this.target('mv' + l, w, h, f);
      this.run('luma', FS_LUMA, 'a' + l, w, h, { uT: this.tex.prev, uLodd: lod });
      this.run('luma', FS_LUMA, 'b' + l, w, h, { uT: this.tex.cur, uLodd: lod });
      this.run('me', FS_ME, 'mv' + l, w, h, {
        uA: this.tex['a' + l], uB: this.tex['b' + l], uM: this.tex[l === 2 ? 'a2' : 'mv' + (l + 1)], uPx: [1 / w, 1 / h], uR: l === 2 ? 3 : 1, uHas: l === 2 ? 0 : 1
      });
    }
  }
  canSmooth() { return this.half; }
  destroy() {
    const e = this.gl && this.gl.getExtension('WEBGL_lose_context');
    if (e) e.loseContext();
  }
}
