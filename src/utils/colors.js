const USER_COLOR_PALETTE = [
  '#38BDF8', // Sky Cyan
  '#FB7185', // Crimson Rose
  '#34D399', // Emerald Mint
  '#FBBF24', // Warm Amber
  '#A78BFA', // Electric Violet
  '#F472B6', // Neon Pink
  '#2DD4BF', // Arctic Teal
  '#FB923C', // Sunset Coral
  '#60A5FA', // Cobalt Blue
  '#E879F9', // Orchid Magenta
];

const pickUserColor = (indexSeed = 0) => {
  const idx = Math.abs(Number(indexSeed)) % USER_COLOR_PALETTE.length;
  return USER_COLOR_PALETTE[idx];
};

module.exports = { USER_COLOR_PALETTE, pickUserColor };
