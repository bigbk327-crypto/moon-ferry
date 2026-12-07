// Mio and the Moon Ferry — a tiny point-and-click tale.
//
// Tonight the Moon Ferry crosses to the Lantern Isles, guided by the great
// lamp of Moon Bay — and the lamp has gone dark. Mio, the keeper's
// granddaughter, takes the watch for the first time: find the lamp oil, take
// the brass key, climb to the lamp room, and light the way home. Captain, the
// cat, supervises.
//
// Plain static files: two painted scenes, two painted characters (their
// paper-white backgrounds are keyed out at load), a hand-drawn interface, and
// a pocketful of synthesized sound. No library, no network, no build step.

const W = 1280;
const H = 720;
const INVENTORY_Y = 664; // the inventory strip lives along the bottom edge

const canvas = document.getElementById('game');
const ctx = canvas.getContext('2d');
const status = document.getElementById('status');
canvas.width = W;
canvas.height = H;

// ---------------------------------------------------------------------------
// Assets. Scenes are painted 16:9 plates; the characters were painted on
// paper-white, so their alpha is recovered from the paint itself: the whiter
// and less saturated a pixel, the more it is paper. The fringe that remains
// reads as rim light against the dark rooms, which suits them.

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = src;
  });
}

function keyOutPaper(img) {
  const c = document.createElement('canvas');
  c.width = img.naturalWidth;
  c.height = img.naturalHeight;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(img, 0, 0);
  const data = g.getImageData(0, 0, c.width, c.height);
  const px = data.data;
  for (let i = 0; i < px.length; i += 4) {
    const r = px[i];
    const gch = px[i + 1];
    const b = px[i + 2];
    const lo = Math.min(r, gch, b);
    const hi = Math.max(r, gch, b);
    // Paper is bright and nearly grey; paint is darker or carries colour.
    const paper = (lo - (hi - lo) * 2.2 - 150) / 70; // <0 paint, >1 paper
    const a = Math.max(0, Math.min(1, 1 - paper));
    px[i + 3] = Math.round(a * 255);
    if (a < 1) {
      // Un-premultiply the paper's white out of the soft edge.
      const keep = 0.25 + 0.75 * a;
      px[i] = Math.round(r * keep);
      px[i + 1] = Math.round(gch * keep);
      px[i + 2] = Math.round(b * keep);
    }
  }
  g.putImageData(data, 0, 0);
  return c;
}

const ASSETS = {};
async function loadAssets() {
  const [cottage, lamp, mio, cat] = await Promise.all([
    loadImage('./assets/scene-cottage.webp'),
    loadImage('./assets/scene-lamp.webp'),
    loadImage('./assets/mio.webp'),
    loadImage('./assets/cat.webp'),
  ]);
  ASSETS.cottage = cottage;
  ASSETS.lamp = lamp;
  ASSETS.mio = keyOutPaper(mio);
  ASSETS.cat = keyOutPaper(cat);
}

// ---------------------------------------------------------------------------
// Sound: a pocket synthesizer. A click for the hand, two notes for a find, a
// small chord for progress, and a foghorn for the ferry. Built on first touch,
// as browsers insist.

let audio = null;
function ensureAudio() {
  if (audio) return;
  try {
    audio = new (window.AudioContext || window.webkitAudioContext)();
  } catch {
    audio = null;
  }
}
function tone(freq, at, dur, type = 'sine', gain = 0.08) {
  if (!audio) return;
  const t0 = audio.currentTime + at;
  const osc = audio.createOscillator();
  const amp = audio.createGain();
  osc.type = type;
  osc.frequency.value = freq;
  amp.gain.setValueAtTime(0, t0);
  amp.gain.linearRampToValueAtTime(gain, t0 + 0.015);
  amp.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  osc.connect(amp).connect(audio.destination);
  osc.start(t0);
  osc.stop(t0 + dur + 0.05);
}
const sfx = {
  click: () => tone(660, 0, 0.07, 'triangle', 0.05),
  take: () => { tone(523, 0, 0.1, 'triangle', 0.07); tone(784, 0.09, 0.14, 'triangle', 0.07); },
  unlock: () => { tone(392, 0, 0.09, 'square', 0.04); tone(587, 0.1, 0.16, 'triangle', 0.07); },
  pour: () => { tone(220, 0, 0.3, 'sine', 0.05); tone(330, 0.12, 0.3, 'sine', 0.05); },
  good: () => { tone(523, 0, 0.12, 'triangle', 0.06); tone(659, 0.1, 0.12, 'triangle', 0.06); tone(784, 0.2, 0.2, 'triangle', 0.06); },
  horn: () => { tone(98, 0, 1.6, 'sawtooth', 0.05); tone(147, 0, 1.6, 'sine', 0.09); tone(196, 0.05, 1.5, 'sine', 0.05); },
};

// ---------------------------------------------------------------------------
// The world. Coordinates are in the 1280x720 stage; the painted plates are
// exactly 16:9, so they fill the stage edge to edge.

const ITEMS = {
  key: { name: 'Brass Key', blurb: 'Heavy, bright, and warm from the hook.' },
  oil: { name: 'Flask of Lamp Oil', blurb: 'Thick as honey. Enough for one night — exactly one.' },
  cloth: { name: 'Linen Cloth', blurb: "Grandpa's lens cloth, folded like a letter." },
};

const state = {
  screen: 'title', // title | game | end
  scene: 'cottage', // cottage | lamp
  inv: [],
  selected: null,
  flags: {
    introDone: false,
    logRead: false,
    oilTaken: false,
    keyTaken: false,
    doorOpen: false,
    clothTaken: false,
    tankFull: false,
    lensClean: false,
    lit: false,
    catChats: 0,
  },
  dialogue: null, // { lines: [{who, text}], i, shown, done }
  hover: null,
  mouse: { x: 0, y: 0 },
  litAt: 0, // timestamp the lamp caught, for the beam sweep
  startedAt: 0,
};

function has(item) {
  return state.inv.includes(item);
}
function give(item) {
  if (!has(item)) state.inv.push(item);
}
function take(item) {
  state.inv = state.inv.filter((i) => i !== item);
  if (state.selected === item) state.selected = null;
}

// ---------------------------------------------------------------------------
// Words. A line is { who, text }; who is 'Mio', 'Captain', or '' for the
// narrator, who speaks in italics and keeps out of the portrait frame.

const SAY = {
  intro: [
    { who: '', text: 'The night the Moon Ferry comes, the great lamp of Moon Bay has gone dark.' },
    { who: 'Captain', text: "Don't look at me. I supervise." },
    { who: 'Mio', text: 'Then supervise this: oil, key, and up the stairs — before the ferry finds the rocks.' },
  ],
  logbook: [
    { who: '', text: "Grandpa's log, in pencil, underlined twice:" },
    { who: '', text: "'Oil sleeps in the jars. The key keeps by the door. And mind the lens — she likes a clean face.'" },
  ],
  shelfFirst: [
    { who: 'Mio', text: 'Jars of everything a lighthouse could want. Pickles… patience… and here —' },
    { who: 'Mio', text: 'Lamp oil! Thick as honey. One flask, one night. That will do.' },
  ],
  shelfAgain: [{ who: 'Mio', text: 'Only pickles and patience left.' }],
  keysFirst: [
    { who: 'Mio', text: 'The lamp-room key, on its hook, where it always hangs.' },
    { who: 'Captain', text: 'It only took you nine years to learn where that lives.' },
  ],
  keysGone: [{ who: 'Mio', text: 'An empty hook. The key is in my pocket, being important.' }],
  doorLocked: [
    { who: 'Mio', text: 'Locked tight. Grandpa locks it every night — storm or no storm.' },
    { who: 'Captain', text: 'The key keeps by the door. Even I know that, and I am a cat.' },
  ],
  doorOpen: [
    { who: 'Mio', text: 'It turns like it was oiled yesterday. Up we go, Captain.' },
    { who: 'Captain', text: 'One hundred and twelve steps. I shall count them. Aloud.' },
  ],
  lampIntro: [
    { who: '', text: 'The lamp room smells of brass and rain. Below, the sea is already arguing with the rocks.' },
    { who: 'Captain', text: 'The tank first, small keeper. Then the great face. Then the wheel.' },
  ],
  tankDry: [
    { who: 'Mio', text: 'Dry as a summer bone.' },
    { who: 'Captain', text: 'She drinks a full flask, no less. The oil sleeps downstairs — in the jars.' },
  ],
  tankPour: [
    { who: 'Mio', text: 'In you go — every last drop.' },
    { who: 'Captain', text: 'Good. Now she can burn till morning.' },
  ],
  tankFull: [{ who: 'Mio', text: 'Full to the brim, and smelling faintly of honey.' }],
  lensDirty: [
    { who: 'Mio', text: 'Salt and storm-grime. A dirty face dims the light.' },
    { who: 'Captain', text: "Grandpa's cloth is on the rail, folded like a letter. It always is." },
  ],
  lensCleanNeed: [{ who: 'Mio', text: 'Better already — but my sleeve is not up to this. A cloth would do it properly.' }],
  clothTake: [{ who: 'Mio', text: "Grandpa's lens cloth. Still folded like a letter." }],
  lensPolish: [
    { who: 'Mio', text: 'There. One clean face.' },
    { who: 'Captain', text: 'Now she can see the sea — and the sea can see her.' },
  ],
  lensShiny: [{ who: 'Captain', text: 'She gleams. If the ferry misses that, the ferry is a stone.' }],
  wheelNoOil: [
    { who: '', text: 'The wheel turns. Something deep in the lamp coughs… and nothing catches.' },
    { who: 'Captain', text: 'She needs oil first. Even I know that, and I am a cat.' },
  ],
  spareCan: [
    { who: 'Mio', text: "Grandpa's spare can. Empty since the summer of the big fog." },
    { who: 'Captain', text: 'Everything here is empty tonight. Except me. I am full of wisdom.' },
  ],
  lightLines: [
    { who: '', text: 'The lamp catches. The great lens takes the light and throws it, turning, far out over the water.' },
    { who: 'Captain', text: 'There she is.' },
    { who: 'Mio', text: 'The Moon Ferry… right on time.' },
    { who: 'Captain', text: 'Naturally. She had an excellent lighthouse keeper tonight.' },
  ],
  lightBonus: [{ who: 'Mio', text: 'And a clean face to guide her home.' }],
  catChat: [
    [{ who: 'Captain', text: "The ferry won't wait, small keeper. Neither will the rocks." }],
    [{ who: 'Captain', text: 'I once caught a fish this long. It towed the boat. Ask anyone.' }],
    [{ who: 'Captain', text: 'When this is over: sardines. That is the whole list.' }],
    [{ who: 'Captain', text: 'You are doing well. Do not let it go to your head. That is my department.' }],
  ],
  wrongUse: [{ who: 'Mio', text: "That doesn't help here." }],
};

// ---------------------------------------------------------------------------
// Hotspots. Rects are stage coordinates; the first match wins, so small
// specific things (the key hook) sit above the big ones behind them (the door).

const HOTSPOTS = {
  cottage: [
    { id: 'keys', label: 'Key Hook', rect: [796, 196, 92, 158] },
    { id: 'cat', label: 'Captain', rect: [222, 250, 156, 142] },
    { id: 'shelf', label: 'Jar Shelf', rect: [856, 214, 336, 440] },    { id: 'desk', label: "Grandpa's Desk", rect: [176, 372, 486, 252] },
    { id: 'door', label: 'Lamp-Room Door', rect: [664, 92, 140, 566] },
  ],
  lamp: [
    { id: 'wheel', label: 'Ignition Wheel', rect: [884, 552, 100, 164] },
    { id: 'cloth', label: 'Linen Cloth', rect: [252, 512, 108, 96] },
    { id: 'can', label: 'Spare Can', rect: [416, 524, 62, 58] },
    { id: 'cat', label: 'Captain', rect: [78, 382, 148, 128] },
    { id: 'tank', label: 'Oil Tank', rect: [788, 458, 148, 246] },
    { id: 'lens', label: 'The Great Lens', rect: [468, 138, 368, 494] },
  ],
};

function hotspotAt(x, y) {
  for (const h of HOTSPOTS[state.scene]) {
    if (h.id === 'keys' && state.flags.keyTaken) continue;
    if (h.id === 'cloth' && state.flags.clothTaken) continue;
    const [hx, hy, hw, hh] = h.rect;
    if (x >= hx && x <= hx + hw && y >= hy && y <= hy + hh) return h;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Dialogue plumbing: a queue of lines, typed out a few letters at a time; a
// click first completes the line, then moves on. When the queue empties, an
// optional after() runs (that is how the lamp gets lit at the end of a speech).

function say(lines, after) {
  state.dialogue = { lines, i: 0, shown: 0, after: after || null };
  announce(lines[0]);
}
function announce(line) {
  status.textContent = line.who ? `${line.who}: ${line.text}` : line.text;
}
function dialogueClick() {
  const d = state.dialogue;
  if (!d) return false;
  if (d.shown < d.lines[d.i].text.length) {
    d.shown = d.lines[d.i].text.length;
    return true;
  }
  d.i += 1;
  d.shown = 0;
  if (d.i >= d.lines.length) {
    state.dialogue = null;
    if (d.after) {
      const f = d.after;
      d.after = null;
      f();
    }
  } else {
    announce(d.lines[d.i]);
  }
  return true;
}

// ---------------------------------------------------------------------------
// Doing things. A click on a hotspot does the sensible thing; holding an item
// (click it in the inventory to lift it) and clicking the right place uses it.

function useItemOn(item, spotId) {
  if (item === 'key' && spotId === 'door') return openDoor();
  if (item === 'oil' && spotId === 'tank') return pourOil();
  if (item === 'cloth' && spotId === 'lens') return polishLens();
  say(SAY.wrongUse);
  return true;
}

function openDoor() {
  state.flags.doorOpen = true;
  sfx.unlock();
  say(SAY.doorOpen, () => {
    state.scene = 'lamp';
    say(SAY.lampIntro);
  });
}

function pourOil() {
  take('oil');
  state.flags.tankFull = true;
  sfx.pour();
  say(SAY.tankPour);
}

function polishLens() {
  state.flags.lensClean = true;
  sfx.good();
  say(SAY.lensPolish);
}

function lightTheLamp() {
  state.flags.lit = true;
  state.litAt = performance.now();
  sfx.good();
  sfx.horn();
  const lines = state.flags.lensClean ? [...SAY.lightLines, ...SAY.lightBonus] : SAY.lightLines;
  say(lines, () => {
    state.screen = 'end';
  });
}

function clickHotspot(h) {
  if (state.selected) {
    const item = state.selected;
    state.selected = null;
    if (useItemOn(item, h.id)) return;
  }
  const f = state.flags;
  if (state.scene === 'cottage') {
    if (h.id === 'cat') {
      if (!f.introDone) return;
      const chats = SAY.catChat[f.catChats % SAY.catChat.length];
      f.catChats += 1;
      sfx.click();
      say(chats);
    } else if (h.id === 'desk') {
      f.logRead = true;
      sfx.click();
      say(SAY.logbook);
    } else if (h.id === 'shelf') {
      if (!f.oilTaken) {
        f.oilTaken = true;
        give('oil');
        sfx.take();
        say(SAY.shelfFirst);
      } else {
        sfx.click();
        say(SAY.shelfAgain);
      }
    } else if (h.id === 'keys') {
      f.keyTaken = true;
      give('key');
      sfx.take();
      say(SAY.keysFirst);
    } else if (h.id === 'door') {
      if (!has('key')) {
        sfx.click();
        say(SAY.doorLocked);
      } else {
        openDoor();
      }
    }
  } else {
    // the lamp room
    if (h.id === 'cat') {
      const chats = SAY.catChat[(f.catChats + 1) % SAY.catChat.length];
      f.catChats += 1;
      sfx.click();
      say(chats);
    } else if (h.id === 'cloth') {
      f.clothTaken = true;
      give('cloth');
      sfx.take();
      say(SAY.clothTake);
    } else if (h.id === 'can') {
      sfx.click();
      say(SAY.spareCan);
    } else if (h.id === 'tank') {
      if (f.tankFull) {
        sfx.click();
        say(SAY.tankFull);
      } else if (has('oil')) {
        pourOil();
      } else {
        sfx.click();
        say(SAY.tankDry);
      }
    } else if (h.id === 'lens') {
      if (f.lensClean) {
        sfx.click();
        say(SAY.lensShiny);
      } else if (has('cloth')) {
        polishLens();
      } else if (f.clothTaken) {
        sfx.click();
        say(SAY.lensCleanNeed);
      } else {
        sfx.click();
        say(SAY.lensDirty);
      }
    } else if (h.id === 'wheel') {
      if (f.lit) return;
      if (!f.tankFull) {
        sfx.click();
        say(SAY.wheelNoOil);
      } else {
        lightTheLamp();
      }
    }
  }
}

// Inventory clicks: lift an item, or put it back down.
function clickInventory(x, y) {
  if (y < INVENTORY_Y) return false;
  const slot = Math.floor((x - 16) / 58);
  if (slot < 0 || slot >= state.inv.length) {
    state.selected = null;
    return true;
  }
  const item = state.inv[slot];
  state.selected = state.selected === item ? null : item;
  sfx.click();
  status.textContent = state.selected ? `Using: ${ITEMS[item].name}. ${ITEMS[item].blurb}` : ITEMS[item].name;
  return true;
}

// ---------------------------------------------------------------------------
// Painting. Everything is drawn on the 1280x720 stage each frame: the plate,
// the people, the weather of light, then the interface furniture.

function roundRect(x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function drawSprite(img, cx, feetY, height, bob = 0) {
  const w = (height * img.width) / img.height;
  // a soft pool of shadow where the feet meet the floor
  ctx.save();
  ctx.fillStyle = 'rgba(10, 8, 6, 0.35)';
  ctx.beginPath();
  ctx.ellipse(cx, feetY - 2, w * 0.32, 9, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
  ctx.drawImage(img, cx - w / 2, feetY - height + bob, w, height);
}

// When the key leaves its hook (and the cloth its rail), the painted plate
// still shows them. A soft patch in the wall's own tones, feathered at the
// edges, covers the spot; at stage scale it reads as shadow.
function softPatch(x, y, w, h, inner, outer) {
  const g = ctx.createRadialGradient(x + w / 2, y + h / 2, 6, x + w / 2, y + h / 2, w * 0.72);
  g.addColorStop(0, inner);
  g.addColorStop(1, outer);
  ctx.save();
  ctx.fillStyle = g;
  ctx.fillRect(x - w * 0.3, y - h * 0.3, w * 1.6, h * 1.6);
  ctx.restore();
}

function drawCottage(t) {
  ctx.drawImage(ASSETS.cottage, 0, 0, W, H);
  // the desk lamp's flame breathes a little
  const flick = 0.16 + Math.sin(t * 7.3) * 0.03 + Math.sin(t * 13.7) * 0.02;
  const g = ctx.createRadialGradient(497, 292, 2, 497, 292, 90);
  g.addColorStop(0, `rgba(255, 190, 110, ${flick})`);
  g.addColorStop(1, 'rgba(255, 190, 110, 0)');
  ctx.fillStyle = g;
  ctx.fillRect(400, 195, 195, 195);
  if (state.flags.keyTaken) {
    softPatch(806, 210, 74, 128, 'rgba(104, 122, 114, 0.92)', 'rgba(104, 122, 114, 0)');
    // the hook itself remains: a small brass curl
    ctx.save();
    ctx.strokeStyle = 'rgba(146, 116, 62, 0.9)';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.arc(843, 224, 9, Math.PI * 0.9, Math.PI * 2.05);
    ctx.stroke();
    ctx.restore();
  }
  drawSprite(ASSETS.cat, 300, 388, 128, Math.sin(t * 1.1) * 1.5);
  drawSprite(ASSETS.mio, 952, 708, 352, Math.sin(t * 1.4) * 2);
}

function drawLampRoom(t) {
  ctx.drawImage(ASSETS.lamp, 0, 0, W, H);
  if (state.flags.clothTaken) {
    softPatch(258, 520, 96, 78, 'rgba(74, 62, 50, 0.9)', 'rgba(74, 62, 50, 0)');
  }
  drawSprite(ASSETS.cat, 150, 505, 118, Math.sin(t * 1.2 + 2) * 1.5);
  drawSprite(ASSETS.mio, 330, 706, 372, Math.sin(t * 1.4) * 2);
  if (state.flags.lit) drawLight(t);
}

// The lit lamp: a warm heart in the lens, two slow beams sweeping the storm,
// and — small, far off, and right on time — the Moon Ferry.
function drawLight(t) {
  const cx = 652;
  const cy = 384;
  const sinceLit = (performance.now() - state.litAt) / 1000;
  const fade = Math.min(1, sinceLit / 2.5);
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  const ang = state.beamFixed !== undefined ? state.beamFixed : t * 0.22;
  for (const off of [0, Math.PI]) {
    const a = ang + off;
    const grad = ctx.createRadialGradient(cx, cy, 10, cx, cy, 980);
    grad.addColorStop(0, `rgba(255, 205, 120, ${0.20 * fade})`);
    grad.addColorStop(1, 'rgba(255, 205, 120, 0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.arc(cx, cy, 980, a - 0.13, a + 0.13);
    ctx.closePath();
    ctx.fill();
  }
  const core = ctx.createRadialGradient(cx, cy, 4, cx, cy, 330);
  core.addColorStop(0, `rgba(255, 236, 190, ${0.85 * fade})`);
  core.addColorStop(0.25, `rgba(255, 205, 120, ${0.45 * fade})`);
  core.addColorStop(1, 'rgba(255, 205, 120, 0)');
  ctx.fillStyle = core;
  ctx.fillRect(cx - 340, cy - 340, 680, 680);
  ctx.restore();
  if (fade > 0.35) drawFerry(t, Math.min(1, (fade - 0.35) / 0.65));
}

function drawFerry(t, alpha) {
  const x = 1006;
  const y = 428 + Math.sin(t * 0.8) * 2.5;
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.fillStyle = '#10151d';
  ctx.beginPath(); // hull
  ctx.moveTo(x - 58, y);
  ctx.lineTo(x + 58, y);
  ctx.lineTo(x + 42, y + 14);
  ctx.lineTo(x - 42, y + 14);
  ctx.closePath();
  ctx.fill();
  ctx.fillRect(x - 30, y - 16, 62, 16); // cabin
  ctx.fillRect(x + 38, y - 26, 5, 26); // little funnel
  ctx.fillStyle = '#ffd98a'; // lit windows, warm as kitchen windows
  for (let i = 0; i < 5; i++) ctx.fillRect(x - 24 + i * 12, y - 11, 6, 6);
  ctx.fillRect(x + 39, y - 30, 3, 3);
  ctx.fillStyle = 'rgba(255, 217, 138, 0.25)'; // her reflection, thinking about it
  ctx.fillRect(x - 40, y + 20, 80, 3);
  ctx.fillRect(x - 26, y + 27, 52, 2);
  ctx.restore();
}

// ---------------------------------------------------------------------------
// Interface furniture: the goal, the hotspot ring and its label, the dialogue
// panel with its portrait, and the inventory strip with hand-drawn icons.

function goalText() {
  const f = state.flags;
  if (state.scene === 'cottage') {
    if (!has('oil') && !has('key')) return 'Find the lamp oil and the brass key.';
    if (!has('oil')) return 'The oil still sleeps in the jars.';
    if (!has('key')) return 'The key keeps by the door.';
    return 'Up the stairs — the lamp room waits.';
  }
  if (!f.tankFull) return 'Fill the great lamp’s tank.';
  if (!f.lit) return 'Turn the ignition wheel.';
  return 'The light is lit.';
}

function drawGoal() {
  ctx.save();
  ctx.font = '600 17px Georgia, "Times New Roman", serif';
  const text = goalText();
  const w = ctx.measureText(text).width + 30;
  ctx.fillStyle = 'rgba(10, 14, 20, 0.62)';
  roundRect(14, 14, w, 34, 17);
  ctx.fill();
  ctx.fillStyle = '#e8dcc2';
  ctx.fillText(text, 29, 37);
  ctx.restore();
}

function drawHotspotCue(t) {
  const h = state.hover;
  if (!h || state.screen !== 'game') return;
  if (state.dialogue && !state.stageCue) return;
  const [x, y, w, hh] = h.rect;
  const pulse = 0.55 + Math.sin(t * 4) * 0.25;
  ctx.save();
  ctx.strokeStyle = `rgba(255, 214, 140, ${pulse})`;
  ctx.lineWidth = 2.5;
  roundRect(x, y, w, hh, 14);
  ctx.stroke();
  // the label rides above the hand
  ctx.font = '600 18px Georgia, serif';
  const label = state.selected ? `Use ${ITEMS[state.selected].name} → ${h.label}` : h.label;
  const tw = ctx.measureText(label).width + 22;
  let lx = Math.min(Math.max(state.mouse.x - tw / 2, 8), W - tw - 8);
  let ly = Math.max(state.mouse.y - 46, 8);
  ctx.fillStyle = 'rgba(12, 15, 22, 0.88)';
  roundRect(lx, ly, tw, 30, 8);
  ctx.fill();
  ctx.fillStyle = '#ffe1a8';
  ctx.fillText(label, lx + 11, ly + 21);
  ctx.restore();
}

// Sparkles on the two things a first-time keeper most needs to notice.
function drawSparkles(t) {
  const spots = [];
  if (state.scene === 'cottage' && !state.flags.keyTaken) spots.push([843, 268]);
  if (state.scene === 'lamp' && !state.flags.clothTaken) spots.push([306, 556]);
  for (const [x, y] of spots) {
    const a = 0.35 + Math.sin(t * 2.6 + x) * 0.3;
    ctx.save();
    ctx.strokeStyle = `rgba(255, 226, 160, ${a})`;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(x - 8, y);
    ctx.lineTo(x + 8, y);
    ctx.moveTo(x, y - 8);
    ctx.lineTo(x, y + 8);
    ctx.stroke();
    ctx.restore();
  }
}

const PORTRAITS = {
  Mio: { img: 'mio', sx: 0.24, sy: 0.02, sw: 0.52, sh: 0.26 },
  Captain: { img: 'cat', sx: 0.22, sy: 0.08, sw: 0.56, sh: 0.5 },
};

function drawDialogue() {
  const d = state.dialogue;
  if (!d) return;
  const line = d.lines[d.i];
  const px = 26;
  const py = 528;
  const pw = W - 52;
  const ph = 122;
  ctx.save();
  ctx.fillStyle = 'rgba(13, 17, 25, 0.92)';
  roundRect(px, py, pw, ph, 14);
  ctx.fill();
  ctx.strokeStyle = 'rgba(214, 178, 106, 0.55)';
  ctx.lineWidth = 1.5;
  roundRect(px, py, pw, ph, 14);
  ctx.stroke();
  let tx = px + 28;
  const p = PORTRAITS[line.who];
  if (p) {
    const img = ASSETS[p.img];
    ctx.save();
    ctx.beginPath();
    ctx.arc(px + 58, py + 61, 40, 0, Math.PI * 2);
    ctx.clip();
    ctx.fillStyle = '#33302a';
    ctx.fillRect(px + 18, py + 21, 80, 80);
    ctx.drawImage(img, img.width * p.sx, img.height * p.sy, img.width * p.sw, img.height * p.sh, px + 18, py + 21, 80, 80);
    ctx.restore();
    ctx.strokeStyle = 'rgba(214, 178, 106, 0.7)';
    ctx.beginPath();
    ctx.arc(px + 58, py + 61, 40, 0, Math.PI * 2);
    ctx.stroke();
    ctx.font = '700 17px Georgia, serif';
    ctx.fillStyle = '#ffd98a';
    ctx.fillText(line.who, px + 112, py + 32);
    tx = px + 112;
  }
  ctx.font = line.who ? '24px Georgia, serif' : 'italic 24px Georgia, serif';
  ctx.fillStyle = '#f2ead8';
  const shown = line.text.slice(0, Math.floor(d.shown));
  wrapText(shown, tx, py + (line.who ? 66 : 52), pw - (tx - px) - 30, 32);
  if (d.shown >= line.text.length) {
    const bob = Math.sin(performance.now() / 300) * 3;
    ctx.fillStyle = '#ffd98a';
    ctx.beginPath();
    ctx.moveTo(px + pw - 34, py + ph - 22 + bob);
    ctx.lineTo(px + pw - 20, py + ph - 22 + bob);
    ctx.lineTo(px + pw - 27, py + ph - 13 + bob);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();
}

function wrapText(text, x, y, maxW, lineH) {
  const words = text.split(' ');
  let line = '';
  let yy = y;
  for (const word of words) {
    const test = line ? `${line} ${word}` : word;
    if (ctx.measureText(test).width > maxW && line) {
      ctx.fillText(line, x, yy);
      line = word;
      yy += lineH;
    } else {
      line = test;
    }
  }
  if (line) ctx.fillText(line, x, yy);
}

// The inventory icons are drawn, not font glyphs, so they look the same on
// every machine: a brass key, a honey-dark flask, a folded cloth.
function drawItemIcon(item, x, y, s) {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(s / 48, s / 48);
  ctx.lineWidth = 4;
  if (item === 'key') {
    ctx.strokeStyle = '#eec25e';
    ctx.beginPath();
    ctx.arc(17, 17, 9, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(24, 24);
    ctx.lineTo(40, 40);
    ctx.moveTo(33, 33);
    ctx.lineTo(40, 30);
    ctx.moveTo(37, 37);
    ctx.lineTo(44, 34);
    ctx.stroke();
  } else if (item === 'oil') {
    ctx.fillStyle = '#8a5a24';
    roundRect(14, 16, 20, 26, 6);
    ctx.fill();
    ctx.fillStyle = '#c98f3d';
    roundRect(20, 8, 8, 10, 2);
    ctx.fill();
    ctx.fillStyle = '#5d3c17';
    roundRect(19, 3, 10, 6, 2);
    ctx.fill();
    ctx.fillStyle = 'rgba(255, 220, 150, 0.75)';
    roundRect(17, 22, 5, 14, 2);
    ctx.fill();
  } else if (item === 'cloth') {
    ctx.fillStyle = '#d7dde2';
    roundRect(7, 14, 34, 22, 4);
    ctx.fill();
    ctx.fillStyle = '#aeb8bf';
    roundRect(7, 14, 34, 8, 4);
    ctx.fill();
    ctx.strokeStyle = '#8b979f';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(12, 30);
    ctx.lineTo(36, 30);
    ctx.stroke();
  }
  ctx.restore();
}

function drawInventory() {
  ctx.save();
  ctx.fillStyle = 'rgba(16, 13, 10, 0.94)';
  ctx.fillRect(0, INVENTORY_Y, W, H - INVENTORY_Y);
  ctx.fillStyle = 'rgba(214, 178, 106, 0.4)';
  ctx.fillRect(0, INVENTORY_Y, W, 2);
  state.inv.forEach((item, i) => {
    const x = 16 + i * 58;
    const y = INVENTORY_Y + 4;
    const sel = state.selected === item;
    ctx.fillStyle = sel ? 'rgba(238, 194, 94, 0.2)' : 'rgba(255, 255, 255, 0.06)';
    roundRect(x, y, 48, 48, 9);
    ctx.fill();
    ctx.strokeStyle = sel ? '#eec25e' : 'rgba(255, 255, 255, 0.18)';
    ctx.lineWidth = sel ? 2.5 : 1.5;
    roundRect(x, y, 48, 48, 9);
    ctx.stroke();
    drawItemIcon(item, x, y, 48);
  });
  ctx.font = '17px Georgia, serif';
  ctx.fillStyle = '#b9ac8f';
  const hint = state.selected
    ? `Using: ${ITEMS[state.selected].name} — click where it belongs.`
    : state.inv.length
      ? 'Click a thing in the room — or lift an item, then click where it belongs.'
      : 'Click a thing in the room to look closer.';
  ctx.fillText(hint, 16 + state.inv.length * 58 + 14, INVENTORY_Y + 34);
  ctx.restore();
}

function drawTitle(t) {
  drawCottage(t);
  ctx.fillStyle = 'rgba(6, 9, 15, 0.52)';
  ctx.fillRect(0, 0, W, H);
  ctx.save();
  ctx.textAlign = 'center';
  ctx.shadowColor = 'rgba(0,0,0,0.7)';
  ctx.shadowBlur = 18;
  ctx.fillStyle = '#f6ead0';
  ctx.font = '700 74px Georgia, "Times New Roman", serif';
  ctx.fillText('Mio and the Moon Ferry', W / 2, 236);
  ctx.font = 'italic 27px Georgia, serif';
  ctx.fillStyle = '#ffd98a';
  ctx.fillText('a tiny point-and-click tale', W / 2, 288);
  ctx.shadowBlur = 0;
  ctx.font = '21px Georgia, serif';
  ctx.fillStyle = `rgba(242, 234, 216, ${0.65 + Math.sin(t * 2.2) * 0.3})`;
  ctx.fillText('— click anywhere to take the watch —', W / 2, 622);
  ctx.restore();
}

function drawEnd(t) {
  drawLampRoom(t);
  const grad = ctx.createLinearGradient(0, 380, 0, H);
  grad.addColorStop(0, 'rgba(6, 9, 15, 0)');
  grad.addColorStop(1, 'rgba(6, 9, 15, 0.78)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 380, W, H - 380);
  ctx.save();
  ctx.textAlign = 'center';
  ctx.fillStyle = '#f6ead0';
  ctx.font = '700 46px Georgia, serif';
  ctx.fillText('The Moon Ferry Sails On', W / 2, 540);
  ctx.font = 'italic 22px Georgia, serif';
  ctx.fillStyle = '#e8dcc2';
  ctx.fillText(
    state.flags.lensClean
      ? 'The light holds, bright and clean. Somewhere below, a kettle is put on.'
      : 'The light holds. Somewhere below, a kettle is put on.',
    W / 2,
    578,
  );
  const bx = W / 2 - 84;
  const by = 606;
  const hover = state.mouse.x >= bx && state.mouse.x <= bx + 168 && state.mouse.y >= by && state.mouse.y <= by + 44;
  ctx.fillStyle = hover ? 'rgba(238, 194, 94, 0.9)' : 'rgba(238, 194, 94, 0.65)';
  roundRect(bx, by, 168, 44, 10);
  ctx.fill();
  ctx.fillStyle = '#241a08';
  ctx.font = '700 20px Georgia, serif';
  ctx.fillText('Play Again', W / 2, by + 29);
  ctx.restore();
}

function draw(t) {
  ctx.clearRect(0, 0, W, H);
  if (state.screen === 'title') {
    drawTitle(t);
    return;
  }
  if (state.scene === 'cottage') drawCottage(t);
  else drawLampRoom(t);
  drawSparkles(t);
  if (state.screen === 'end') {
    drawEnd(t);
    return;
  }
  drawGoal();
  drawHotspotCue(t);
  drawDialogue();
  drawInventory();
}

// ---------------------------------------------------------------------------
// Hands and the loop.

function toStage(ev) {
  const r = canvas.getBoundingClientRect();
  return {
    x: ((ev.clientX - r.left) / r.width) * W,
    y: ((ev.clientY - r.top) / r.height) * H,
  };
}

canvas.addEventListener('pointermove', (ev) => {
  const p = toStage(ev);
  state.mouse = p;
  state.hover = state.screen === 'game' && !state.dialogue ? hotspotAt(p.x, p.y) : null;
  canvas.style.cursor = state.hover || state.screen !== 'game' ? 'pointer' : 'default';
});

canvas.addEventListener('pointerdown', (ev) => {
  ensureAudio();
  if (audio && audio.state === 'suspended') audio.resume();
  const p = toStage(ev);
  if (state.screen === 'title') {
    state.screen = 'game';
    state.startedAt = performance.now();
    say(SAY.intro, () => {
      state.flags.introDone = true;
    });
    return;
  }
  if (state.screen === 'end') {
    const bx = W / 2 - 84;
    const by = 606;
    if (p.x >= bx && p.x <= bx + 168 && p.y >= by && p.y <= by + 44) location.reload();
    return;
  }
  if (dialogueClick()) return;
  if (clickInventory(p.x, p.y)) return;
  const h = hotspotAt(p.x, p.y);
  if (h) clickHotspot(h);
});

let last = performance.now();
function frame(now) {
  requestAnimationFrame(frame);
  const dt = Math.min((now - last) / 1000, 0.1);
  last = now;
  const d = state.dialogue;
  if (d && d.shown < d.lines[d.i].text.length) {
    d.shown = Math.min(d.lines[d.i].text.length, d.shown + dt * 46);
  }
  draw(now / 1000);
}

// ---------------------------------------------------------------------------
// Staged scenes for the screenshots in shots.json's spirit: ?shot=title,
// ?shot=start, ?shot=play or ?shot=end fixes one moment of the game, paints
// it, and raises window.__shotReady for whoever is taking the picture.

function stageShot(name) {
  const full = (who, text) => ({ lines: [{ who, text }], i: 0, shown: text.length, after: null });
  if (name === 'title') {
    state.screen = 'title';
  } else if (name === 'start') {
    state.screen = 'game';
    state.scene = 'cottage';
    state.dialogue = full('Captain', SAY.intro[1].text);
    state.hover = HOTSPOTS.cottage[0];
    state.mouse = { x: 842, y: 275 };
    state.stageCue = true;
  } else if (name === 'play') {
    state.screen = 'game';
    state.scene = 'lamp';
    state.inv = ['key', 'oil', 'cloth'];
    state.selected = 'oil';
    state.flags.doorOpen = true;
    state.flags.clothTaken = true;
    state.dialogue = full('Captain', SAY.lampIntro[1].text);
    state.hover = HOTSPOTS.lamp.find((h) => h.id === 'tank');
    state.mouse = { x: 862, y: 470 };
    state.stageCue = true;
  } else if (name === 'end') {
    state.screen = 'game';
    state.scene = 'lamp';
    state.inv = ['key', 'cloth'];
    state.flags.doorOpen = true;
    state.flags.clothTaken = true;
    state.flags.tankFull = true;
    state.flags.lensClean = true;
    state.flags.lit = true;
    state.litAt = performance.now() - 4000;
    state.beamFixed = -0.1;
    state.dialogue = full('Captain', SAY.lightLines[3].text);
  }
}

const params = new URLSearchParams(location.search);
const shot = params.get('shot');
loadAssets().then(() => {
  if (shot) {
    stageShot(shot);
    let painted = 0;
    const paint = () => {
      draw(2.4);
      painted += 1;
      if (painted < 3) requestAnimationFrame(paint);
      else window.__shotReady = true;
    };
    requestAnimationFrame(paint);
  } else {
    requestAnimationFrame(frame);
  }
});
