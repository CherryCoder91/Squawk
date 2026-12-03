// Generates Squawk cockatoo SVGs at increasing realism levels (1..5).
// Usage: node branding/tools/gen-cockatoos.mjs
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT = join(dirname(fileURLToPath(import.meta.url)), '..', 'realism');
mkdirSync(OUT, { recursive: true });

const P = {
  y1: '#FDE047', y2: '#FACC15', y3: '#FDE68A',
  w: '#FFFFFF', g1: '#F1F5F9', g2: '#CBD5E1', s1: '#475569', s2: '#1E293B',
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
const rad = (d) => (d * Math.PI) / 180;
const dir = (deg) => [Math.cos(rad(deg)), -Math.sin(rad(deg))];
const cubic = (p0, p1, p2, p3, t) => {
  const u = 1 - t;
  return [0, 1].map((i) => u * u * u * p0[i] + 3 * u * u * t * p1[i] + 3 * u * t * t * p2[i] + t * t * t * p3[i]);
};

// Body/head silhouette as cubic segments (used for path, clip and edge wisps).
const START = [56, 240];
const SEGS = [
  [[60, 204], [76, 172], [98, 150]],
  [[94, 118], [106, 72], [142, 62]],
  [[168, 56], [186, 72], [184, 96]],
  [[184, 114], [178, 128], [172, 140]],
  [[166, 162], [172, 204], [194, 240]],
];
const BODY = `M${START.join(' ')} ` + SEGS.map((s) => 'C' + s.map((p) => p.join(' ')).join(' ')).join(' ') + ' Z';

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

function feather(root, theta, L, w, curl, samples) {
  const tipDir = theta - curl;
  const p0 = root;
  const p3 = [root[0] + L * dir(theta - curl * 0.3)[0], root[1] + L * dir(theta - curl * 0.3)[1]];
  const p1 = [p0[0] + 0.45 * L * dir(theta)[0], p0[1] + 0.45 * L * dir(theta)[1]];
  const p2 = [p3[0] - 0.3 * L * dir(tipDir)[0], p3[1] - 0.3 * L * dir(tipDir)[1]];
  const left = [], right = [], rach = [];
  for (let i = 0; i <= samples; i++) {
    const t = i / samples;
    const a = cubic(p0, p1, p2, p3, t), b = cubic(p0, p1, p2, p3, Math.min(1, t + 0.01));
    const tx = b[0] - a[0], ty = b[1] - a[1], len = Math.hypot(tx, ty) || 1;
    const nx = -ty / len, ny = tx / len;
    const wt = w * (0.35 + 0.65 * Math.sin((Math.PI * Math.min(t * 1.4, 1)) / 2)) * (1 - Math.pow(t, 5));
    left.push([a[0] + nx * wt, a[1] + ny * wt]);
    right.push([a[0] - nx * wt, a[1] - ny * wt]);
    rach.push({ a, tx: tx / len, ty: ty / len, nx, ny, wt });
  }
  const pts = [...left, ...right.reverse()];
  const d = 'M' + pts.map((p) => `${f(p[0])} ${f(p[1])}`).join(' L') + ' Z';
  const rd = 'M' + rach.map((q) => `${f(q.a[0])} ${f(q.a[1])}`).join(' L');
  return { d, rd, rach, p0, p3 };
}

function build(level) {
  const r = rng(7 + level);
  const defs = [];
  const out = [];
  const crestCount = [0, 6, 8, 11, 15, 20][level];

  defs.push(`<clipPath id="body"><path d="${BODY}"/></clipPath>`);
  defs.push(`<linearGradient id="bodyG" x1="1" y1="0" x2="0" y2="1">
    <stop offset="0" stop-color="${P.w}"/><stop offset=".55" stop-color="${P.w}"/>
    <stop offset=".85" stop-color="${P.g1}"/><stop offset="1" stop-color="${P.g2}"/></linearGradient>`);
  defs.push(`<linearGradient id="beakG" x1="0" y1="0" x2="1" y2="1">
    <stop offset="0" stop-color="${P.s1}"/><stop offset=".6" stop-color="${P.s2}"/><stop offset="1" stop-color="${P.s2}"/></linearGradient>`);
  defs.push(`<radialGradient id="cheek"><stop offset="0" stop-color="${P.y3}" stop-opacity="${level >= 4 ? 0.85 : 0.75}"/>
    <stop offset=".6" stop-color="${P.y3}" stop-opacity="${level >= 4 ? 0.35 : 0.4}"/><stop offset="1" stop-color="${P.y3}" stop-opacity="0"/></radialGradient>`);
  defs.push(`<radialGradient id="shade"><stop offset="0" stop-color="${P.s1}" stop-opacity=".35"/><stop offset="1" stop-color="${P.s1}" stop-opacity="0"/></radialGradient>`);
  defs.push(`<radialGradient id="iris" cx=".4" cy=".4"><stop offset="0" stop-color="${P.s1}"/><stop offset=".55" stop-color="${P.s2}"/><stop offset="1" stop-color="#0F172A"/></radialGradient>`);
  if (level >= 4) {
    defs.push(`<filter id="soft" x="-10%" y="-10%" width="120%" height="120%">
      <feTurbulence type="fractalNoise" baseFrequency="${level === 5 ? 0.12 : 0.09}" numOctaves="2" seed="3"/>
      <feDisplacementMap in="SourceGraphic" scale="${level === 5 ? 3.2 : 2}" xChannelSelector="R" yChannelSelector="G"/></filter>`);
    defs.push(`<filter id="blur1"><feGaussianBlur stdDeviation="${level === 5 ? 0.9 : 0.5}"/></filter>`);
    defs.push(`<filter id="spec" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="2"/></filter>`);
  }
  if (level === 5) {
    defs.push(`<filter id="grain" x="0" y="0" width="100%" height="100%">
      <feTurbulence type="fractalNoise" baseFrequency=".9" numOctaves="3" seed="11" result="n"/>
      <feColorMatrix in="n" type="matrix" values="0 0 0 0 .28  0 0 0 0 .33  0 0 0 0 .41  0 0 0 -1.1 .62"/></filter>`);
    defs.push(`<filter id="beakGrain" x="0" y="0" width="100%" height="100%">
      <feTurbulence type="fractalNoise" baseFrequency="1.4 .35" numOctaves="2" seed="5" result="n"/>
      <feColorMatrix in="n" type="matrix" values="0 0 0 0 .95  0 0 0 0 .97  0 0 0 0 1  0 0 0 -.9 .5"/></filter>`);
  }

  const crestLayer = (count, far) => {
    const g = [];
    for (let i = count - 1; i >= 0; i--) {
      const u = count === 1 ? 0.5 : i / (count - 1);
      const jitter = level >= 3 ? r() - 0.5 : 0;
      const a = 62 + u * 72 + jitter * 6;
      const root = [140 + 28 * Math.cos(rad(a)), 100 - 28 * Math.sin(rad(a))];
      const theta = 98 + u * 74 + jitter * 8 + (far ? 6 : 0);
      const L = (44 + 66 * (1 - Math.pow(u - 0.6, 2) * 2.6)) * (level >= 3 ? 0.92 + r() * 0.16 : 1) * (far ? 0.9 : 1);
      const w = level <= 2 ? 6.5 : level === 3 ? 5.2 : 4.4;
      const curl = (level === 1 ? 70 : 78 + (level >= 3 ? r() * 22 : 8)) * (0.6 + 0.6 * u);
      const fe = feather(root, theta, L, w, curl, level >= 4 ? 40 : 24);
      const gid = `cf${far ? 'f' : 'n'}${i}`;
      if (level === 1) {
        g.push(`<path d="${fe.d}" fill="${i % 2 ? P.y2 : P.y1}" stroke="${P.y2}" stroke-width="1"/>`);
        continue;
      }
      defs.push(`<linearGradient id="${gid}" gradientUnits="userSpaceOnUse" x1="${f(fe.p0[0])}" y1="${f(fe.p0[1])}" x2="${f(fe.p3[0])}" y2="${f(fe.p3[1])}">
        <stop offset="0" stop-color="${level >= 3 ? P.g1 : P.y2}"/><stop offset=".18" stop-color="${P.y2}"/>
        <stop offset=".7" stop-color="${P.y1}"/><stop offset="1" stop-color="${P.y3}"/></linearGradient>`);
      const parts = [`<path d="${fe.d}" fill="url(#${gid})"${far ? ' opacity=".85"' : ''}/>`];
      if (level >= 3) parts.push(`<path d="${fe.rd}" fill="none" stroke="${P.y2}" stroke-width="${level >= 4 ? 0.5 : 0.8}" opacity=".9"/>`);
      if (level >= 4) {
        const barbs = [];
        const step = level === 5 ? 1 : 2;
        for (let k = 3; k < fe.rach.length - 2; k += step) {
          const q = fe.rach[k];
          for (const side of [1, -1]) {
            const ang = 0.55;
            const bx = q.tx * Math.cos(ang) + side * q.nx * Math.sin(ang);
            const by = q.ty * Math.cos(ang) + side * q.ny * Math.sin(ang);
            const len = q.wt * (1.05 + r() * 0.25);
            barbs.push(`M${f(q.a[0])} ${f(q.a[1])} l${f(bx * len)} ${f(by * len)}`);
          }
        }
        parts.push(`<path d="${barbs.join(' ')}" stroke="${r() > 0.5 ? P.y2 : P.y3}" stroke-width="${level === 5 ? 0.35 : 0.45}" opacity=".8" fill="none"/>`);
      }
      g.push(parts.join(''));
    }
    return g.join('\n');
  };
  const crest = [];
  if (level >= 4) crest.push(`<g filter="url(#blur1)">${crestLayer(Math.round(crestCount * 0.6), true)}</g>`);
  crest.push(crestLayer(crestCount, false));
  out.push(`<g id="crest">${crest.join('\n')}</g>`);

  const bodyStroke =
    level === 1 ? `stroke="${P.g2}" stroke-width="2.5"` :
    level === 2 ? `stroke="${P.g2}" stroke-width="1.2"` :
    level === 3 ? `stroke="${P.g2}" stroke-width=".8" stroke-opacity=".7"` : '';
  out.push(`<path d="${BODY}" fill="${level === 1 ? P.w : 'url(#bodyG)'}" ${bodyStroke}/>`);

  if (level >= 2) {
    out.push(`<path d="M70 240 C 80 204 96 180 122 170 C 114 194 110 216 112 240 Z" fill="${P.g1}" opacity="${level === 2 ? 0.8 : 0.9}" clip-path="url(#body)"/>`);
    out.push(`<path d="M84 240 C 90 214 100 196 114 184 M98 240 C 102 220 108 204 118 192" stroke="${P.g2}" stroke-width="${level >= 4 ? 0.8 : 1.2}" fill="none" opacity=".8" clip-path="url(#body)"/>`);
  }

  if (level >= 3) {
    // Overlapping contour feathers, drawn bottom-up so upper rows overlap lower ones.
    const rows = [];
    const dy = level === 5 ? 5.5 : level === 4 ? 7 : 9;
    let rowIdx = 0;
    for (let y = 238; y >= 66; y -= dy, rowIdx++) {
      const s = 3 + (y - 60) / (level === 5 ? 26 : 20);
      const row = [];
      const off = (rowIdx % 2) * s * 0.8;
      for (let x = 40 + off; x <= 200; x += s * 1.6) {
        const jx = level >= 4 ? (r() - 0.5) * s * 0.4 : 0;
        const jy = level >= 4 ? (r() - 0.5) * s * 0.3 : 0;
        const cx = x + jx, cy = y + jy;
        row.push(`M${f(cx - s)} ${f(cy)} C ${f(cx - s)} ${f(cy + s * 1.1)} ${f(cx - s * 0.2)} ${f(cy + s * 1.5)} ${f(cx - s * 0.1)} ${f(cy + s * 1.5)} C ${f(cx + s * 0.4)} ${f(cy + s * 1.5)} ${f(cx + s)} ${f(cy + s * 1.1)} ${f(cx + s)} ${f(cy)}`);
      }
      rows.push(`<path d="${row.join(' ')}" fill="${P.w}" fill-opacity="${level >= 4 ? 0.55 : 0.4}" stroke="${P.g2}" stroke-width="${level === 5 ? 0.45 : 0.6}" stroke-opacity="${level === 5 ? 0.55 : 0.7}"/>`);
    }
    out.push(`<g clip-path="url(#body)"${level >= 4 ? ' filter="url(#soft)"' : ''}>${rows.join('\n')}</g>`);
    out.push(`<path d="${BODY}" fill="url(#bodyG)" opacity=".55"/>`);
    out.push(`<g clip-path="url(#body)">
      <ellipse cx="120" cy="78" rx="34" ry="20" fill="url(#shade)" opacity="${level >= 4 ? 0.9 : 0.6}"/>
      <ellipse cx="172" cy="146" rx="26" ry="22" fill="url(#shade)"/>
      <ellipse cx="80" cy="190" rx="34" ry="46" fill="url(#shade)" opacity=".7"/></g>`);
  }

  if (level >= 4) {
    const wisps = [];
    for (const { p, n } of outlineSamples(level === 5 ? 0.025 : 0.05)) {
      if (p[1] < 70 && p[0] < 150) continue;
      if (p[1] > 236) continue;
      const l = 2 + r() * (level === 5 ? 5 : 3.5);
      const bend = (r() - 0.5) * 3;
      wisps.push(`M${f(p[0] - n[0] * 2)} ${f(p[1] - n[1] * 2)} q${f(n[0] * l * 0.5 + bend)} ${f(n[1] * l * 0.5 - bend)} ${f(n[0] * l)} ${f(n[1] * l + 1.2)}`);
    }
    out.push(`<path d="${wisps.join(' ')}" stroke="${P.w}" stroke-width="${level === 5 ? 0.9 : 1.1}" fill="none" stroke-linecap="round"/>`);
    out.push(`<path d="${wisps.join(' ')}" stroke="${P.g2}" stroke-width=".35" fill="none" stroke-linecap="round" opacity=".7" transform="translate(.4 .6)"/>`);
  }

  if (level === 5) out.push(`<rect width="240" height="240" filter="url(#grain)" clip-path="url(#body)" opacity=".3"/>`);

  out.push(level === 1
    ? `<ellipse cx="164" cy="112" rx="14" ry="10" fill="${P.y3}" opacity=".7"/>`
    : `<ellipse cx="163" cy="112" rx="${level >= 4 ? 20 : 17}" ry="${level >= 4 ? 15 : 12}" fill="url(#cheek)"/>`);

  const eye = [];
  if (level === 1) {
    eye.push(`<ellipse cx="160" cy="90" rx="9" ry="8" fill="${P.g1}" stroke="${P.g2}" stroke-width="1.5"/>`, `<circle cx="160.5" cy="90" r="5" fill="${P.s2}"/>`);
  } else {
    eye.push(`<ellipse cx="160" cy="90" rx="10.5" ry="9.2" fill="${P.g1}" stroke="${P.g2}" stroke-width="${level >= 4 ? 0.7 : 1}"/>`);
    if (level >= 3) {
      for (let k = 0; k < (level === 5 ? 7 : 4); k++) {
        const rr = 7 + k * 0.6;
        eye.push(`<path d="M${f(160 - rr)} ${f(91 + k * 0.3)} A ${rr} ${f(rr * 0.85)} 0 0 0 ${f(160 + rr)} ${f(91 + k * 0.3)}" fill="none" stroke="${P.g2}" stroke-width=".35" opacity=".8"/>`);
      }
    }
    eye.push(`<circle cx="160.5" cy="89.5" r="${level >= 4 ? 5.4 : 5.2}" fill="${level >= 4 ? 'url(#iris)' : P.s2}"/>`);
    eye.push(`<path d="M154 87.2 C 157 84.8 164 84.8 167 87.4" stroke="${P.s1}" stroke-width="${level >= 4 ? 0.9 : 1.1}" fill="none" opacity=".8"/>`);
    if (level >= 3) eye.push(`<ellipse cx="162.4" cy="87.6" rx="1.4" ry="1" fill="${P.w}" opacity=".9"/>`);
    if (level >= 4) eye.push(`<ellipse cx="158.4" cy="91.8" rx=".8" ry=".5" fill="${P.w}" opacity=".35"/>`);
    if (level === 5) {
      const lashes = [];
      for (let k = 0; k < 9; k++) {
        const a = rad(200 + k * 17);
        const x = 160 + 10.5 * Math.cos(a), y = 90 - 9.2 * Math.sin(a);
        lashes.push(`M${f(x)} ${f(y)} l${f(Math.cos(a) * 2.2)} ${f(-Math.sin(a) * 2.2 - 0.6)}`);
      }
      eye.push(`<path d="${lashes.join(' ')}" stroke="${P.g2}" stroke-width=".4" fill="none"/>`);
    }
  }
  out.push(eye.join(''));

  const UPPER = 'M174 80 C 198 72 222 94 216 126 C 213 140 208 148 203 149 C 200 149 199 146 201 143 C 205 134 203 122 194 116 C 188 113 182 113 178 112 C 174 102 172 90 174 80 Z';
  const LOWER = 'M178 112 C 186 113 194 116 196 124 C 197 132 194 138 190 140 C 184 138 180 130 178 122 Z';
  out.push(`<path d="${LOWER}" fill="${P.s2}"/>`);
  out.push(`<path d="${UPPER}" fill="${level === 1 ? P.s1 : 'url(#beakG)'}"/>`);
  if (level >= 2) out.push(`<path d="M178 112 C 186 112 196 115 201 124" stroke="#0F172A" stroke-width="${level >= 4 ? 0.8 : 1}" fill="none" opacity=".8"/>`);
  if (level >= 3) {
    out.push(`<path d="M180 84 C 192 80 204 88 208 100 M182 92 C 192 90 201 96 205 106 M184 100 C 192 99 198 104 201 112" stroke="${P.s1}" stroke-width=".5" fill="none" opacity=".7"/>`);
    const cere = [];
    for (let k = 0; k < (level === 5 ? 14 : 7); k++) {
      const y = 78 + k * (level === 5 ? 1.6 : 3);
      cere.push(`M${f(172 + r() * 2)} ${f(y)} q 4 -1 ${f(6 + r() * 3)} 1`);
    }
    out.push(`<path d="${cere.join(' ')}" stroke="${P.g1}" stroke-width="${level === 5 ? 0.7 : 0.9}" fill="none" stroke-linecap="round" opacity=".55"/>`);
    out.push(`<ellipse cx="181.5" cy="85" rx="1.6" ry="1.1" fill="#0F172A"/>`);
  }
  if (level >= 4) {
    out.push(`<ellipse cx="196" cy="88" rx="10" ry="4" transform="rotate(25 196 88)" fill="${P.w}" opacity="${level === 5 ? 0.28 : 0.35}" filter="url(#spec)"/>`);
    out.push(`<ellipse cx="208" cy="118" rx="3" ry="8" transform="rotate(10 208 118)" fill="${P.w}" opacity=".18" filter="url(#spec)"/>`);
  }
  if (level === 5) {
    defs.push(`<clipPath id="beakClip"><path d="${UPPER}"/></clipPath>`);
    out.push(`<rect x="170" y="70" width="52" height="82" filter="url(#beakGrain)" clip-path="url(#beakClip)" opacity=".35"/>`);
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-20 -36 276 276" role="img" aria-label="Squawk cockatoo, realism level ${level}">
<defs>${defs.join('\n')}</defs>
${out.join('\n')}
</svg>
`;
}

for (let lvl = 1; lvl <= 5; lvl++) writeFileSync(join(OUT, `r${lvl}.svg`), build(lvl));
console.log('wrote', OUT);


