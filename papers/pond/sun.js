// 日出日落：纯 JS 按经纬度算，不问任何接口，断网也有。
//
// 用的是 SunCalc 那套低精度公式（赤纬、时差各展开成几项三角函数），
// 误差在一两分钟之内——挂在桌面上的壁纸不需要天文台的精度，只要能
// 让"天几点亮"跟窗外对得上。
//
// 判定地平线时把太阳圆面半径和大气折射一起算进去：中心落到 -0.833° 才算
// 日出/日落，也就是肉眼看到太阳边缘擦着地平线的那一刻。
(function () {
  const RAD = Math.PI / 180;
  const DAY_MS = 86400000;
  const J1970 = 2440588;
  const J2000 = 2451545;
  const OBLIQUITY = RAD * 23.4397;
  const HORIZON = -0.833 * RAD;

  const toJulian = (date) => date.getTime() / DAY_MS - 0.5 + J1970;
  const fromJulian = (j) => new Date((j + 0.5 - J1970) * DAY_MS);

  // 这一天的太阳位置：平近点角 M、真近点角修正 C、黄经 L、赤纬 dec，
  // 以及太阳过中天的儒略日 Jnoon。
  function solar(date, lon) {
    // 西经取正：公式里的经度是"往西为正"的，和通常的 lon 反号
    const lw = -lon * RAD;
    const n = Math.round(toJulian(date) - J2000 - 0.0009 - lw / (2 * Math.PI));
    const ds = 0.0009 + lw / (2 * Math.PI) + n;
    const M = RAD * (357.5291 + 0.98560028 * ds);
    const C = RAD * (1.9148 * Math.sin(M) + 0.02 * Math.sin(2 * M) + 0.0003 * Math.sin(3 * M));
    const L = M + C + RAD * 102.9372 + Math.PI;
    return {
      n: n,
      M: M,
      L: L,
      lw: lw,
      dec: Math.asin(Math.sin(OBLIQUITY) * Math.sin(L)),
      noon: J2000 + ds + 0.0053 * Math.sin(M) - 0.0069 * Math.sin(2 * L),
    };
  }

  // 返回 { rise, set }（Date），或者极昼 / 极夜时返回 { polar: "day" | "night" }——
  // 高纬度夏天太阳整天不落，那时"日出日落"这两个时刻根本不存在，别硬编一个。
  function times(date, lat, lon) {
    const d = date instanceof Date ? date : new Date(date);
    const la = Number(lat);
    const lo = Number(lon);
    if (!isFinite(la) || !isFinite(lo) || Math.abs(la) > 90 || Math.abs(lo) > 180) return null;
    const phi = la * RAD;
    const s = solar(d, lo);
    const cosH = (Math.sin(HORIZON) - Math.sin(phi) * Math.sin(s.dec)) /
      (Math.cos(phi) * Math.cos(s.dec));
    if (cosH >= 1) return { polar: "night" };
    if (cosH <= -1) return { polar: "day" };
    const H = Math.acos(cosH);
    const set = J2000 + (0.0009 + (H + s.lw) / (2 * Math.PI) + s.n) +
      0.0053 * Math.sin(s.M) - 0.0069 * Math.sin(2 * s.L);
    return { rise: fromJulian(s.noon - (set - s.noon)), set: fromJulian(set) };
  }

  // 按城市时区把时刻写成 "07:35"。时区名写坏了（data.js 里手滑）就按本机时间来，
  // 不至于因为一个字符串整行消失。
  function clock(date, tz) {
    try {
      return new Intl.DateTimeFormat("en-GB", {
        timeZone: tz,
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
      }).format(date);
    } catch (err) {
      const h = String(date.getHours()).padStart(2, "0");
      const m = String(date.getMinutes()).padStart(2, "0");
      return h + ":" + m;
    }
  }

  window.Sun = { times: times, clock: clock };
})();
