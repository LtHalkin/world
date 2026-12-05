// Vector icons for buildings, drawn on a canvas in a unit box centred on (0,0) with radius 1.

const glyphs = {
  city(c) {
    c.fillRect(-0.62, -0.1, 0.36, 0.62);
    c.fillRect(-0.18, -0.55, 0.36, 1.07);
    c.fillRect(0.26, -0.3, 0.36, 0.82);
  },
  factory(c) {
    c.beginPath();
    c.moveTo(-0.65, 0.55); c.lineTo(-0.65, -0.05); c.lineTo(-0.3, -0.3); c.lineTo(-0.3, -0.05);
    c.lineTo(0.05, -0.3); c.lineTo(0.05, -0.05); c.lineTo(0.3, -0.25); c.lineTo(0.3, -0.62);
    c.lineTo(0.55, -0.62); c.lineTo(0.55, 0.55); c.closePath(); c.fill();
  },
  port(c) {
    c.lineWidth = 0.17; c.lineCap = 'round';
    c.beginPath(); c.arc(0, -0.48, 0.15, 0, Math.PI * 2); c.stroke();
    c.beginPath(); c.moveTo(0, -0.32); c.lineTo(0, 0.6); c.stroke();
    c.beginPath(); c.moveTo(-0.3, -0.12); c.lineTo(0.3, -0.12); c.stroke();
    c.beginPath(); c.arc(0, 0.05, 0.55, Math.PI * 0.15, Math.PI * 0.85); c.stroke();
  },
  defense(c) {
    c.beginPath();
    c.moveTo(0, -0.65); c.lineTo(0.55, -0.42); c.lineTo(0.5, 0.1);
    c.quadraticCurveTo(0.35, 0.5, 0, 0.68); c.quadraticCurveTo(-0.35, 0.5, -0.5, 0.1);
    c.lineTo(-0.55, -0.42); c.closePath(); c.fill();
  },
  sam(c) {
    c.lineWidth = 0.15; c.lineCap = 'round';
    c.beginPath(); c.arc(-0.05, -0.05, 0.5, Math.PI * 0.75, Math.PI * 1.75); c.closePath(); c.fill();
    c.beginPath(); c.moveTo(0, 0); c.lineTo(0.2, 0.55); c.moveTo(-0.3, 0.6); c.lineTo(0.45, 0.6); c.stroke();
    c.beginPath(); c.moveTo(0.15, -0.2); c.lineTo(0.5, -0.55); c.stroke();
  },
  silo(c) {
    c.beginPath();
    c.moveTo(0, -0.72); c.quadraticCurveTo(0.22, -0.45, 0.2, 0.25); c.lineTo(0.42, 0.6); c.lineTo(0.15, 0.5);
    c.lineTo(0, 0.68); c.lineTo(-0.15, 0.5); c.lineTo(-0.42, 0.6); c.lineTo(-0.2, 0.25);
    c.quadraticCurveTo(-0.22, -0.45, 0, -0.72); c.fill();
  },
  battleship(c) {
    c.beginPath();
    c.moveTo(-0.75, 0.1); c.lineTo(0.75, 0.1); c.lineTo(0.5, 0.45); c.lineTo(-0.55, 0.45); c.closePath(); c.fill();
    c.fillRect(-0.35, -0.2, 0.55, 0.3); c.fillRect(-0.1, -0.5, 0.16, 0.3);
    c.fillRect(0.2, -0.12, 0.45, 0.07);
  },
  atom(c) {
    c.beginPath(); c.arc(0, 0, 0.2, 0, Math.PI * 2); c.fill();
    c.lineWidth = 0.1;
    for (let k = 0; k < 3; k++) { c.save(); c.rotate((k * Math.PI) / 3); c.beginPath(); c.ellipse(0, 0, 0.68, 0.25, 0, 0, Math.PI * 2); c.stroke(); c.restore(); }
  },
  ally(c) {
    c.lineWidth = 0.14; c.lineCap = 'round'; c.lineJoin = 'round';
    c.beginPath(); c.moveTo(-0.7, -0.1); c.lineTo(-0.35, -0.35); c.lineTo(0, -0.2); c.lineTo(0.35, -0.35); c.lineTo(0.7, -0.1); c.stroke();
    c.beginPath(); c.moveTo(-0.5, 0); c.lineTo(-0.1, 0.4); c.quadraticCurveTo(0, 0.5, 0.1, 0.4); c.lineTo(0.5, 0); c.stroke();
    c.beginPath(); c.moveTo(-0.02, -0.2); c.lineTo(-0.3, 0.05); c.quadraticCurveTo(-0.15, 0.2, 0.05, 0.02); c.lineTo(0.3, 0.25); c.stroke();
  },
  chat(c) {
    c.beginPath();
    c.moveTo(-0.6, -0.45); c.lineTo(0.6, -0.45); c.quadraticCurveTo(0.7, -0.45, 0.7, -0.35); c.lineTo(0.7, 0.2);
    c.quadraticCurveTo(0.7, 0.3, 0.6, 0.3); c.lineTo(-0.1, 0.3); c.lineTo(-0.4, 0.6); c.lineTo(-0.4, 0.3); c.lineTo(-0.6, 0.3);
    c.quadraticCurveTo(-0.7, 0.3, -0.7, 0.2); c.lineTo(-0.7, -0.35); c.quadraticCurveTo(-0.7, -0.45, -0.6, -0.45); c.fill();
  },
  train(c) {
    c.fillRect(-0.6, -0.45, 0.75, 0.6);
    c.fillRect(0.15, -0.2, 0.45, 0.35);
    c.fillRect(-0.45, -0.65, 0.2, 0.22);
    c.beginPath(); c.arc(-0.35, 0.35, 0.16, 0, Math.PI * 2); c.arc(0.05, 0.35, 0.16, 0, Math.PI * 2); c.arc(0.42, 0.35, 0.16, 0, Math.PI * 2); c.fill();
    c.fillRect(-0.75, 0.55, 1.5, 0.08);
  },
  hydrogen(c) {
    c.beginPath(); c.arc(0, -0.25, 0.42, Math.PI, 0); c.lineTo(0.15, -0.2); c.lineTo(0.2, 0.62); c.lineTo(-0.2, 0.62); c.lineTo(-0.15, -0.2); c.closePath(); c.fill();
    c.fillRect(-0.45, 0.55, 0.9, 0.12);
  },
  // reinforcements: a bold plus
  reinforce(c) {
    c.fillRect(-0.13, -0.6, 0.26, 1.2);
    c.fillRect(-0.6, -0.13, 1.2, 0.26);
  },
  // custom image: a framed picture with a mountain
  image(c) {
    c.lineWidth = 0.1; c.strokeRect(-0.62, -0.5, 1.24, 1.0);
    c.beginPath(); c.moveTo(-0.5, 0.38); c.lineTo(-0.15, -0.05); c.lineTo(0.1, 0.2); c.lineTo(0.28, 0.02); c.lineTo(0.5, 0.38); c.closePath(); c.fill();
    c.beginPath(); c.arc(0.28, -0.22, 0.1, 0, Math.PI * 2); c.fill();
  },
  // a big warhead in the middle with four small ones around it
  scatter(c) {
    c.beginPath(); c.arc(0, 0, 0.26, 0, Math.PI * 2); c.fill();
    for (const [x, y] of [[0.6, 0], [-0.6, 0], [0, 0.6], [0, -0.6]]) { c.beginPath(); c.arc(x, y, 0.14, 0, Math.PI * 2); c.fill(); }
    c.lineWidth = 0.06; c.beginPath(); c.arc(0, 0, 0.6, 0, Math.PI * 2); c.stroke();
  },
  // a burst: a ring with rays
  antimatter(c) {
    c.beginPath(); c.arc(0, 0, 0.22, 0, Math.PI * 2); c.fill();
    c.lineWidth = 0.08; c.beginPath(); c.arc(0, 0, 0.42, 0, Math.PI * 2); c.stroke();
    c.lineCap = 'round'; c.lineWidth = 0.1;
    for (let k = 0; k < 8; k++) { const a = (k * Math.PI) / 4; c.beginPath(); c.moveTo(Math.cos(a) * 0.55, Math.sin(a) * 0.55); c.lineTo(Math.cos(a) * 0.78, Math.sin(a) * 0.78); c.stroke(); }
  },
};

export function drawGlyph(ctx, type, x, y, size, color = '#fff') {
  const g = glyphs[type];
  if (!g) return;
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(size, size);
  ctx.fillStyle = color; ctx.strokeStyle = color;
  g(ctx);
  ctx.restore();
}

export function drawBadge(ctx, type, x, y, r, fill, ring = 'rgba(255,255,255,0.85)', flat = false) {
  if (!flat) {
    // soft contact shadow
    ctx.beginPath();
    ctx.ellipse(x, y + r * 0.32, r * 1.02, r * 0.86, 0, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(8,14,24,0.32)';
    ctx.fill();
  }
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fillStyle = fill;
  ctx.fill();
  // glossy top light
  const gr = ctx.createLinearGradient(x, y - r, x, y + r);
  gr.addColorStop(0, 'rgba(255,255,255,0.28)');
  gr.addColorStop(0.55, 'rgba(255,255,255,0.02)');
  gr.addColorStop(1, 'rgba(0,0,0,0.18)');
  ctx.fillStyle = gr;
  ctx.fill();
  ctx.lineWidth = Math.max(1, r * 0.13);
  ctx.strokeStyle = ring;
  ctx.stroke();
  drawGlyph(ctx, type, x, y + r * 0.02, r * 0.7);
}

// Small canvas icons for the HTML build bar
export function iconDataURL(type, px = 64, bg = '#1b2838') {
  const c = document.createElement('canvas');
  c.width = c.height = px;
  const ctx = c.getContext('2d');
  if (bg) drawBadge(ctx, type, px / 2, px / 2, px * 0.44, bg, 'rgba(255,255,255,0.22)', true);
  else drawGlyph(ctx, type, px / 2, px / 2, px * 0.4);
  return c.toDataURL();
}
