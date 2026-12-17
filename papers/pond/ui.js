(function () {
  // 池塘右上角有自己的时区时钟；关掉外壳统一注入的右下角 HUD，免得两份。
  window.__WALL_HUD = false;
  const NAMES = ["小满", "青团", "赤鲤", "墨白", "荷叶", "铃音", "黄金", "白金", "丹顶", "青花", "胭脂", "素雪", "金鳞", "碧波", "雨荷", "云锦", "琥珀", "月白", "朱砂", "松烟", "桃夭", "竹青", "兰舟", "星河", "晚霞", "朝露", "桂花", "荔枝", "石榴", "银杏"];
  const CITIES = [
    ["北京", 39.9042, 116.4074],
    ["上海", 31.2304, 121.4737],
    ["广州", 23.1291, 113.2644],
    ["深圳", 22.5431, 114.0579],
    ["杭州", 30.2741, 120.1551],
    ["成都", 30.5728, 104.0668],
  ];
  const COLORS = ["#e23b32", "#e0a12e", "#2b2b2b", "#6d8ea3"];
  // 天气结果的保鲜期，也是自动刷新的节奏：data.js 的 weatherCacheMinutes，没写就 120 分钟。
  // 缓存没过期就不去问接口——但页面刚打开的那一次例外，见 boot()。
  const DEFAULT_CACHE_MINUTES = 120;
  // 自动撒食的节奏：data.js 的 autoFeedSeconds，默认 0 —— 不自动撒，只有点水面才喂。
  // 写成 60 就每 60 秒撒 3~5 把，落在随机的水面上，和手点一下是一回事。
  const DEFAULT_FEED_SECONDS = 0;
  const FEED_PILES_MIN = 3;
  const FEED_PILES_MAX = 5;
  const $ = (id) => document.getElementById(id);
  let cacheMinutes = DEFAULT_CACHE_MINUTES;
  let feedSeconds = DEFAULT_FEED_SECONDS;
  // 右上角当前时间是否显示：data.js 的 showClock，默认 true。
  let showClock = true;
  let place = null;
  let others = [];
  let report = null;
  // report 是哪座城市的：换城市时缓存里那份就不该再算数
  let reportCity = null;
  // 追加城市各自一份天气，用 cityKey 当键：城市名可能重名，坐标不会
  let otherReports = {};
  let tool = "brush";
  let color = COLORS[0];
  let flipped = false;
  let drawing = false;
  let lastPt = null;
  let wallpaperOn = false;
  // 外壳声明"壁纸模式已锁定"时，页面里所有会收回窗口的入口都关掉
  const LOCKED = !!window.__YANGYU_LOCK;
  const view = $("koi-view");
  const pattern = document.createElement("canvas");
  pattern.width = view.width;
  pattern.height = view.height;

  function weatherName(code) {
    const map = {
      0: "晴", 1: "多云", 2: "多云", 3: "阴", 45: "雾", 48: "雾",
      51: "毛毛雨", 53: "毛毛雨", 55: "毛毛雨", 56: "冻雨", 57: "冻雨",
      61: "小雨", 63: "中雨", 65: "大雨", 66: "冻雨", 67: "冻雨",
      71: "小雪", 73: "中雪", 75: "大雪", 77: "雪",
      80: "阵雨", 81: "阵雨", 82: "强阵雨", 85: "阵雪", 86: "阵雪",
      95: "雷雨", 96: "雷雨", 99: "雷雨",
    };
    return map[code] || "多云";
  }

  function weatherEffect(code) {
    if ([71, 73, 75, 77, 85, 86].indexOf(code) >= 0) return "snow";
    if ([51, 53, 55, 56, 57].indexOf(code) >= 0) return "drizzle";
    if ([45, 48].indexOf(code) >= 0) return "fog";
    if ([61, 63, 65, 66, 67, 80, 81, 82, 95, 96, 99].indexOf(code) >= 0) return "rain";
    return "clear";
  }

  function toCity(raw) {
    if (!raw || !raw.name) return null;
    const lat = Number(raw.lat);
    const lon = Number(raw.lon);
    if (!isFinite(lat) || !isFinite(lon)) return null;
    return { name: String(raw.name), lat: lat, lon: lon, tz: raw.tz || "Asia/Shanghai" };
  }

  function cityKey(city) {
    return city.name + "@" + city.lat + "," + city.lon;
  }

  function cleanName(name) {
    return String(name || "").replace(/[<>]/g, "").trim().slice(0, 14);
  }

  function randomName() {
    return NAMES[Math.floor(Math.random() * NAMES.length)];
  }

  function toast(text) {
    const el = $("toast");
    el.textContent = text;
    el.classList.remove("hidden");
    clearTimeout(toast._t);
    toast._t = setTimeout(() => el.classList.add("hidden"), 2200);
  }

  function openOverlay(id) {
    $(id).classList.remove("hidden");
    $("menu").classList.add("hidden");
  }

  function closeOverlay(id) {
    $(id).classList.add("hidden");
  }

  function openSettings() {
    // 设置就是"选城市"：其余项在 exe 旁边的 config.toml 里，那里有注释
    openOverlay("overlay-city");
  }

  // 右上角留了当前时间（24 小时制 HH:mm:ss），按城市时区走，每秒跳一次。
  // 池塘的日升月落还要知道几点，顺手把时区同步给 Pond。
  function syncClock() {
    const tz = (place && place.tz) || "Asia/Shanghai";
    if (window.Pond && Pond.setClock) Pond.setClock(tz);
    const box = $("clock");
    if (box) {
      box.classList.toggle("hidden", !showClock);
      const row = $("sun");
      if (row) row.classList.toggle("clock-off", !showClock);
      if (showClock) {
        try {
          box.textContent = new Intl.DateTimeFormat("en-GB", {
            timeZone: tz, hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
          }).format(new Date());
        } catch (err) {
          const d = new Date();
          box.textContent = [d.getHours(), d.getMinutes(), d.getSeconds()]
            .map((n) => String(n).padStart(2, "0")).join(":");
        }
      }
    }
  }

  // 外壳推过来的数：整个进程树（exe + WebView2 那几个子进程）的 CPU 和常驻内存。
  // 多久推一次由外壳看着 data.js 的 sysinfoSeconds 定（默认 60 秒），页面这边只管收。
  // 没有外壳（单文件 HTML、直接在浏览器里打开）就一直是隐藏的，不留一个空框。
  function renderUsage(info) {
    const box = $("usage");
    if (!box) return;
    const cpu = Math.max(0, Math.min(100, Number(info.cpu) || 0));
    const mem = Math.round((Number(info.mem) || 0) / 1048576) + "M";
    box.textContent = "";
    // 空闲时只有零点几，整数会一直显示 0%——低于 10% 保留一位小数。
    const cpuText = cpu < 10 ? cpu.toFixed(1) + "%" : cpu.toFixed(0) + "%";
    [["CPU", cpuText], ["内存", mem]].forEach(([label, value]) => {
      const span = document.createElement("span");
      span.textContent = label + " " + value;
      box.appendChild(span);
    });
    box.classList.remove("hidden");
  }
  window.__yangyuSys = renderUsage;

  // wall 主进程每 5 秒推一次
  //   window.__wallStats({ cpu: 0.8, mem: 105 })
  // cpu 是百分比，mem 是 MB（不是字节），这里换一下口径复用 renderUsage。
  let usageAt = 0;
  window.__wallStats = function (s) {
    if (!s) return;
    const cpu = Number(s.cpu);
    const mem = Number(s.mem);
    if (!isFinite(cpu) || !isFinite(mem)) return;
    renderUsage({ cpu: cpu, mem: mem * 1048576 });
    usageAt = performance.now();
  };
  // 20 秒没收到推送就把这块收起来（在浏览器里预览时不会留下空框）。
  setInterval(function () {
    if (!usageAt || performance.now() - usageAt < 20000) return;
    usageAt = 0;
    const box = $("usage");
    if (box) box.classList.add("hidden");
  }, 5000);

  // 今天这一格说的是"此刻"，所以天气和温度都先取 current：
  // daily[0] 是整天的天气码和当天最低/最高温，傍晚再拿它说"现在"就不对了——
  // 现在 17.2°C、阴天，daily[0] 可能还是白天那场毛毛雨的 14/17°。
  // current 缺了就退回 daily（老缓存里没有 current，不该因此空掉一格）。
  function todayNow() {
    const cur = report && report.current;
    const daily = report && report.daily;
    const code = cur && cur.weather_code !== undefined
      ? cur.weather_code
      : (daily && daily.weather_code ? daily.weather_code[0] : undefined);
    const temp = cur && cur.temperature_2m !== undefined
      ? Math.round(cur.temperature_2m)
      : undefined;
    // 没有 current 就照旧报区间：老缓存里只有 daily，拿最高温冒充"现在"是骗人
    const lo = daily && daily.temperature_2m_min && daily.temperature_2m_min[0] !== undefined
      ? Math.round(daily.temperature_2m_min[0]) : undefined;
    const hi = daily && daily.temperature_2m_max && daily.temperature_2m_max[0] !== undefined
      ? Math.round(daily.temperature_2m_max[0]) : undefined;
    return { code: code, temp: temp, lo: lo, hi: hi };
  }

  function renderDays() {
    const box = $("days");
    box.textContent = "";
    const daily = report && report.daily;
    if (!daily || !daily.weather_code) return;
    const now = todayNow();
    ["今天", "明天", "后天"].forEach((label, i) => {
      if (daily.weather_code[i] === undefined) return;
      const day = document.createElement("div");
      day.className = "day";
      const b = document.createElement("b");
      b.textContent = label;
      const em = document.createElement("em");
      const span = document.createElement("span");
      if (i === 0) {
        // 今天报的是此刻，不是全天概括：一个温度，不要区间
        const code = now.code !== undefined ? now.code : daily.weather_code[0];
        em.textContent = weatherName(code);
        span.textContent = now.temp !== undefined
          ? now.temp + "°"
          : (now.lo !== undefined && now.hi !== undefined ? now.lo + " / " + now.hi + "°" : "—");
      } else {
        em.textContent = weatherName(daily.weather_code[i]);
        const lo = Math.round(daily.temperature_2m_min[i]);
        const hi = Math.round(daily.temperature_2m_max[i]);
        span.textContent = lo + " / " + hi + "°";
      }
      day.appendChild(b);
      day.appendChild(em);
      day.appendChild(span);
      box.appendChild(day);
    });
  }

  // 日出日落：主城市的经纬度自己算，不问接口。天气接口的 daily 里其实也带 sunrise/sunset，
  // 但那要有网、且只覆盖三天；这两个时刻每天都能算出来，断网时窗外照样天亮。
  // 每分钟重算一次，跨过零点就自动换成新的一天。
  function renderSun() {
    const box = $("sun");
    const rowBox = $("sun-times");
    if (!box || !rowBox) return;
    const t = place && window.Sun ? Sun.times(new Date(), place.lat, place.lon) : null;
    if (!t) {
      rowBox.classList.add("hidden");
      return;
    }
    const tz = place.tz || "Asia/Shanghai";
    rowBox.textContent = "";
    const row = [];
    if (t.polar === "day") {
      row.push(["☀️", "整日不落"]);
    } else if (t.polar === "night") {
      row.push(["🌙", "整日不亮"]);
    } else {
      row.push(["☀️", Sun.clock(t.rise, tz)]);
      row.push(["🌙", Sun.clock(t.set, tz)]);
    }
    row.forEach(([icon, text]) => {
      const span = document.createElement("span");
      const em = document.createElement("em");
      em.textContent = icon;
      span.appendChild(em);
      span.appendChild(document.createTextNode(text));
      rowBox.appendChild(span);
    });
    rowBox.classList.remove("hidden");
  }

  // 追加城市：一排一个，只看当天。三格留给主城市，多的城市不该抢那块地方。
  // 没拿到天气就先显示——，别把整行抽掉，否则数据回来时面板会跳一下。
  function renderOthers() {
    const box = $("days-others");
    box.textContent = "";
    if (!others.length) {
      box.classList.add("hidden");
      return;
    }
    box.classList.remove("hidden");
    others.forEach((city) => {
      const row = document.createElement("div");
      row.className = "j-row";
      const name = document.createElement("span");
      name.className = "j-city";
      name.textContent = city.name;
      const cond = document.createElement("span");
      cond.className = "j-cond";
      const temp = document.createElement("span");
      temp.className = "j-temp";
      const cached = otherReports[cityKey(city)];
      const daily = cached && cached.daily;
      const cur = cached && cached.current;
      // 跟主城市一样先看 current：这是"现在"的天气和温度，daily[0] 只是这一天的概括
      let code;
      if (cur && cur.weather_code !== undefined) code = cur.weather_code;
      else if (daily && daily.weather_code && daily.weather_code[0] !== undefined) code = daily.weather_code[0];
      let t = cur && cur.temperature_2m !== undefined ? cur.temperature_2m : undefined;
      if (t === undefined && daily && daily.temperature_2m_max) t = daily.temperature_2m_max[0];
      cond.textContent = code === undefined ? "—" : weatherName(code);
      temp.textContent = t === undefined || t === null ? "—" : Math.round(t) + "°";
      row.appendChild(name);
      row.appendChild(cond);
      row.appendChild(temp);
      box.appendChild(row);
    });
  }

  function applyAtmosphere() {
    const code = report && report.current ? report.current.weather_code : 1;
    const wind = report && report.current ? report.current.wind_speed_10m : 0;
    let effect = weatherEffect(code);
    // 风够大就按大风渲染，池塘的波纹跟着急起来
    if (effect === "clear" && wind >= 32) effect = "wind";
    Pond.setAtmosphere({ effect: effect, wind: wind, tz: (place && place.tz) || "Asia/Shanghai" });
  }

  function renderWeather() {
    $("place-label").textContent = place ? place.name : "未知城市";
    renderDays();
    renderSun();
    renderOthers();
    applyAtmosphere();
    markChips();
  }

  function forecastUrl(city, days) {
    return "https://api.open-meteo.com/v1/forecast?latitude=" + city.lat +
      "&longitude=" + city.lon +
      "&current=temperature_2m,weather_code,wind_speed_10m" +
      "&daily=weather_code,temperature_2m_max,temperature_2m_min&timezone=auto&forecast_days=" + days;
  }

  async function fetchReport(city, days) {
    const res = await fetch(forecastUrl(city, days));
    if (!res.ok) throw new Error("status " + res.status);
    const data = await res.json();
    data.fetchedAt = Date.now();
    if (data.timezone) city.tz = data.timezone;
    return data;
  }

  function freshAt(rep) {
    if (!rep || !rep.fetchedAt) return false;
    return Date.now() - rep.fetchedAt < cacheMinutes * 60 * 1000;
  }

  async function loadWeather(force) {
    if (!place) return;
    const sameCity = reportCity && cityKey(reportCity) === cityKey(place);
    if (!force && sameCity && freshAt(report)) return;
    try {
      report = await fetchReport(place, 3);
      reportCity = { name: place.name, lat: place.lat, lon: place.lon, tz: place.tz };
      try { localStorage.setItem("bitan.weather", JSON.stringify({ place, report })); } catch (err) { /* ignore */ }
      renderWeather();
      syncClock();
    } catch (err) {
      // 断网时右上角不留空：三格还在，只是变一句话。池塘照常游。
      if (report) {
        renderDays();
      } else {
        const box = $("days");
        box.textContent = "";
        const note = document.createElement("div");
        note.className = "day-note";
        note.textContent = "暂时连不上天气服务";
        box.appendChild(note);
      }
      syncClock();
      // 日出日落不靠网络，接口挂了也照算
      renderSun();
    }
  }

  // 追加城市只要当天：三格是主城市的，多的城市一排看个大概就够。
  // 单个城市挂了就留着上一次的数，从来没拿到过就显示——，不连累别的城市。
  async function loadOthers(force) {
    if (!others.length) return;
    await Promise.all(others.map(async (city) => {
      const key = cityKey(city);
      if (!force && freshAt(otherReports[key])) return;
      try {
        otherReports[key] = await fetchReport(city, 1);
      } catch (err) { /* 这一个没拿到，别的照常 */ }
    }));
    try {
      localStorage.setItem("bitan.weather.others", JSON.stringify(otherReports));
    } catch (err) { /* ignore */ }
    renderOthers();
  }

  // force = 定时器到点了、或者页面刚打开，该换一份新的；不带 force 就只在缓存过期时去问。
  // 启动那一下也是 force：先把上次那三格画出来，同时照样敲一次接口，等真数回来再换掉。
  function refresh(force) {
    loadWeather(force);
    loadOthers(force);
  }

  function savePlace() {
    try { localStorage.setItem("bitan.place", JSON.stringify(place)); } catch (err) { /* ignore */ }
  }

  async function usePlace(next) {
    place = {
      name: next.name,
      lat: Number(next.lat),
      lon: Number(next.lon),
      tz: next.tz || "Asia/Shanghai",
    };
    savePlace();
    // 手动选的城市就是主城市；它要是本来在后面那排里，就把它摘掉，别占两行
    others = others.filter((city) => cityKey(city) !== cityKey(place));
    saveOthers();
    $("place-label").textContent = place.name;
    $("use-geo").checked = false;
    markChips();
    closeOverlay("overlay-city");
    // 手点的城市就当用户想立刻看到新的，不给缓存留面子
    await loadWeather(true);
    loadOthers(true);
  }

  function markChips() {
    document.querySelectorAll("#city-chips button").forEach((btn) => {
      btn.classList.toggle("on", place && btn.dataset.name === place.name);
    });
  }

  async function searchCity() {
    const q = $("city-input").value.trim();
    const box = $("city-results");
    box.textContent = "";
    if (!q) return;
    const url = "https://geocoding-api.open-meteo.com/v1/search?name=" + encodeURIComponent(q) + "&count=6&language=zh&format=json";
    try {
      const res = await fetch(url);
      const data = await res.json();
      const rows = data.results || [];
      if (!rows.length) {
        const empty = document.createElement("div");
        empty.className = "fine";
        empty.textContent = "没有找到这个城市";
        box.appendChild(empty);
        return;
      }
      rows.forEach((row) => {
        const btn = document.createElement("button");
        btn.type = "button";
        const admin = row.admin1 ? " · " + row.admin1 : "";
        btn.textContent = row.name + admin;
        btn.addEventListener("click", () => usePlace({
          name: row.name,
          lat: row.latitude,
          lon: row.longitude,
          tz: row.timezone,
        }));
        box.appendChild(btn);
      });
    } catch (err) {
      const empty = document.createElement("div");
      empty.className = "fine";
      empty.textContent = "搜索失败，请稍后再试";
      box.appendChild(empty);
    }
  }

  async function useHere() {
    $("place-label").textContent = "正在定位…";
    $("use-geo").checked = true;
    try {
      const pos = await new Promise((resolve, reject) => {
        if (!navigator.geolocation) { reject(new Error("no geo")); return; }
        navigator.geolocation.getCurrentPosition(resolve, reject, { enableHighAccuracy: false, timeout: 6000, maximumAge: 600000 });
      });
      let name = "当前位置";
      try {
        const rev = await fetch("https://geocoding-api.open-meteo.com/v1/reverse?latitude=" + pos.coords.latitude + "&longitude=" + pos.coords.longitude + "&language=zh&format=json");
        if (rev.ok) {
          const data = await rev.json();
          if (data.results && data.results[0]) name = data.results[0].name;
        }
      } catch (err) { /* 没有逆地理也没关系 */ }
      await usePlace({ name, lat: pos.coords.latitude, lon: pos.coords.longitude });
      $("use-geo").checked = true;
      return;
    } catch (err) { /* 继续用网络位置 */ }
    try {
      const res = await fetch("https://ipwho.is/");
      const data = await res.json();
      if (!data.success) throw new Error("ip");
      let name = data.city || "当前位置";
      let lat = data.latitude;
      let lon = data.longitude;
      try {
        const found = await fetch("https://geocoding-api.open-meteo.com/v1/search?name=" + encodeURIComponent(name) + "&count=1&language=zh&format=json");
        const json = await found.json();
        if (json.results && json.results[0]) {
          name = json.results[0].name;
          lat = json.results[0].latitude;
          lon = json.results[0].longitude;
        }
      } catch (err) { /* 用原始坐标 */ }
      await usePlace({ name, lat, lon, tz: data.timezone && data.timezone.id });
      $("use-geo").checked = true;
    } catch (err) {
      $("use-geo").checked = false;
      // 有外壳时城市在浏览器里的设置页面选，别让人在这层弹窗里找
      toast("没拿到位置，右键菜单里可以选一个城市");
      if (!place) await usePlace({ name: "杭州", lat: 30.2741, lon: 120.1551 });
    }
  }

  function renderRank() {
    const data = Pond.getRanking();
    const list = $("rank-list");
    list.textContent = "";
    data.list.forEach((fish, index) => {
      const li = document.createElement("li");
      const who = document.createElement("div");
      who.className = "who";
      const no = document.createElement("span");
      no.className = "no";
      no.textContent = String(index + 1).padStart(2, "0");
      const mini = document.createElement("i");
      mini.className = "mini";
      mini.style.background = fish.color;
      const text = document.createElement("div");
      const name = document.createElement("div");
      name.className = "name";
      name.textContent = fish.name;
      const id = document.createElement("div");
      id.className = "id";
      id.textContent = "锦鲤 #" + String(fish.num).padStart(3, "0");
      text.appendChild(name);
      text.appendChild(id);
      who.appendChild(no);
      who.appendChild(mini);
      who.appendChild(text);
      const count = document.createElement("div");
      count.className = "count";
      count.textContent = fish.eaten + " 粒";
      li.appendChild(who);
      li.appendChild(count);
      list.appendChild(li);
    });
    $("rank-foot").textContent = data.guests + " 位小食客 · 共吃到 " + data.total + " 粒鱼粮";
  }

  function composite() {
    const g = view.getContext("2d");
    g.clearRect(0, 0, view.width, view.height);
    g.save();
    if (flipped) {
      g.translate(view.width, 0);
      g.scale(-1, 1);
    }
    Pond.drawKoiPreview(g, view, pattern);
    g.restore();
  }

  function syncSizeLabel() {
    const label = $("size-label");
    if (label) label.textContent = "鱼的大小 " + $("body-scale").value + "%";
  }

  function localPoint(ev) {
    const rect = view.getBoundingClientRect();
    let x = ((ev.clientX - rect.left) / rect.width) * view.width;
    const y = ((ev.clientY - rect.top) / rect.height) * view.height;
    if (flipped) x = view.width - x;
    return { x, y };
  }

  function paintTo(pt) {
    const g = pattern.getContext("2d");
    g.save();
    g.clip(Pond.koiClipPath(view.width, view.height));
    g.lineCap = "round";
    g.lineJoin = "round";
    g.lineWidth = Number($("brush-size").value);
    if (tool === "eraser") {
      g.globalCompositeOperation = "destination-out";
      g.strokeStyle = "rgba(0,0,0,1)";
      g.fillStyle = "rgba(0,0,0,1)";
    } else {
      g.globalCompositeOperation = "source-over";
      g.strokeStyle = color;
      g.fillStyle = color;
    }
    g.beginPath();
    if (Math.hypot(pt.x - lastPt.x, pt.y - lastPt.y) < 0.8) {
      g.arc(pt.x, pt.y, Math.max(1, g.lineWidth / 2), 0, Math.PI * 2);
      g.fill();
    } else {
      g.moveTo(lastPt.x, lastPt.y);
      g.lineTo(pt.x, pt.y);
      g.stroke();
    }
    g.restore();
    lastPt = pt;
    composite();
  }

  function renderGallery() {
    const box = $("gallery");
    box.textContent = "";
    const rows = Pond.getCustoms();
    if (!rows.length) {
      const empty = document.createElement("div");
      empty.className = "empty-note";
      empty.textContent = "还没有自己画的锦鲤。画一条，放进池塘吧。";
      box.appendChild(empty);
      return;
    }
    rows.forEach((fish) => {
      const card = document.createElement("div");
      card.className = "g-card";
      const img = document.createElement("img");
      img.alt = fish.name;
      img.src = fish.src;
      const name = document.createElement("div");
      name.className = "g-name";
      name.textContent = fish.name;
      const del = document.createElement("button");
      del.type = "button";
      del.textContent = "删除";
      del.addEventListener("click", () => {
        Pond.removeCustom(fish.num);
        renderGallery();
        toast(fish.name + " 游走了");
      });
      card.appendChild(img);
      card.appendChild(name);
      card.appendChild(del);
      box.appendChild(card);
    });
  }

  function release() {
    const name = cleanName($("koi-name").value) || randomName();
    composite();
    const fish = Pond.addCustom({
      name,
      scale: Number($("body-scale").value) / 100,
      src: Pond.exportPaint(pattern),
      v: 2,
    });
    if (!fish) {
      toast("这条鱼没有放进去");
      return;
    }
    pattern.getContext("2d").clearRect(0, 0, pattern.width, pattern.height);
    $("koi-name").value = "";
    $("body-scale").value = "100";
    syncSizeLabel();
    composite();
    renderGallery();
    toast(name + " 已经游进池塘");
  }

  function buildMenu(x, y) {
    const menu = $("menu");
    menu.textContent = "";
    const items = [
      ["在这里投喂", () => Pond.feed(x, y)],
      ["排行榜", () => { renderRank(); openOverlay("overlay-rank"); }],
      ["我的锦鲤", () => { renderGallery(); openOverlay("overlay-koi"); }],
      ["设置城市", openSettings],
    ];
    // 锁死壁纸模式时不给全屏入口，免得手滑把池塘收成窗口
    if (!LOCKED) items.push([wallpaperOn ? "退出全屏" : "全屏", toggleFull]);
    items.forEach(([label, fn]) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.textContent = label;
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        menu.classList.add("hidden");
        fn();
      });
      menu.appendChild(btn);
    });
    menu.style.left = Math.min(x, window.innerWidth - 180) + "px";
    menu.style.top = Math.min(y, window.innerHeight - 220) + "px";
    menu.classList.remove("hidden");
  }

  function toggleFull() {
    if (window.wallpaper) {
      window.wallpaper.toggle().then((state) => { wallpaperOn = !!(state && state.on); }).catch(() => {});
      return;
    }
    if (!document.fullscreenElement) document.documentElement.requestFullscreen().catch(() => {});
    else document.exitFullscreen().catch(() => {});
  }

  function bootCities() {
    const box = $("city-chips");
    CITIES.forEach(([name, lat, lon]) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.textContent = name;
      btn.dataset.name = name;
      btn.addEventListener("click", () => usePlace({ name, lat, lon }));
      box.appendChild(btn);
    });
  }

  function bootSwatches() {
    const box = $("swatches");
    COLORS.forEach((hex, index) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.style.background = hex;
      btn.title = hex;
      if (index === 0) btn.classList.add("on");
      btn.addEventListener("click", () => {
        color = hex;
        tool = "brush";
        document.querySelectorAll(".tools button").forEach((el) => el.classList.toggle("on", el.dataset.tool === "brush"));
        box.querySelectorAll("button").forEach((el) => el.classList.toggle("on", el === btn));
      });
      box.appendChild(btn);
    });
  }

  function bind() {
    $("city-search").addEventListener("click", searchCity);
    $("city-input").addEventListener("keydown", (e) => { if (e.key === "Enter") searchCity(); });
    $("use-geo").addEventListener("change", () => { if ($("use-geo").checked) useHere(); });
    document.querySelectorAll("[data-close]").forEach((btn) => {
      btn.addEventListener("click", () => closeOverlay(btn.dataset.close));
    });
    document.querySelectorAll(".overlay").forEach((overlay) => {
      overlay.addEventListener("pointerdown", (e) => {
        if (e.target === overlay) overlay.classList.add("hidden");
      });
    });
    $("btn-random-name").addEventListener("click", () => { $("koi-name").value = randomName(); });
    $("btn-release").addEventListener("click", release);
    $("btn-clear").addEventListener("click", () => {
      pattern.getContext("2d").clearRect(0, 0, pattern.width, pattern.height);
      composite();
    });
    $("btn-flip").addEventListener("click", () => { flipped = !flipped; composite(); });
    $("body-scale").addEventListener("input", syncSizeLabel);
    document.querySelectorAll(".tools button[data-tool]").forEach((btn) => {
      btn.addEventListener("click", () => {
        tool = btn.dataset.tool;
        document.querySelectorAll(".tools button[data-tool]").forEach((el) => el.classList.toggle("on", el === btn));
      });
    });
    view.addEventListener("pointerdown", (e) => {
      drawing = true;
      view.setPointerCapture(e.pointerId);
      lastPt = localPoint(e);
      paintTo(lastPt);
    });
    view.addEventListener("pointermove", (e) => { if (drawing) paintTo(localPoint(e)); });
    view.addEventListener("pointerup", () => { drawing = false; });
    view.addEventListener("pointerleave", () => { drawing = false; });

    $("pond").addEventListener("contextmenu", (e) => {
      e.preventDefault();
      buildMenu(e.clientX, e.clientY);
    });
    document.addEventListener("pointerdown", (e) => {
      const menu = $("menu");
      if (!menu.classList.contains("hidden") && !menu.contains(e.target)) menu.classList.add("hidden");
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        document.querySelectorAll(".overlay").forEach((el) => el.classList.add("hidden"));
        $("menu").classList.add("hidden");
      }
      if (e.key === "F11") {
        e.preventDefault();
        if (!window.wallpaper) toggleFull();
      }
    });
    setTimeout(() => $("hint").classList.add("fade"), 9000);
  }

  function restore() {
    try {
      const cached = JSON.parse(localStorage.getItem("bitan.weather") || "null");
      if (cached && cached.report) {
        report = cached.report;
        reportCity = toCity(cached.place);
      }
      const saved = JSON.parse(localStorage.getItem("bitan.place") || "null");
      if (saved && saved.name && saved.lat && saved.lon) place = saved;
      const extra = JSON.parse(localStorage.getItem("bitan.others") || "null");
      if (Array.isArray(extra)) others = extra.map(toCity).filter(Boolean);
      const extraReports = JSON.parse(localStorage.getItem("bitan.weather.others") || "null");
      if (extraReports && typeof extraReports === "object") otherReports = extraReports;
    } catch (err) { /* ignore */ }
  }

  // 配置来自 data.js：那是一段普通 JavaScript，在 index.html 里先于本文件引入，
  // 干的就是 window.__POND_DATA = { ... }。能写注释，所以每个键都能在旁边解释自己。
  // 没这个文件（或它写崩了）就当没配，全部退回默认值，池塘照常游。
  function loadData() {
    const data = window.__POND_DATA && typeof window.__POND_DATA === "object" ? window.__POND_DATA : null;
    if (!data) return;
    // 缓存时长：不写或写坏就沿用默认值。0 也是坏值（等于永不刷新），所以要求 > 0
    const minutes = Number(data.weatherCacheMinutes);
    if (isFinite(minutes) && minutes > 0) cacheMinutes = Math.max(1, Math.round(minutes));
    // 撒食间隔：0 是合法值，意思是「不自动撒」，所以判据是 >= 0
    const secs = Number(data.autoFeedSeconds);
    if (isFinite(secs) && secs >= 0) feedSeconds = Math.round(secs);
    // 是否显示当前时间：只有明确写成布尔值才算数，没写或写坏都沿用默认值（显示）。
    if (typeof data.showClock === "boolean") showClock = data.showClock;
    // 池子里养几条、鱼和乌龟青蛙多大、哪几条有名字有颜色，也由它说了算
    Pond.applyLook(data);
    // 两种写法都认：places 数组（第一个是主城市，其余是追加的），
    // 或者老的 place 单城 + others 数组。老配置不用改。
    const list = (Array.isArray(data.places) ? data.places : [data.place].concat(Array.isArray(data.others) ? data.others : []))
      .map(toCity)
      .filter(Boolean);
    if (!list.length) return;
    place = list[0];
    others = list.slice(1).filter((city) => cityKey(city) !== cityKey(place));
    savePlace();
    saveOthers();
  }

  function saveOthers() {
    try { localStorage.setItem("bitan.others", JSON.stringify(others)); } catch (err) { /* ignore */ }
  }

  // 先按 data.js 配好池子再 init，免得第一帧是默认那 28 条、后面又重铺一次
  Pond.configure(window.__POND_DATA);
  Pond.init($("pond"));
  Pond.onEat = () => {
    if (!$("overlay-rank").classList.contains("hidden")) renderRank();
  };
  Pond.onRoster = () => {
    if (!$("overlay-koi").classList.contains("hidden")) renderGallery();
  };
  bootCities();
  bootSwatches();
  bind();
  if (window.wallpaper) {
    window.wallpaper.state().then((state) => { wallpaperOn = !!(state && state.on); }).catch(() => {});
    window.wallpaper.onChange((on) => { wallpaperOn = !!on; });
  }
  syncSizeLabel();
  composite();
  restore();
  // 时钟在 boot()/loadData() 之前就要按配置就位，免得 showClock:false 时先闪一下再隐藏。
  if (window.__POND_DATA && typeof window.__POND_DATA.showClock === "boolean") {
    showClock = window.__POND_DATA.showClock;
  }
  syncClock();
  boot();
  // 时钟每秒跳；日出日落每分钟重算一次（跨零点、换城市都不用额外通知）
  setInterval(() => syncClock(), 1000);
  setInterval(() => renderSun(), 60 * 1000);

  // 到点就往水里撒几把食。间隔 0 或负数等于关掉，不装定时器。
  function startAutoFeed() {
    if (!(feedSeconds > 0)) return;
    setInterval(() => {
      const piles = FEED_PILES_MIN + Math.floor(Math.random() * (FEED_PILES_MAX - FEED_PILES_MIN + 1));
      Pond.feedRandom(piles);
    }, feedSeconds * 1000);
  }

  function boot() {
    loadData();
    // 刷新节奏跟着天气的保鲜期走：data.js 改完重启，跳的间隔就照新的来
    setInterval(() => { if (place) refresh(true); }, cacheMinutes * 60 * 1000);
    startAutoFeed();
    if (place) {
      // 先按缓存画，再强制去问一次：每次启动都是最新的一份，不为 localStorage 里那点保鲜期将就。
      renderWeather();
      refresh(true);
    } else if (report) {
      renderWeather();
      useHere();
    } else {
      useHere();
    }
  }
})();
