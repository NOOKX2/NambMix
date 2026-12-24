export const DEFAULTS = {
  fxPower: true,
  fidelity: 3,
  ambience: 2,
  surround: 0,
  dynBoost: 3,
  hyperBass: 0,
  fidelityOn: true,
  ambienceOn: true,
  surroundOn: false,
  dynBoostOn: true,
  hyperBassOn: false,
  speech: false,
  headphones: false,
  eqOn: true,
  eq: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],

  bass: 0,
  mid: 0,
  high: 0,
  inGain: 0,
  balance: 0,
  inMono: false,
  inMute: false,
  swap: false,

  aGain: 0,
  bGain: 0,
  aMono: false,
  bMono: false,
  aMute: false,
  bMute: false,
  aLimit: true,
  bLimit: true,
  sendA: true,
  sendB: true,

  inputId: '',
  outA: '',
  outB: '',
  skin: 'cyber',
  bgSkin: 'cyber',
  presetName: 'Default',
};

export const PRESETS = [
  { name: 'Default', fidelity: 3, ambience: 2, surround: 0, dynBoost: 3, hyperBass: 0, speech: false, eq: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { name: 'Music', fidelity: 4, ambience: 2, surround: 3, dynBoost: 3, hyperBass: 3, speech: false, eq: [2, 2, 1, 0, -1, 0, 1, 2, 2, 1] },
  { name: 'Movie', fidelity: 3, ambience: 4, surround: 6, dynBoost: 5, hyperBass: 5, speech: false, eq: [3, 3, 1, 0, 0, 1, 2, 1, 1, 0] },
  { name: 'Gaming', fidelity: 5, ambience: 1, surround: 7, dynBoost: 4, hyperBass: 3, speech: false, eq: [1, 2, 0, -1, 0, 1, 3, 3, 2, 1] },
  { name: 'Speech / Podcast', fidelity: 2, ambience: 0, surround: 0, dynBoost: 6, hyperBass: 0, speech: true, eq: [-4, -3, -1, 0, 1, 2, 3, 2, 0, -1] },
  { name: 'Bass Boost', fidelity: 3, ambience: 1, surround: 2, dynBoost: 4, hyperBass: 8, speech: false, eq: [6, 5, 3, 1, 0, 0, 0, 0, 0, 0] },
  { name: 'Rock', fidelity: 5, ambience: 2, surround: 3, dynBoost: 4, hyperBass: 3, speech: false, eq: [4, 3, 1, -1, -2, 0, 2, 3, 4, 3] },
  { name: 'Pop', fidelity: 4, ambience: 2, surround: 2, dynBoost: 3, hyperBass: 2, speech: false, eq: [-1, 1, 3, 4, 3, 0, -1, 1, 2, 2] },
  { name: 'Late Night', fidelity: 2, ambience: 1, surround: 1, dynBoost: 8, hyperBass: 1, speech: false, eq: [-2, -1, 0, 0, 0, 1, 1, 0, -1, -2] },
];

export const SKINS = {
  cyber: { title: 'Cyber Blue (Default)', colors: ['#29c5ff', '#0088ff'] },
  purple: { title: 'Neon Violet', colors: ['#c084fc', '#7c3aed'] },
  emerald: { title: 'Emerald Glow', colors: ['#34d399', '#059669'] },
  gold: { title: 'Classic Gold', colors: ['#f4d98c', '#c9962f'] },
  ruby: { title: 'Ruby Red', colors: ['#fb7185', '#e11d48'] },
};

export const RGB_MODES = {
  rgb_rainbow: { title: 'RGB Rainbow (ไล่สีรุ้ง)' },
  rgb_breath: { title: 'RGB Breathing (ไฟหายใจ)' },
  rgb_party: { title: 'RGB Party (สลับสีเป็นจังหวะ)' },
  rgb_music: { title: 'RGB Music (เต้นตามเสียงเพลง)' },
};

export const BG_SKINS = {
  cyber: { title: 'Navy Blue (Default)', colors: ['#0c2342', '#071426', '#29c5ff'] },
  midnight: { title: 'Midnight Black', colors: ['#161b24', '#090c10', '#8fa3bf'] },
  purple: { title: 'Deep Violet', colors: ['#1d1338', '#0e091f', '#c084fc'] },
  emerald: { title: 'Deep Emerald', colors: ['#0b2922', '#061713', '#34d399'] },
  gold: { title: 'Warm Gold', colors: ['#3b2b10', '#1f1607', '#f4d98c'] },
  ruby: { title: 'Deep Ruby', colors: ['#330d16', '#1a060b', '#fb7185'] },
};
