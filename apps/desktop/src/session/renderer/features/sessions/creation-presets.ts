function pair(starts: string, ends: string) {
  return [...starts].flatMap(start => [...ends].filter(end => start !== end).map(end => start + end));
}

const chineseNames = [...new Set([
  ...pair('小阿', '禾序澈鹿满竹溪言清夏桃星墨暖白豆森柚棠梨青枫月初桐橙屿洛舟南林沐铃雀松余藤茶芽岚朵雨晴安锦川遥'),
  ...pair('云星清晓秋晚青晴暮南春夏月', '舟野竹岚溪川屿桐禾宁澜林山泽白棠'),
  ...pair('知若予安以亦书景思子明初', '夏然言宁禾远辰墨安悦涵桐晴竹'),
  ...pair('听望沐寻迎观', '风雪雨潮海月云星山澜松竹'),
  ...'小满 芒种 白露 谷雨 立夏 惊蛰 清和 南风 北辰 霁月 见山 长安 云舒 拾光 澄澈 千帆 星河 晴川 半夏 松露 橘子 布丁 豆包 山茶 白桃 抹茶 青柠 海盐 栗子 可可 圆圆 糯米 桃酥 芋圆'.split(' '),
])];
const englishNames = 'Avery Riley Alex Robin Sage Jules Sky Sam Quinn Ash River Kai Willow Jade Rowan Aspen Ivy Hazel Flora Luna Stella Leo Nova Finn Luca Theo Milo Ezra Ella Ada Mira Nico Iris Olive Eden Echo June Clara Maya Nora Orion Beau Flynn Opal Fern Reed Poppy Ember Wren Lark Lake Rain Sunny Dawn Jasper Violet Rose Ruby Daisy Moss Pearl Clay Cedar Cove Maple Piper Ellis Ari Alice Hugo Felix Max Arlo Oscar Isla Tess Zoe Billie Indie Lin Jay August Remi Noel Cleo Rory Lou Sol Kit Blair Blake Morgan Jamie Sydney Casey Taylor Charlie Jordan Cameron Logan Reese Parker Drew Bailey Hayden Harper Emery Devon Tessa Joy Penny Grace Hope Coral Skye Lyra Sora Lane'.split(' ');

/** Draw without replacement across creation pages in this window. */
export function nameDeck(names: readonly string[]) {
  const pool = [...new Set(names)];
  let remaining: string[] = [];
  let previous: string | undefined;
  return () => {
    if (!remaining.length) {
      remaining = pool.slice();
      if (previous && remaining.length > 1) {
        const index = remaining.indexOf(previous);
        [remaining[index], remaining[0]] = [remaining[0], remaining[index]];
      }
    }
    const skip = remaining.length > 1 && remaining[0] === previous ? 1 : 0;
    const i = skip + Math.floor(Math.random() * (remaining.length - skip));
    previous = remaining[i];
    remaining[i] = remaining[remaining.length - 1];
    remaining.pop();
    return previous;
  };
}

export const drawChineseName = nameDeck(chineseNames);
export const drawEnglishName = nameDeck(englishNames);
