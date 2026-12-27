// Injected only into the isolated fullscreen document. All handles use screen pixels.
function installSvgEditor(send) {
  const svg = document.querySelector('svg');
  if (!svg) return;
  for (let node = svg; node; node = node.parentElement) {
    node.style.cssText += ';display:block!important;width:100%!important;height:100%!important;max-width:none!important;max-height:none!important;padding:0!important;margin:0!important;overflow:hidden!important;box-sizing:border-box!important';
  }
  if (!svg.hasAttribute('viewBox')) {
    const width = parseFloat(svg.getAttribute('width')), height = parseFloat(svg.getAttribute('height'));
    if (width > 0 && height > 0) svg.setAttribute('viewBox', '0 0 ' + width + ' ' + height);
  }
  svg.setAttribute('tabindex','-1');
  svg.style.cssText += ';outline:none;touch-action:none;user-select:none;-webkit-touch-callout:none';
  // Isolate the selection from rules like svg * { ... } in generated drawings.
  const host = document.createElement('div');
  host.style.cssText='position:fixed!important;inset:0!important;pointer-events:none!important;z-index:2147483647';
  document.body.append(host);
  const shadow = host.attachShadow({mode:'open'});
  const layer = document.createElementNS(svg.namespaceURI, 'svg');
  layer.style.cssText = 'position:fixed!important;inset:0!important;width:100%!important;height:100%!important;pointer-events:none!important;overflow:visible;z-index:2147483647';
  layer.setAttribute('aria-hidden', 'true');
  shadow.append(layer);
  const create = (tag, attrs) => {
    const node = document.createElementNS(svg.namespaceURI, tag);
    for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
    layer.append(node);
    return node;
  };
  const frame = create('polygon', {fill:'none',stroke:'#2970ff','stroke-width':1.5});
  const stem = create('line', {stroke:'#2970ff','stroke-width':1.5});
  const handles = ['nw','n','ne','e','se','s','sw','w','rotate'].map(name => {
    const handle = create('circle', {r:name==='rotate'?6:4.5,fill:'white',stroke:'#2970ff','stroke-width':1.6});
    const hit = create('circle', {r:11,fill:'transparent','data-grip':name});
    hit.style.cssText = 'pointer-events:all;touch-action:none;cursor:' + (name==='rotate'?'grab':name+'-resize');
    return {handle,hit};
  });
  let selected = null, drag = null;
  const history = [], redo = [];
  const originals = new Map();
  const point = (matrix,x,y) => new DOMPoint(x,y).matrixTransform(matrix);
  const coords = (node,p) => { node.setAttribute('cx',p.x); node.setAttribute('cy',p.y); };
  const draw = () => {
    layer.style.display = selected ? 'block' : 'none';
    if (!selected) return;
    const m = selected.getScreenCTM(), b = selected.getBBox();
    const corners = [[0,0],[1,0],[1,1],[0,1]].map(([u,v]) => point(m,b.x+u*b.width,b.y+v*b.height));
    frame.setAttribute('points',corners.map(p=>p.x+','+p.y).join(' '));
    const positions = [];
    corners.forEach((p,i) => {
      const q = corners[(i+1)%4];
      positions.push(p,{x:(p.x+q.x)/2,y:(p.y+q.y)/2});
    });
    const length = Math.hypot(m.c,m.d) || 1;
    let top = positions[1], end = {x:top.x-30*m.c/length,y:top.y-30*m.d/length};
    if (end.y < 12 || end.x < 12 || end.x > innerWidth-12 || end.y > innerHeight-12) {
      top = positions[5];
      end = {x:top.x+30*m.c/length,y:top.y+30*m.d/length};
    }
    positions.push(end);
    stem.setAttribute('x1',top.x);stem.setAttribute('y1',top.y);
    stem.setAttribute('x2',end.x);stem.setAttribute('y2',end.y);
    handles.forEach(({handle,hit},i) => {
      const hide = i<8 && i%2===1 && Math.hypot(positions[i-1].x-positions[i].x,positions[i-1].y-positions[i].y)<19;
      for (const el of [handle,hit]) { el.style.display = hide?'none':'block';coords(el,positions[i]); }
    });
  };
  const pick = (target, detail) => {
    const leaf = target.closest('[data-editor-index]');
    if (!leaf || !svg.contains(leaf)) return null;
    if (detail) return leaf;
    const groups = [];
    for (let n=leaf; n && n!==svg; n=n.parentElement) {
      if (n.matches('g[data-editor-index]')) groups.push(n);
    }
    return groups.find(g=>g.hasAttribute('aria-label') || g.querySelector(':scope > title'))
      || groups.find(g=>g.id || g.hasAttribute('data-name')) || groups[0] || leaf;
  };
  const apply = (node,values) => {
    const transform = values ? 'matrix('+values.join(' ')+')' : originals.get(node);
    if (transform == null) node.removeAttribute('transform');
    else node.setAttribute('transform',transform);
    draw();
  };
  const publish = (node,matrix) => send('svg_edit',{payload:{index:Number(node.dataset.editorIndex),matrix}});
  const choose = e => {
    if (e.target===host) return;
    selected = pick(e.target,e.altKey);
    draw();
  };
  document.addEventListener('contextmenu',choose,true);
  document.addEventListener('pointerdown', e => {
    if (!e.isPrimary || drag || !(e.target instanceof Element)) return;
    choose(e);
    if (!selected || e.button !== 0) return;
    e.preventDefault();
    svg.focus({preventScroll:true});
    const node = selected, box = node.getBBox(), screen = DOMMatrix.fromMatrix(node.getScreenCTM());
    const parent = DOMMatrix.fromMatrix(node.parentElement.getScreenCTM());
    if (!parent || !Number.isFinite(screen.inverse().a)) return;
    const grip = e.composedPath()[0].dataset.grip || 'move';
    const start = point(screen.inverse(),e.clientX,e.clientY);
    const center = point(screen,box.x+box.width/2,box.y+box.height/2);
    const before = node.getAttribute('transform');
    if (!originals.has(node)) originals.set(node,before);
    drag = {id:e.pointerId,node,box,screen,parent,start,center,grip,x:e.clientX,y:e.clientY,before};
    document.documentElement.setPointerCapture(e.pointerId);
  });
  document.addEventListener('pointermove',e=>{
    if (!drag || e.pointerId !== drag.id) return;
    const {node,box,screen,parent,start,center,grip,x,y} = drag;
    const dx = e.clientX-x, dy = e.clientY-y;
    if (!drag.after && Math.hypot(dx,dy)<3) return;
    let next;
    if (grip==='move') {
      next = new DOMMatrix().translate(dx,dy).multiply(screen);
    } else if (grip==='rotate') {
      const angle = (Math.atan2(e.clientY-center.y,e.clientX-center.x)-Math.atan2(y-center.y,x-center.x))*180/Math.PI;
      next = new DOMMatrix().translate(center.x,center.y).rotate(angle).translate(-center.x,-center.y).multiply(screen);
    } else {
      const p = point(screen.inverse(),e.clientX,e.clientY);
      const ax = box.x+(grip.includes('w')?box.width:0), ay = box.y+(grip.includes('n')?box.height:0);
      const vx = start.x-ax, vy = start.y-ay;
      let sx = 1, sy = 1;
      if (grip.length===2) {
        const span = vx*vx+vy*vy;
        if (!span) return;
        sx = sy = ((p.x-ax)*vx+(p.y-ay)*vy)/span;
      } else if (grip==='e' || grip==='w') {
        if (vx) sx = (p.x-ax)/vx;
      } else if (vy) sy = (p.y-ay)/vy;
      next = screen.translate(ax,ay).scale(Math.max(.04,sx),Math.max(.04,sy)).translate(-ax,-ay);
    }
    const m = parent.inverse().multiply(next);
    const values = [m.a,m.b,m.c,m.d,m.e,m.f].map(n=>+n.toFixed(8));
    if (!values.every(n=>Number.isFinite(n) && Math.abs(n)<=1e8)) return;
    drag.after = values;
    apply(node,values);
  });
  const finish = (cancel) => {
    if (!drag) return;
    const {node,after,before} = drag;
    drag = null;
    if (!after) return;
    if (cancel) {
      if (before===null) node.removeAttribute('transform'); else node.setAttribute('transform',before);
      draw();
      return;
    }
    history.push({node,after,previous:history.findLast(item=>item.node===node)?.after || null});
    redo.length = 0;
    publish(node,after);
  };
  document.addEventListener('pointerup',e=>{if(e.pointerId===drag?.id)finish(false);});
  document.addEventListener('pointercancel',e=>{if(e.pointerId===drag?.id)finish(true);});
  window.addEventListener('blur',()=>finish(false));
  window.addEventListener('resize',draw);
  document.addEventListener('keydown',e=>{
    if (e.key==='Escape' && drag) { e.preventDefault();finish(true);return; }
    if (!(e.ctrlKey || e.metaKey) || e.key.toLowerCase()!=='z' || drag) return;
    e.preventDefault();
    const item = (e.shiftKey?redo:history).pop();
    if (!item) return;
    (e.shiftKey?history:redo).push(item);
    selected=item.node;
    const matrix=e.shiftKey?item.after:item.previous;
    apply(selected,matrix);
    publish(selected,matrix);
  });
  draw();
  return () => selected ? Number(selected.dataset.editorIndex) : null;
}
