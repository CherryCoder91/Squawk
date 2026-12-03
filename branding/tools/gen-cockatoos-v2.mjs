// Squawk cockatoo v2: adapted from the reference photo (3/4 view, open beak, fanned crest, folded wing).
// Generates realism levels 1..5. Usage: node branding/tools/gen-cockatoos-v2.mjs
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT = join(dirname(fileURLToPath(import.meta.url)), '..', 'squawker');
mkdirSync(OUT, { recursive: true });

const P = {
  y1: '#FDE047', y2: '#FACC15', y3: '#FDE68A',
  w: '#FFFFFF', g1: '#F1F5F9', g2: '#CBD5E1', s1: '#475569', s2: '#1E293B', s3: '#0F172A',
};

function rng(seed) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const f = (n) => +n.toFixed(2);
const lerp = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
const cubic = (p0, p1, p2, p3, t) => {
  const u = 1 - t;
  return [0, 1].map((i) => u * u * u * p0[i] + 3 * u * u * t * p1[i] + 3 * u * t * t * p2[i] + t * t * t * p3[i]);
};

// Silhouette: back of body bottom-left, up the back of the neck, over the head, down the face/throat and chest.
const START = [0, 252];
const SEGS = [
  [[10, 216], [34, 196], [52, 186]],
  [[58, 162], [60, 140], [66, 128]],
  [[72, 108], [86, 94], [104, 92]],
  [[120, 88], [140, 96], [146, 108]],
  [[140, 124], [134, 142], [140, 160]],
  [[148, 176], [156, 190], [156, 212]],
  [[158, 242], [156, 272], [150, 300]],
];
const BODY = `M${START.join(' ')} ` + SEGS.map((s) => 'C' + s.map((p) => p.join(' ')).join(' ')).join(' ') + ' L0 300 Z';
const WING = 'M0 236 C 14 212 44 196 74 196 C 80 220 62 262 34 300 L0 300 Z';
const UPPER = 'M137 110 C 146 104 160 106 165 118 C 169 128 168 140 163 150 C 162 151 160 151 160.5 148.5 C 162 141 160 135 155 132 C 149 131 143 133 138 136 C 135 128 135 117 137 110 Z';
const LOWER = 'M136 141 C 143 140 151 145 156 151 C 159 156 156 161 150 162 C 142 162 136 156 134 148 Z';
const MOUTH = 'M138 135 C 146 131 156 133 159 145 C 153 147 145 143 136 141 Z';

function outlineSamples(step) {
  const pts = [];
  let p0 = START;
  for (const [c1, c2, p3] of SEGS) {
    for (let t = 0; t < 1; t += step) {
      const a = cubic(p0, c1, c2, p3, t), b = cubic(p0, c1, c2, p3, t + 0.01);
      const tx = b[0] - a[0], ty = b[1] - a[1], len = Math.hypot(tx, ty) || 1;
      pts.push({ p: a, n: [ty / len, -tx / len] });
    }
    p0 = p3;
  }
  return pts;
}

// Crest feather from root to tip, bowed so the tip curls up/forward as in the photo.
function feather(root, tip, w, bowK, samples) {
  const dx = tip[0] - root[0], dy = tip[1] - root[1], L = Math.hypot(dx, dy);
  const n = [dy / L, -dx / L];
  const bow = L * bowK;
  const p1 = [lerp(root, tip, 0.35)[0] + n[0] * bow, lerp(root, tip, 0.35)[1] + n[1] * bow];
  const p2 = [lerp(root, tip, 0.75)[0] + n[0] * bow * 1.1, lerp(root, tip, 0.75)[1] + n[1] * bow * 1.1];
  const left = [], right = [], rach = [];
  for (let i = 0; i <= samples; i++) {
    const t = i / samples;
    const a = cubic(root, p1, p2, tip, t), b = cubic(root, p1, p2, tip, Math.min(1, t + 0.01));
    const tx = b[0] - a[0], ty = b[1] - a[1], len = Math.hypot(tx, ty) || 1;
    const nx = -ty / len, ny = tx / len;
    const wt = w * (0.3 + 0.7 * Math.sin((Math.PI * Math.min(t * 1.5, 1)) / 2)) * Math.pow(1 - Math.pow(t, 3), 0.8);
    left.push([a[0] + nx * wt, a[1] + ny * wt]);
    right.push([a[0] - nx * wt, a[1] - ny * wt]);
    rach.push({ a, tx: tx / len, ty: ty / len, nx, ny, wt });
  }
  const pts = [...left, ...right.reverse()];
  return {
    d: 'M' + pts.map((p) => `${f(p[0])} ${f(p[1])}`).join(' L') + ' Z',
    rd: 'M' + rach.map((q) => `${f(q.a[0])} ${f(q.a[1])}`).join(' L'),
    rach,
  };
}

// [root, tip, width] back-to-front.
const CREST = [
  [[112, 101], [40, 97], 8],
  [[113, 97], [36, 67], 8.5],
  [[116, 94], [50, 32], 9],
  [[120, 92], [80, 9], 9],
  [[126, 91], [111, 4], 8.5],
  [[133, 93], [152, 11], 7.5],
];
const TUFTS = [
  [[126, 101], [132, 62], 7],
  [[136, 104], [146, 74], 6],
];

function scallops(r, level, { y0, y1, x0, x1, size, dy, jitter }) {
  const rows = [];
  let idx = 0;
  for (let y = y1; y >= y0; y -= dy(y), idx++) {
    const s = size(y);
    const off = (idx % 2) * s * 0.8;
    const row = [];
    for (let x = x0 + off; x <= x1; x += s * 1.6) {
      const jx = jitter ? (r() - 0.5) * s * 0.4 : 0;
      const jy = jitter ? (r() - 0.5) * s * 0.3 : 0;
      const cx = x + jx, cy = y + jy;
      row.push(`M${f(cx - s)} ${f(cy)} C ${f(cx - s)} ${f(cy + s * 1.1)} ${f(cx - s * 0.3)} ${f(cy + s * 1.5)} ${f(cx)} ${f(cy + s * 1.5)} C ${f(cx + s * 0.3)} ${f(cy + s * 1.5)} ${f(cx + s)} ${f(cy + s * 1.1)} ${f(cx + s)} ${f(cy)}`);
    }
    rows.push(row.join(' '));
  }
  return rows;
}

function build(level) {
  const r = rng(21 + level);
  const defs = [];
  const out = [];
  const soft = level >= 4;

  defs.push(`<clipPath id="body"><path d="${BODY}"/></clipPath>`);
  defs.push(`<clipPath id="wing"><path d="${WING}"/></clipPath>`);
  defs.push(`<linearGradient id="bodyG" x1="1" y1="0" x2="0" y2="1">
    <stop offset="0" stop-color="${P.w}"/><stop offset=".5" stop-color="${P.w}"/>
    <stop offset=".85" stop-color="${P.g1}"/><stop offset="1" stop-color="${P.g2}"/></linearGradient>`);
  defs.push(`<linearGradient id="wingG" x1="1" y1="0" x2="0" y2="1">
    <stop offset="0" stop-color="${P.w}"/><stop offset=".6" stop-color="${P.g1}"/><stop offset="1" stop-color="${P.g2}"/></linearGradient>`);
  defs.push(`<linearGradient id="beakG" x1="0" y1="0" x2="1" y2="1">
    <stop offset="0" stop-color="${P.s1}"/><stop offset=".55" stop-color="${P.s2}"/><stop offset="1" stop-color="${P.s3}"/></linearGradient>`);
  defs.push(`<radialGradient id="wash"><stop offset="0" stop-color="${P.y3}" stop-opacity=".8"/><stop offset=".6" stop-color="${P.y3}" stop-opacity=".3"/><stop offset="1" stop-color="${P.y3}" stop-opacity="0"/></radialGradient>`);
  defs.push(`<radialGradient id="shade"><stop offset="0" stop-color="${P.s1}" stop-opacity=".32"/><stop offset="1" stop-color="${P.s1}" stop-opacity="0"/></radialGradient>`);
  defs.push(`<radialGradient id="iris" cx=".4" cy=".35"><stop offset="0" stop-color="${P.s1}"/><stop offset=".5" stop-color="${P.s2}"/><stop offset="1" stop-color="${P.s3}"/></radialGradient>`);
  defs.push(`<linearGradient id="crestG" x1="1" y1="1" x2="0" y2="0">
    <stop offset="0" stop-color="${P.w}"/><stop offset=".22" stop-color="${P.y3}"/><stop offset=".55" stop-color="${P.y1}"/><stop offset="1" stop-color="${P.y1}"/></linearGradient>`);
  if (soft) {
    defs.push(`<filter id="soft" x="-5%" y="-5%" width="110%" height="110%">
      <feTurbulence type="fractalNoise" baseFrequency="${level === 5 ? 0.12 : 0.09}" numOctaves="2" seed="3"/>
      <feDisplacementMap in="SourceGraphic" scale="${level === 5 ? 3 : 2}" xChannelSelector="R" yChannelSelector="G"/></filter>`);
    defs.push(`<filter id="blur1" x="-10%" y="-10%" width="120%" height="120%"><feGaussianBlur stdDeviation="${level === 5 ? 1.1 : 0.6}"/></filter>`);
    defs.push(`<filter id="spec" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="1.8"/></filter>`);
  }
  if (level === 5) {
    defs.push(`<filter id="grain" x="0" y="0" width="100%" height="100%">
      <feTurbulence type="fractalNoise" baseFrequency=".9" numOctaves="3" seed="11" result="n"/>
      <feColorMatrix in="n" type="matrix" values="0 0 0 0 .28  0 0 0 0 .33  0 0 0 0 .41  0 0 0 -1.1 .62"/></filter>`);
    defs.push(`<filter id="beakGrain" x="0" y="0" width="100%" height="100%">
      <feTurbulence type="fractalNoise" baseFrequency="1.4 .35" numOctaves="2" seed="5" result="n"/>
      <feColorMatrix in="n" type="matrix" values="0 0 0 0 .95  0 0 0 0 .97  0 0 0 0 1  0 0 0 -.9 .5"/></filter>`);
    defs.push(`<clipPath id="beakClip"><path d="${UPPER}"/><path d="${LOWER}"/></clipPath>`);
  }

  const drawFeather = ([root, tip, w], { far = false, white = false } = {}) => {
    const fe = feather(root, tip, w * (level >= 3 ? 0.92 : 1), white ? -0.1 : 0.14, level >= 4 ? 40 : 24);
    if (level === 1) {
      return `<path d="${fe.d}" fill="${white ? P.w : P.y1}" stroke="${white ? P.g2 : P.y2}" stroke-width="1.2"/>`;
    }
    const parts = [`<path d="${fe.d}" fill="${white ? P.w : 'url(#crestG)'}"${far ? ' opacity=".85"' : ''}${white && level === 2 ? ` stroke="${P.g2}" stroke-width=".6"` : ''}/>`];
    if (!white) {
      // Shadowed lower edge gives each broad feather some volume.
      const edge = 'M' + fe.rach.map((q) => `${f(q.a[0] - q.nx * q.wt * 0.85)} ${f(q.a[1] - q.ny * q.wt * 0.85)}`).join(' L');
      parts.push(`<path d="${edge}" fill="none" stroke="${P.y2}" stroke-width="${level >= 4 ? 1.2 : 1.6}" opacity="${level >= 4 ? 0.55 : 0.7}" stroke-linecap="round"/>`);
    }
    if (level >= 3) parts.push(`<path d="${fe.rd}" fill="none" stroke="${white ? P.g2 : P.y2}" stroke-width="${level >= 4 ? 0.45 : 0.7}" opacity=".85"/>`);
    if (level >= 4) {
      const barbs = [];
      for (let k = 3; k < fe.rach.length - 2; k += level === 5 ? 1 : 2) {
        const q = fe.rach[k];
        for (const side of [1, -1]) {
          const ang = 0.6;
          const bx = q.tx * Math.cos(ang) + side * q.nx * Math.sin(ang);
          const by = q.ty * Math.cos(ang) + side * q.ny * Math.sin(ang);
          const len = q.wt * (1.1 + r() * 0.25);
          barbs.push(`M${f(q.a[0])} ${f(q.a[1])} l${f(bx * len)} ${f(by * len)}`);
        }
      }
      parts.push(`<path d="${barbs.join(' ')}" stroke="${white ? P.g2 : P.y2}" stroke-width="${level === 5 ? 0.3 : 0.4}" opacity="${white ? 0.5 : 0.7}" fill="none"/>`);
    }
    return parts.join('');
  };

  // Crest (behind the head)
  if (soft) {
    const far = CREST.slice(1, 5).map(([root, tip, w]) => [root, [tip[0] + 14, tip[1] + 10], w * 0.85]);
    out.push(`<g filter="url(#blur1)">${far.map((c) => drawFeather(c, { far: true })).join('')}</g>`);
  }
  out.push(`<g>${CREST.map((c) => drawFeather(c)).join('\n')}</g>`);

  // Body
  const outline =
    level === 1 ? `stroke="${P.g2}" stroke-width="2.4"` :
    level === 2 ? `stroke="${P.g2}" stroke-width="1.2"` :
    level === 3 ? `stroke="${P.g2}" stroke-width=".8" stroke-opacity=".7"` : '';
  out.push(`<path d="${BODY}" fill="${level === 1 ? P.w : 'url(#bodyG)'}" ${outline}/>`);

  if (level >= 3) {
    const rows = scallops(r, level, {
      y0: 96, y1: 298, x0: 40, x1: 162,
      size: (y) => (y < 160 ? 2.2 + (y - 96) / 40 : 3.8 + (y - 160) / (level === 5 ? 34 : 28)),
      dy: (y) => (y < 160 ? (level === 5 ? 3.2 : 4) : level === 5 ? 6 : 7.5),
      jitter: soft,
    });
    out.push(`<g clip-path="url(#body)"${soft ? ' filter="url(#soft)"' : ''}><path d="${rows.join(' ')}" fill="${P.w}" fill-opacity="${soft ? 0.6 : 0.45}" stroke="${P.g2}" stroke-width="${level === 5 ? 0.45 : 0.6}" stroke-opacity="${level === 5 ? 0.6 : 0.75}"/></g>`);
    out.push(`<path d="${BODY}" fill="url(#bodyG)" opacity=".5"/>`);
  }

  // Throat & cheek wash (the photo's faint yellow under the beak)
  out.push(level === 1
    ? `<ellipse cx="138" cy="166" rx="9" ry="7" fill="${P.y3}" opacity=".6"/>`
    : `<ellipse cx="138" cy="166" rx="14" ry="11" fill="url(#wash)" clip-path="url(#body)"/><ellipse cx="126" cy="136" rx="12" ry="9" fill="url(#wash)" opacity=".5"/>`);

  if (level >= 3) {
    out.push(`<g clip-path="url(#body)">
      <ellipse cx="100" cy="102" rx="20" ry="8" fill="url(#shade)" opacity=".35"/>
      <ellipse cx="146" cy="168" rx="16" ry="12" fill="url(#shade)" opacity=".8"/>
      <ellipse cx="72" cy="160" rx="14" ry="30" fill="url(#shade)" opacity=".35"/>
      <ellipse cx="84" cy="224" rx="12" ry="36" fill="url(#shade)" opacity=".4"/></g>`);
  }

  // Folded wing
  out.push(`<path d="${WING}" fill="${level === 1 ? P.g1 : 'url(#wingG)'}" stroke="${P.g2}" stroke-width="${level === 1 ? 2.4 : level === 2 ? 1.2 : 0.9}"${soft ? ' stroke-opacity=".8"' : ''}/>`);
  if (level >= 2) {
    const prim = [];
    for (let k = 0; k < (level >= 4 ? 7 : 4); k++) {
      const x = 8 + k * (level >= 4 ? 7 : 11);
      prim.push(`M${f(x + 30)} ${f(244 + k * 2)} C ${f(x + 20)} ${f(262 + k)} ${f(x + 6)} ${f(282 + k)} ${f(x - 4)} 300`);
    }
    out.push(`<path d="${prim.join(' ')}" stroke="${P.g2}" stroke-width="${level >= 4 ? 0.7 : 1}" fill="none" clip-path="url(#wing)"/>`);
  }
  if (level >= 3) {
    const rows = scallops(r, level, {
      y0: 200, y1: 246, x0: 2, x1: 80,
      size: () => (level === 5 ? 6 : 7),
      dy: () => (level === 5 ? 7 : 9),
      jitter: soft,
    });
    out.push(`<g clip-path="url(#wing)"${soft ? ' filter="url(#soft)"' : ''}><path d="${rows.join(' ')}" fill="${P.w}" fill-opacity=".7" stroke="${P.g2}" stroke-width=".6" stroke-opacity=".5"/></g>`);
    out.push(`<path d="M74 196 C 80 220 62 262 34 300" stroke="${P.g2}" stroke-width="${soft ? 3 : 2}" fill="none" opacity=".5"${soft ? ' filter="url(#blur1)"' : ''}/>`);
  }

  // Edge wisps soften the silhouette
  if (soft) {
    const wisps = [];
    for (const { p, n } of outlineSamples(level === 5 ? 0.03 : 0.06)) {
      if (p[1] > 296 || p[0] < 2) continue;
      if (p[0] > 134 && p[1] > 104 && p[1] < 150) continue; // beak
      const l = 2 + r() * (level === 5 ? 5 : 3.5);
      const bend = (r() - 0.5) * 3;
      wisps.push(`M${f(p[0] - n[0] * 2)} ${f(p[1] - n[1] * 2)} q${f(n[0] * l * 0.5 + bend)} ${f(n[1] * l * 0.5 - bend)} ${f(n[0] * l)} ${f(n[1] * l + 1.2)}`);
    }
    out.push(`<path d="${wisps.join(' ')}" stroke="${P.w}" stroke-width="${level === 5 ? 0.9 : 1.1}" fill="none" stroke-linecap="round"/>`);
    out.push(`<path d="${wisps.join(' ')}" stroke="${P.g2}" stroke-width=".35" fill="none" stroke-linecap="round" opacity=".7" transform="translate(.4 .6)"/>`);
  }

  if (level === 5) out.push(`<rect width="240" height="300" filter="url(#grain)" clip-path="url(#body)" opacity=".28"/>`);

  // White forehead tufts in front of the crest
  out.push(TUFTS.map((t) => drawFeather(t, { white: true })).join(''));

  // Eye
  const eye = [`<ellipse cx="118" cy="117" rx="${level === 1 ? 6.5 : 7.2}" ry="${level === 1 ? 6 : 6.6}" fill="${P.g1}" stroke="${P.g2}" stroke-width="${soft ? 0.6 : 1}"/>`];
  if (level >= 3) {
    for (let k = 0; k < (level === 5 ? 6 : 3); k++) {
      const rr = 4.8 + k * 0.45;
      eye.push(`<path d="M${f(118 - rr)} ${f(118 + k * 0.25)} A ${f(rr)} ${f(rr * 0.85)} 0 0 0 ${f(118 + rr)} ${f(118 + k * 0.25)}" fill="none" stroke="${P.g2}" stroke-width=".3" opacity=".8"/>`);
    }
  }
  eye.push(`<circle cx="118.4" cy="116.6" r="${level === 1 ? 3.6 : 3.8}" fill="${soft ? 'url(#iris)' : P.s2}"/>`);
  if (level >= 2) eye.push(`<path d="M113.6 115 C 116 113 121 113 123 115.2" stroke="${P.s1}" stroke-width=".8" fill="none" opacity=".7"/>`);
  if (level >= 3) eye.push(`<ellipse cx="119.8" cy="115.2" rx="1" ry=".75" fill="${P.w}" opacity=".9"/>`);
  if (soft) eye.push(`<ellipse cx="117" cy="118" rx=".6" ry=".4" fill="${P.w}" opacity=".35"/>`);
  out.push(eye.join(''));

  // Open beak (squawking)
  out.push(`<path d="${MOUTH}" fill="${P.s3}"/>`);
  if (level >= 2) out.push(`<ellipse cx="145" cy="139" rx="5" ry="2.4" transform="rotate(15 145 139)" fill="${P.s1}" opacity=".8"/>`);
  out.push(`<path d="${LOWER}" fill="${level === 1 ? P.s2 : 'url(#beakG)'}"/>`);
  out.push(`<path d="${UPPER}" fill="${level === 1 ? P.s1 : 'url(#beakG)'}"/>`);
  if (level >= 3) {
    out.push(`<path d="M141 108 C 150 104 160 108 164 118 M142 116 C 150 113 157 117 161 126" stroke="${P.s1}" stroke-width=".45" fill="none" opacity=".7"/>`);
    out.push(`<ellipse cx="142.5" cy="110.5" rx="1.3" ry=".9" fill="${P.s3}"/>`);
  }
  if (soft) {
    out.push(`<ellipse cx="154" cy="109" rx="7" ry="2.6" transform="rotate(20 154 109)" fill="${P.w}" opacity="${level === 5 ? 0.3 : 0.38}" filter="url(#spec)"/>`);
    out.push(`<ellipse cx="146" cy="150" rx="5" ry="1.8" transform="rotate(30 146 150)" fill="${P.w}" opacity=".22" filter="url(#spec)"/>`);
  }
  if (level === 5) out.push(`<rect x="130" y="100" width="44" height="66" filter="url(#beakGrain)" clip-path="url(#beakClip)" opacity=".3"/>`);

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-6 -2 180 302" role="img" aria-label="Squawk cockatoo, realism level ${level}">
<defs>${defs.join('\n')}</defs>
${out.join('\n')}
</svg>
`;
}

for (let lvl = 1; lvl <= 5; lvl++) writeFileSync(join(OUT, `s${lvl}.svg`), build(lvl));
console.log('wrote', OUT);

