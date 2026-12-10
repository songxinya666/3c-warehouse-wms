/**
 * rand.js — 可复现伪随机（保证演示数据每次生成结果一致）
 */

export function mulberry32(seed) {
  let a = seed >>> 0;
  return function rand() {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 区间整数 [min, max] */
export const randInt = (rand, min, max) => min + Math.floor(rand() * (max - min + 1));

/** 区间小数 */
export const randFloat = (rand, min, max, digits = 2) => Number((min + rand() * (max - min)).toFixed(digits));

/** 按概率命中 */
export const chance = (rand, p) => rand() < p;

/** 从数组取一个 */
export const pickOne = (rand, arr) => arr[Math.floor(rand() * arr.length)];

/** 按权重取一个：weights = [w1, w2, ...] */
export function pickWeighted(rand, arr, weights) {
  const total = weights.reduce((a, b) => a + b, 0);
  let r = rand() * total;
  for (let i = 0; i < arr.length; i += 1) {
    r -= weights[i];
    if (r <= 0) return arr[i];
  }
  return arr[arr.length - 1];
}

/** 正态分布（Box-Muller） */
export function randNormal(rand, mean = 0, sd = 1) {
  const u1 = Math.max(rand(), 1e-9);
  const u2 = rand();
  return mean + sd * Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
}
