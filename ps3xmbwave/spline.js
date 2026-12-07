'use strict';
// Spline layer renderer: builds background/wave WebGL2 programs and draws the XMB silk wave mesh each frame.
// Ports the 19x19 cloth simulation, B-spline lattice deformation, and bicubic B-spline ribbon shading from silk-waves-web.
// Consumes `SPLINE_SETTINGS` (from `spline-settings.js`) and is called by `index.html`.

(function () {
  function compile(gl, src, type) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, src);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      const info = gl.getShaderInfoLog(shader) || 'shader compile failed';
      gl.deleteShader(shader);
      throw new Error(info);
    }
    return shader;
  }

  function link(gl, vsSrc, fsSrc) {
    const program = gl.createProgram();
    const vs = compile(gl, vsSrc, gl.VERTEX_SHADER);
    const fs = compile(gl, fsSrc, gl.FRAGMENT_SHADER);
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      const info = gl.getProgramInfoLog(program) || 'program link failed';
      gl.deleteProgram(program);
      throw new Error(info);
    }
    return program;
  }

  function uloc(gl, program, name) { return gl.getUniformLocation(program, name); }

  function aloc(gl, program, name) {
    const loc = gl.getAttribLocation(program, name);
    if (loc < 0) throw new Error('Missing attribute: ' + name);
    return loc;
  }

  function createFullscreenQuad(gl, program) {
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const posLoc = aloc(gl, program, 'aPos');
    gl.enableVertexAttribArray(posLoc);
    gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null);
    return vao;
  }

  function createGrid(gl, program, res) {
    const verts = new Float32Array(res * res * 2);
    let vi = 0;
    for (let y = 0; y < res; y++) {
      for (let x = 0; x < res; x++) {
        verts[vi++] = x;
        verts[vi++] = y;
      }
    }

    const strips = res - 1;
    const vertsPerStrip = res * 2;
    const idx = new Uint16Array(strips * (vertsPerStrip + 2) - 2);
    let ii = 0;
    for (let y = 0; y < strips; y++) {
      if (y > 0) {
        const prev = idx[ii - 1];
        idx[ii++] = prev;
        idx[ii++] = (y + 1) * res;
      }
      for (let x = 0; x < res; x++) {
        idx[ii++] = (y + 1) * res + x;
        idx[ii++] = y * res + x;
      }
    }

    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);

    const vb = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, vb);
    gl.bufferData(gl.ARRAY_BUFFER, verts, gl.STATIC_DRAW);

    const posLoc = aloc(gl, program, 'aPos');
    gl.enableVertexAttribArray(posLoc);
    gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 8, 0);

    const ib = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, idx, gl.STATIC_DRAW);

    gl.bindVertexArray(null);
    return { vao, indexCount: ii };
  }

  function clamp(v, lo, hi) {
    return Math.max(lo, Math.min(hi, v));
  }

  function clamp01(v) {
    return Math.max(0, Math.min(1, v));
  }

  function num(v, fallback) {
    return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
  }

  function smoothstep(e0, e1, x) {
    const t = clamp01((x - e0) / (e1 - e0));
    return t * t * (3 - 2 * t);
  }

  function angleToDirYDown(angleDeg) {
    const rad = (angleDeg * Math.PI) / 180;
    return [Math.cos(rad), Math.sin(rad)];
  }

  function computeDirRange(dirX, dirY) {
    const t00 = 0 * dirX + 0 * dirY;
    const t10 = 1 * dirX + 0 * dirY;
    const t01 = 0 * dirX + 1 * dirY;
    const t11 = 1 * dirX + 1 * dirY;
    const tMin = Math.min(t00, t10, t01, t11);
    const tMax = Math.max(t00, t10, t01, t11);
    return { tMin, tSpan: Math.max(1e-6, tMax - tMin) };
  }

  function toRgb01(rgb) {
    return [
      clamp01((rgb[0] || 0) / 255),
      clamp01((rgb[1] || 0) / 255),
      clamp01((rgb[2] || 0) / 255),
    ];
  }

  function resolveBackgroundGradient(settings) {
    const presets = window.BG_GRADIENT_PRESETS || {};
    const selectedKey = String(settings.gradientPreset || 'default');
    const selected = presets[selectedKey];

    if (selected && !selected.legacy && selected.colorStart && selected.colorEnd) {
      const dir = angleToDirYDown(selected.angleDeg || 0);
      const range = computeDirRange(dir[0], dir[1]);
      return {
        startRgb: toRgb01(selected.colorStart),
        endRgb: toRgb01(selected.colorEnd),
        dir,
        tMin: range.tMin,
        tSpan: range.tSpan,
      };
    }

    const cr = settings.colorR / 255;
    const cg = settings.colorG / 255;
    const cb = settings.colorB / 255;
    const top = [cr * settings.gradientTopMul, cg * settings.gradientTopMul, cb * settings.gradientTopMul * 1.2];
    const bot = [cr * settings.gradientBotMul, cg * settings.gradientBotMul, cb * settings.gradientBotMul];
    const dir = [0, 1];
    const range = computeDirRange(dir[0], dir[1]);
    return {
      startRgb: top,
      endRgb: bot,
      dir,
      tMin: range.tMin,
      tSpan: range.tSpan,
    };
  }

  // ---- Silk Waves 1:1 constants & simulation (ported from Common.glsl + BufferA.glsl) ----
  const K_PI = 3.14159265;
  const K_STEP = 2.0e-4;
  const K_WRAP = 10.0;
  const K_FADE = 0.0216;
  const K_START_CLOCK = 0.8;
  const K_START_LAG = 0.7982;
  const K_REST = 0.306;
  const K_TENSION = 0.25;
  const K_DAMPING = 2.0e-4;
  const K_PUSH = 0.1;
  const K_PULL = 0.04;
  const K_EDGE_X = 0.4;
  const K_EDGE_Y = 0.2;
  const K_WAVES = 1.0;

  const K_BOX_X = 5.677;
  const K_BOX_Y = 1.0;
  const K_BOX_Z = 1.0;
  const K_ORIGIN_Y = -0.47;
  const K_AXIS_X = -0.9942;
  const K_AXIS_Y = 0.0868;
  const K_AXIS_Z = 0.0654;
  const K_OFFSET_X = -8.2;
  const K_OFFSET_Y = -1.088;
  const K_OFFSET_Z = -8.4;

  const K_BRIGHTNESS = [0.9, 1.12, 0.7, 1.06];
  const K_SHEEN = [0.52, 0.46, 0.64, 0.5];
  const K_DENSITY = [1.76, 1.87, 1.87, 1.76];
  const K_EXPOSURE = [1.41, 1.10, 1.05, 1.20];
  const K_WHITE = [1.0, 1.0, 0.9, 1.0];
  const K_TURN = [10.0, 18.1, 18.1, 18.1];
  const K_FLARE = [-1.834, -1.34, -1.34, -1.834];
  const K_SCALE_Y = [1.2, 1.275, 1.275, 1.2];
  const K_SCALE_Z = [3.0, 2.89, 2.89, 3.0];

  const CLOTH_N = 19;
  const CLOTH_COUNT = CLOTH_N * CLOTH_N;

  // Warm-start cloth sheet from BufferA.glsl (181 uvec4 = 361 nodes packed 11:11:10 bits).
  const K_WARM = new Uint32Array([
    2906191770, 2228755344, 2449172255, 2161822228, 2301935314, 3306521363, 2607879810, 1171993695,
    1923972644, 2259061680, 2435382735, 1536345199, 1856515414, 1658852928, 2284369144, 1876716180,
    2275796104, 1944040486, 2741285927, 1121557426, 2791754706, 2162400616, 2246300514, 1574552614,
    2586139404, 1654797278, 2040898205, 1957731016, 2330006078, 2391703991, 2074159572, 2773959953,
    2342873457, 1427895360, 2287974662, 2748971992, 2346750117, 2149581824, 2691505977, 1432249741,
    2394052333, 2296404984, 2049996425, 2971319362, 2339073582, 1189078083, 2242473416, 1970003248,
    2502401369, 1733409459, 2389032206, 2049510576, 2640512154, 1366094569, 2221114433, 2288741690,
    2342308830, 2044480215, 2791508868, 2178691550, 2548079387, 1322674915, 2514533039, 2901472354,
    2094881387, 2052967612, 1972945416, 3267937070, 1570466221, 2166760562, 1608454478, 1865104927,
    1424064758, 2308217864, 2380101797, 2149581824, 2649691896, 1931758791, 2234625661, 1940024401,
    2267987483, 2149196743, 2431305154, 2649349417, 2376674657, 618468668,  2351090956, 2018661532,
    2422457506, 2056811226, 2653121596, 2274827627, 2464357336, 1394297885, 2485089146, 2334590023,
    2233801506, 2963254396, 2451237555, 2691198481, 2334241360, 1062794535, 2161824255, 3038819579,
    2006493591, 1943862727, 1360609619, 1829891152, 1159741705, 1298023710, 1134299280, 2888943203,
    2279225509, 2149581824, 1785237159, 1516490065, 1869110863, 2808924806, 1965563352, 3151740007,
    2011219345, 2597203065, 1709376791, 2615610917, 1524704458, 1662151731, 1659112535, 2728087420,
    1725850624, 1003805702, 1541542797, 2384683846, 1936087869, 1767877649, 1944416993, 2891441547,
    1709099644, 2820635557, 1629784592, 3563140188, 1537167797, 1881357279, 1633599822, 1633936477,
    1625600241, 2195307012, 1252282520, 2955418643, 2044612685, 1138129797, 2098718885, 2149581824,
    1419994845, 1688243369, 1046826612, 2133080917, 1486882319, 1524712114, 1197835697, 2401238010,
    1080419670, 3714312788, 925160693,  2828391280, 933598349,  2283295089, 1214202921, 2170825384,
    1067787220, 1784734524, 1273459566, 2758048812, 958501641,  2372488620, 1445302945, 2795832121,
    879090242,  2741044007, 1206278632, 3161040334, 1315512700, 2115943460, 1911109951, 2773619744,
    2238245077, 3160521542, 2677967045, 2644478586, 1947682981, 2149581824, 1319046988, 1768543400,
    1138970359, 2133449744, 1625816729, 2371892228, 916653615,  2127977501, 1223013838, 2958891822,
    870706537,  2976126021, 958702855,  2686731098, 1054856350, 2485964124, 950299711,  1725906210,
    1260940259, 1696168832, 1088279422, 2435021631, 1218906910, 1410259841, 1289763511, 1712860496,
    1336314459, 1499182192, 1529278964, 2102315943, 2238067117, 980822854,  2082873648, 3211330865,
    2707292417, 1362031831, 1914212517, 2149581824, 1314490248, 1617378707, 1423830826, 1369768956,
    1218236095, 1504119864, 1835095652, 942185744,  1495401992, 1994879902, 1486818712, 3085149381,
    1314710847, 2040939006, 1822559443, 1758809136, 1524475015, 1708955015, 1394564130, 2149960336,
    1746756528, 1544813516, 1373553501, 1746738048, 1503398631, 1156291796, 1642160795, 2079445524,
    1554016798, 2379551659, 2229113315, 2279883911, 1407070553, 2771680274, 1574721851, 1517147154,
    2019248293, 2149581824, 2308253610, 1264196492, 1989551926, 703425145,  2149111529, 2741065046,
    2228979311, 2925874627, 2119869985, 1852294165, 2052787630, 2221814538, 1964668234, 2896757664,
    2207700196, 1721785640, 2279382146, 1922899487, 2262529056, 2359049466, 2526694321, 1075544955,
    1977228122, 1659402918, 2169780989, 1274506219, 2061005458, 2087412444, 1758886450, 841661179,
    1930717642, 2129128487, 1796573528, 2314040406, 1578316014, 2095057514, 2199820453, 2149581824,
    2635593527, 1805808709, 2492884699, 2284578052, 2463938166, 1814033755, 3008996882, 3304428265,
    2471855559, 3529077891, 2589168983, 1029126883, 2593355010, 2736839856, 2568256664, 1297960357,
    2883206208, 2489091408, 2480337860, 2523224634, 3008834419, 1154800138, 2572770052, 2543990106,
    2937594533, 1054962538, 2425539147, 2381929722, 2543047159, 2170819403, 2320374159, 2591409250,
    2706831674, 1868544704, 2576574679, 2018362763, 2351001765, 2149581824, 2438489817, 1517112120,
    2191150712, 2359645432, 1994081820, 2241469146, 2408938948, 1524306932, 2383863133, 1691214502,
    2409139437, 2717551517, 2388061315, 2673933018, 2707096612, 1134185315, 2824645580, 2765556791,
    2732145515, 2212920722, 2887588605, 2009877706, 2782153394, 2602101954, 2631502414, 2190642521,
    2866063845, 2917383511, 2647818634, 3181325437, 2639040807, 1700875385, 2811275462, 937689736,
    2912540840, 2438767159, 2380454053, 2149581824, 1943279235, 1452747737, 1754598970, 2564751734,
    1834200516, 1537186853, 2358510965, 2846090158, 2450681084, 2733390585, 2417124507, 1721756510,
    2211580981, 1516053557, 2241260500, 1968669691, 2434270074, 2087044379, 2509495040, 1945590233,
    2568035009, 1838736468, 2488840777, 2043408565, 2379340281, 698391931,  2241229203, 697195225,
    2060572971, 904033467,  2362683585, 2559937442, 2295496803, 3428518699, 2015510616, 1641242954,
    2271369381, 2149581824, 1556926086, 2182437245, 1489741354, 2955369148, 1385121220, 1645902799,
    1389196635, 1923816461, 1623934207, 2172901982, 1464736915, 2400898366, 1267674170, 2423338162,
    1322683358, 2502816640, 1591178102, 1847524414, 1444647701, 1605133545, 1670763189, 3018134049,
    1776013896, 1779824067, 1582561766, 2270565151, 1590978954, 1291116070, 1448714535, 1666183998,
    1255424198, 2107529775, 1523493001, 2065315382, 1922682921, 2299300886, 2090870949, 2149581824,
    1543808747, 2761759416, 1325825690, 1978041495, 982228544,  2253941443, 1221369290, 2433890700,
    1426908548, 732358047,  1297059083, 2929284248, 1246743735, 1319111393, 1297087558, 2074062415,
    1305762791, 2049168221, 1280744314, 1477792484, 1293384466, 2304818416, 1398487736, 1488257793,
    1066955337, 2467877964, 907512299,  921812172,  823468412,  800722499,  1259845933, 1213807369,
    923857076,  1466586014, 1783722110, 1044890713, 1943861413, 2149581824, 1644824400, 2254195191,
    1841999591, 1299272577, 1615851150, 2350904269, 1674470938, 2971562901, 1804455354, 2786728925,
    1636861260, 1528663375, 1838185720, 1906295419, 1695777949, 1759732849, 1276376118, 1994142856,
    1595145156, 1504306074, 1242788723, 1667908482, 1242919687, 867306433,  1159203503, 882199704,
    1423565384, 1986659448, 991607277,  3566730400, 1071319431, 2510210465, 831914285,  2556560499,
    1263780056, 1316654226, 1914294437, 2149581824, 2299514726, 3206812835, 1897015088, 2480685786,
    1851135668, 2770176947, 2219855454, 895288596,  2412942843, 1507945480, 1679289785, 2401434933,
    1901671764, 1487160268, 1771652322, 2254986195, 1604127888, 1745707956, 2077959203, 1844070170,
    1495096267, 1679133489, 1943616368, 2405209429, 1855808243, 2669497097, 1637571228, 2225812257,
    1511631406, 1490891428, 1662886354, 2275646140, 1327112540, 2011820657, 1641986304, 2740237206,
    2023209125, 2149581824, 2342086563, 2447586335, 2270957338, 2695312273, 2702915294, 2003197037,
    2652468823, 2866352982, 2438786564, 1541041473, 2187423128, 2598535937, 2342620484, 2112083191,
    2355201236, 1830255557, 2153823350, 1722310048, 2283969544, 1384893734, 2275333033, 2836562706,
    2321552199, 1771498664, 2330047218, 1957786802, 2711435906, 3185159544, 2337843773, 1654715395,
    2190836189, 2057840103, 2220474732, 2194345435, 2279559472, 2229272459, 2207735973, 2149581824,
    2552282919, 2586618952, 2757574361, 2874940561, 3193888387, 2762945643, 3378157073, 1876611971,
    3084996031, 2745707183, 2896270689, 1691050914, 2691007736, 2359313393, 2632350868, 2430196694,
    2602910766, 1957004410, 3169149919, 1852203993, 2510682981, 2124590222, 2858640156, 1742211813,
    2833826474, 2308537646, 2846044736, 2114535896, 3046720069, 1205208538, 2866041308, 2505671585,
    2782310765, 2631256831, 2752827686, 1927207986, 2354634917, 2149581824, 2895875820, 1864039469,
    3009425010, 1134613494, 2850020893, 2648867840, 3294549418, 3013610534, 2942557523, 1490643914,
    2942686444, 1696254933, 3051693190, 2066510458, 2946999336, 2057913253, 2733089727, 1775938422,
    2989114197, 1015583912, 2724825849, 1483233903, 2821141142, 2803028989, 3265555008, 2908088996,
    3915409935, 1964608417, 3809991146, 1273537501, 3562078621, 1813825933, 3537389851, 1814168543,
    3117744351, 2670010914, 2375796901, 2149581824, 3327913602, 1507738222, 3114245651, 3265410152,
    3072069048, 1611717784, 3055058259, 1130242988, 2694634744, 2056827999, 2841666722, 1541731588,
    2850128950, 2292259949, 3047269344, 2984903657, 2820494189, 2690784020, 3382833952, 2819224303,
    3038870203, 1974073998, 3030626905, 916239279,  3622029840, 1566588496, 3781091750, 2469229412,
    3725894052, 1323826082, 3373457696, 2838097143, 3642050760, 2061998876, 2887465071, 2334432414,
    2266962085, 2149581824, 0,          0
  ]);

  const SPRING_OFFSETS = [
    [0, -1], [0, 1], [-1, 0], [1, 0],
    [0, -2], [0, 2], [-2, 0], [2, 0],
  ];

  const f32Tmp = new Float32Array(1);
  const u32Tmp = new Uint32Array(f32Tmp.buffer);

  function floatBitsToUint(x) {
    f32Tmp[0] = x;
    return u32Tmp[0];
  }

  function hash3(px, py, out) {
    let vx = (Math.imul(floatBitsToUint(px), 1664525) + 1013904223) >>> 0;
    let vy = (Math.imul(floatBitsToUint(py), 1664525) + 1013904223) >>> 0;
    let vz = (Math.imul(floatBitsToUint(px + py), 1664525) + 1013904223) >>> 0;
    let vw = (Math.imul(0x9e3779b9, 1664525) + 1013904223) >>> 0;
    vx = (vx + Math.imul(vy, vw)) >>> 0;
    vy = (vy + Math.imul(vz, vx)) >>> 0;
    vz = (vz + Math.imul(vx, vy)) >>> 0;
    vw = (vw + Math.imul(vy, vz)) >>> 0;
    vx = (vx ^ (vx >>> 16)) >>> 0;
    vy = (vy ^ (vy >>> 16)) >>> 0;
    vz = (vz ^ (vz >>> 16)) >>> 0;
    vw = (vw ^ (vw >>> 16)) >>> 0;
    vx = (vx + Math.imul(vy, vw)) >>> 0;
    vy = (vy + Math.imul(vz, vx)) >>> 0;
    vz = (vz + Math.imul(vx, vy)) >>> 0;
    out[0] = (vx >>> 8) * (1.0 / 16777216.0);
    out[1] = (vy >>> 8) * (1.0 / 16777216.0);
    out[2] = (vz >>> 8) * (1.0 / 16777216.0);
  }

  function bsplineBasis(t, out) {
    const s = 1.0 - t;
    const t2 = t * t;
    const t3 = t2 * t;
    out[0] = (s * s * s) / 6.0;
    out[1] = (3.0 * t3 - 6.0 * t2 + 4.0) / 6.0;
    out[2] = (-3.0 * t3 + 3.0 * t2 + 3.0 * t + 1.0) / 6.0;
    out[3] = t3 / 6.0;
  }

  function drivenEdge(row, t, out) {
    const tau = row / 19.0 + t;
    out[0] = 0.0;
    out[1] = K_EDGE_X * (0.5 + 0.5 * Math.sin(11.0 * tau));
    out[2] = K_EDGE_Y * 0.5 * (1.0 + Math.cos(15.0 * tau));
  }

  function latticeHeight(u, T, heightAmp) {
    const bump = u - (Math.sin(0.1 * T) + 0.2) / 1.2;
    const base =
      0.24 * (1.0 + Math.tanh(u - 0.5)) * (3.0 + Math.sin(2.0 * T)) * Math.sin(7.85 * u - 2.5 * T - 1.25) +
      0.5 * Math.sin(0.25 * T) +
      Math.exp(-50.0 * bump * bump);
    return base * heightAmp;
  }

  function dot4(w, arr) {
    return w[0] * arr[0] + w[1] * arr[1] + w[2] * arr[2] + w[3] * arr[3];
  }

  function resolveSilkMood(settings) {
    const preset = String(settings.gradientPreset || 'default');
    let h = 18.0;
    if (preset.endsWith('_night')) {
      h = 0.0;
    } else if (preset.endsWith('_day')) {
      h = 12.0;
    }

    const dawn = smoothstep(1.0, 5.0, h);
    const day = smoothstep(7.0, 11.0, h);
    const dusk = smoothstep(13.0, 17.0, h);
    const night = smoothstep(19.0, 23.0, h);
    const w = [
      1.0 - dawn + night,
      dawn * (1.0 - day),
      day * (1.0 - dusk),
      dusk * (1.0 - night),
    ];

    return {
      brightness: dot4(w, K_BRIGHTNESS),
      sheen: dot4(w, K_SHEEN),
      density: dot4(w, K_DENSITY),
      exposure: dot4(w, K_EXPOSURE) * 1.006,
      white: dot4(w, K_WHITE),
      turn: dot4(w, K_TURN),
      flare: dot4(w, K_FLARE),
      scaleX: 3.2,
      scaleY: dot4(w, K_SCALE_Y),
      scaleZ: dot4(w, K_SCALE_Z),
    };
  }

  function createClothSim() {
    const posPrev = new Float32Array(CLOTH_COUNT * 3);
    const posCur = new Float32Array(CLOTH_COUNT * 3);
    const posNext = new Float32Array(CLOTH_COUNT * 3);
    const velCur = new Float32Array(CLOTH_COUNT * 3);
    const velNext = new Float32Array(CLOTH_COUNT * 3);

    for (let idx = 0; idx < CLOTH_COUNT; idx++) {
      const pairBase = (idx >> 1) * 4 + ((idx & 1) ? 2 : 0);
      const wx = K_WARM[pairBase];
      const wy = K_WARM[pairBase + 1];
      const o = idx * 3;
      const px = ((wx & 2047) / 2047.0) * 6.2 - 0.5;
      const py = (((wx >>> 11) & 2047) / 2047.0) * 2.2 - 0.8;
      const pz = ((wx >>> 22) / 1023.0) * 1.8 - 0.8;
      const vx = ((wy & 2047) / 2047.0 - 0.5) * 24.0;
      const vy = (((wy >>> 11) & 2047) / 2047.0 - 0.5) * 24.0;
      const vz = ((wy >>> 22) / 1023.0 - 0.5) * 24.0;
      posPrev[o] = posCur[o] = px;
      posPrev[o + 1] = posCur[o + 1] = py;
      posPrev[o + 2] = posCur[o + 2] = pz;
      velCur[o] = vx;
      velCur[o + 1] = vy;
      velCur[o + 2] = vz;
    }

    let tPrev = K_START_CLOCK;
    let tCur = K_START_CLOCK;
    let lagPrev = K_START_LAG;
    let lagCur = K_START_LAG;
    let simFrame = 0;
    let stepAccum = 0.0;
    let prevTimeSec = null;

    const hashBuf = new Float32Array(3);
    const edgeBuf = new Float32Array(3);
    const bx = new Float32Array(4);
    const bz = new Float32Array(4);

    function stepOnce(settings) {
      posPrev.set(posCur);
      tPrev = tCur;
      lagPrev = lagCur;

      const rest = clamp(num(settings.length, K_REST), 0.22, 0.38);
      const tension = clamp(num(settings.tension, K_TENSION), 0.05, 0.35);
      const damping = clamp(num(settings.damping, K_DAMPING), 0.0, 0.01);
      const pushScale = clamp(num(settings.perturbation, K_PUSH), 0.0, 0.35);

      let nextT = tCur + K_STEP;
      if (nextT > K_WRAP) nextT = 0.0;
      const nextLag = lagCur + (nextT - lagCur) * 0.1;

      for (let row = 0; row < CLOTH_N; row++) {
        for (let col = 0; col < CLOTH_N; col++) {
          const idx = row * CLOTH_N + col;
          const o = idx * 3;
          const nx = posCur[o];
          const ny = posCur[o + 1];
          const nz = posCur[o + 2];

          let fx = 0.0;
          let fy = 0.0;
          let fz = 0.0;

          for (let s = 0; s < 8; s++) {
            const orow = row + SPRING_OFFSETS[s][0];
            const ocol = col + SPRING_OFFSETS[s][1];
            if (orow >= 0 && orow < CLOTH_N && ocol >= 0 && ocol < CLOTH_N) {
              const oo = (orow * CLOTH_N + ocol) * 3;
              const dx = posCur[oo] - nx;
              const dy = posCur[oo + 1] - ny;
              const dz = posCur[oo + 2] - nz;
              const len = Math.max(Math.hypot(dx, dy, dz), 1e-6);
              const springRest = s < 4 ? rest : rest * 2.0;
              const springTension = s < 4 ? tension : tension * 10.0;
              const k = ((len - springRest) * springTension) / len;
              fx += dx * k;
              fy += dy * k;
              fz += dz * k;
            }
          }

          hash3(idx + 32768, simFrame, hashBuf);
          let vx = velCur[o] + fx + pushScale * (hashBuf[0] * 2.0 - 1.0);
          let vy = velCur[o + 1] + fy + pushScale * (hashBuf[1] * 2.0 - 1.0);
          let vz = velCur[o + 2] + fz + pushScale * (hashBuf[2] * 2.0 - 1.0);

          let px = nx + vx * K_STEP;
          let py = ny + vy * K_STEP;
          let pz = nz + vz * K_STEP;

          const dampMul = 1.0 - damping;
          vx *= dampMul;
          vy *= dampMul;
          vz *= dampMul;

          if (col === 0) {
            vx += K_PULL;
          }

          if (col === CLOTH_N - 1) {
            drivenEdge(row, nextLag, edgeBuf);
            px = edgeBuf[0];
            py = edgeBuf[1];
            pz = edgeBuf[2];
            vx = 0.0;
            vy = 0.0;
            vz = 0.0;
          }

          posNext[o] = px;
          posNext[o + 1] = py;
          posNext[o + 2] = pz;
          velNext[o] = vx;
          velNext[o + 1] = vy;
          velNext[o + 2] = vz;
        }
      }

      posCur.set(posNext);
      velCur.set(velNext);
      tCur = nextT;
      lagCur = nextLag;
      simFrame++;
    }

    stepOnce(window.SPLINE_SETTINGS || {});

    function updateControlPoints(settings, timeSec, outTexData, mood) {
      const dt = prevTimeSec === null ? 1.0 / 60.0 : clamp(timeSec - prevTimeSec, 0.0, 0.133);
      prevTimeSec = timeSec;

      const speedScale = clamp(num(settings.flowSpeed, 0.18) / 0.18, 0.0, 8.0);
      stepAccum = Math.min(stepAccum + clamp(dt * 60.0 * speedScale, 0.0, 8.0), 8.0);

      let substeps = 0;
      while (stepAccum >= 1.0 && substeps < 8) {
        stepOnce(settings);
        stepAccum -= 1.0;
        substeps++;
      }

      const alpha = clamp01(stepAccum);
      const tInterp = tCur < tPrev ? tCur : tPrev + (tCur - tPrev) * alpha;
      const T = 10.0 * tInterp;
      const fade = clamp01(tInterp / K_FADE);
      const heightAmp = clamp(num(settings.waveHeightScale, 1.0), 0.0, 3.0);

      const rad = (mood.turn * K_PI) / 180.0;
      const sinT = Math.sin(rad);
      const cosT = Math.cos(rad);
      const oneMinusCos = 1.0 - cosT;

      for (let idx = 0; idx < CLOTH_COUNT; idx++) {
        const o = idx * 3;
        const nx = posPrev[o] + (posCur[o] - posPrev[o]) * alpha;
        const ny = posPrev[o + 1] + (posCur[o + 1] - posPrev[o + 1]) * alpha;
        const nz = posPrev[o + 2] + (posCur[o + 2] - posPrev[o + 2]) * alpha;

        const fx = nx - mood.flare;
        const fu = clamp01(fx * 0.2);
        const flare = fx < 0.0 ? 0.3 : 1.3 - Math.cos(fx * K_PI * 0.5) * (1.0 - fu * fu * (3.0 - 2.0 * fu));

        const gx = nx;
        const gy = ny * flare;
        const gz = nz * flare;

        const bxCoord = gx / K_BOX_X;
        const byCoord = (gy - K_ORIGIN_Y) / K_BOX_Y;
        const bzCoord = gz / K_BOX_Z;

        const sx = clamp(bxCoord, 0.0, 0.999) * 8.0;
        const sz = clamp(bzCoord, 0.0, 0.999) * 4.0;
        const cellX = Math.floor(sx);
        const cellZ = Math.floor(sz);

        bsplineBasis(sx - cellX, bx);
        bsplineBasis(sz - cellZ, bz);

        let ripplePrev = 0.0;
        let rippleCur = 0.0;
        for (let c = 0; c < 4; c++) {
          const w = 6.28 * clamp(cellZ + c - 1.0, 0.0, 3.0) * 0.25;
          ripplePrev += bz[c] * Math.sin(T + 100.0 - w) * 0.125;
          rippleCur += bz[c] * Math.sin(T - w) * 0.125;
        }
        ripplePrev *= heightAmp;
        rippleCur *= heightAmp;

        let shiftX = 0.0;
        let shiftY = 0.0;
        for (let a = 0; a < 4; a++) {
          const u = clamp(cellX + a - 1.0, 0.0, 7.0) * 0.125;
          const hPrev = latticeHeight(u, T + 100.0, heightAmp) + ripplePrev;
          const hCur = latticeHeight(u, T, heightAmp) + rippleCur;
          const h = hPrev + (hCur - hPrev) * fade;
          shiftX += bx[a] * (K_BOX_X * (1.3 * u * u + 0.2 * u - 0.15));
          shiftY += bx[a] * (K_BOX_Y * h + K_ORIGIN_Y);
        }

        const px = (bxCoord + shiftX) * mood.scaleX;
        const py = (byCoord + shiftY) * mood.scaleY;
        const pz = bzCoord * mood.scaleZ;

        const crossX = K_AXIS_Y * pz - K_AXIS_Z * py;
        const crossY = K_AXIS_Z * px - K_AXIS_X * pz;
        const crossZ = K_AXIS_X * py - K_AXIS_Y * px;
        const axisDot = K_AXIS_X * px + K_AXIS_Y * py + K_AXIS_Z * pz;

        const outBase = idx * 4;
        outTexData[outBase] = px * cosT + crossX * sinT + K_AXIS_X * axisDot * oneMinusCos + K_OFFSET_X;
        outTexData[outBase + 1] = py * cosT + crossY * sinT + K_AXIS_Y * axisDot * oneMinusCos + K_OFFSET_Y;
        outTexData[outBase + 2] = Math.min(pz * cosT + crossZ * sinT + K_AXIS_Z * axisDot * oneMinusCos + K_OFFSET_Z, -1.5);
        outTexData[outBase + 3] = 1.0;
      }
    }

    return { updateControlPoints };
  }

  window.createSplineLayer = function createSplineLayer(gl, canvas) {
    const settings = window.SPLINE_SETTINGS;
    if (!settings) throw new Error('Missing SPLINE_SETTINGS');

    const bgProg = link(
      gl,
      `#version 300 es
       precision highp float;
       in vec2 aPos;
       out vec2 vUvYDown;
       void main() {
         vUvYDown = vec2(aPos.x * 0.5 + 0.5, 1.0 - (aPos.y * 0.5 + 0.5));
         gl_Position = vec4(aPos, 0.0, 1.0);
       }`,
      `#version 300 es
       precision highp float;
       in vec2 vUvYDown;
       out vec4 oColor;
       uniform vec3 uColorStart;
       uniform vec3 uColorEnd;
       uniform vec2 uDir;
       uniform float uTMin;
       uniform float uTSpan;
       void main() {
         float t = dot(vUvYDown, uDir);
         float u = clamp((t - uTMin) / max(uTSpan, 1e-6), 0.0, 1.0);
         float g = u * u * (3.0 - 2.0 * u);
         oColor = vec4(mix(uColorStart, uColorEnd, g), 1.0);
       }`
    );

    const waveProg = link(
      gl,
      `#version 300 es
       precision highp float;
       precision highp int;
       precision highp sampler2D;
       in vec2 aPos;
       uniform sampler2D uControlTex;
       uniform vec2 uResolution;
       uniform float uDensity;

       const float kFocalY = 2.00569;
       const float kFocalX = 2.00569 / (16.0 / 9.0);

       out vec2 vGrid;
       out float vK;
       out float vCosK;

       vec4 bspline(float t) {
         float s = 1.0 - t;
         float t2 = t * t;
         return vec4(
           s * s * s,
           3.0 * t2 * t - 6.0 * t2 + 4.0,
           -3.0 * t2 * t + 3.0 * t2 + 3.0 * t + 1.0,
           t2 * t
         ) / 6.0;
       }

       vec4 bspline_slope(float t) {
         float s = 1.0 - t;
         return vec4(
           -s * s,
           3.0 * t * t - 4.0 * t,
           -3.0 * t * t + 2.0 * t + 1.0,
           t * t
         ) * 0.5;
       }

       void surface(sampler2D controlTex, vec2 uv, out vec3 position, out vec3 along, out vec3 across) {
         ivec2 cell = min(ivec2(uv), 15);
         vec2 f = uv - vec2(cell);
         vec4 bu = bspline(f.x);
         vec4 bv = bspline(f.y);
         vec4 du = bspline_slope(f.x);
         vec4 dv = bspline_slope(f.y);
         position = vec3(0.0);
         along = vec3(0.0);
         across = vec3(0.0);
         for (int a = 0; a < 4; ++a) {
           vec3 row = vec3(0.0);
           vec3 row_slope = vec3(0.0);
           for (int b = 0; b < 4; ++b) {
             ivec2 tc = clamp(ivec2(cell.x + b, cell.y + a), ivec2(0), ivec2(18));
             vec3 c = texelFetch(controlTex, tc, 0).xyz;
             row += bu[b] * c;
             row_slope += du[b] * c;
           }
           position += bv[a] * row;
           along += bv[a] * row_slope;
           across += dv[a] * row;
         }
       }

       vec4 clip_of(vec3 p) {
         return vec4(kFocalX * p.x, kFocalY * p.y, -1.0002 * p.z - 0.2002, -p.z);
       }

       vec2 output_scale(vec2 res) {
         float stretch = (16.0 / 9.0) * res.y / max(res.x, 1.0);
         return stretch >= 1.0 ? vec2(stretch, 1.0) : vec2(1.0, 1.0 / stretch);
       }

       void main() {
         ivec2 grid = ivec2(aPos + 0.5);
         vec2 uv = vec2(grid >> 3) + vec2(grid & 7) * (16.0 / 127.0);
         vec3 p, along, across;
         surface(uControlTex, uv, p, along, across);

         vec4 clip = clip_of(p);
         vec3 scale = vec3(kFocalX, kFocalY, -1.0002);
         vec3 normal = cross(across * scale, along * scale);
         float distance_ = max(length(clip.xyz), 1e-6);
         float facing = abs(dot(clip.xyz, normal)) / distance_;
         float k = facing / distance_ * uDensity;
         float cosine = facing / max(length(normal), 1e-12);

         vec2 outScale = output_scale(uResolution);
         gl_Position = vec4(clip.xy * outScale, clip.z, clip.w);
         vGrid = vec2(grid);
         vK = k;
         vCosK = cosine * k;
       }`,
      `#version 300 es
       precision highp float;
       in vec2 vGrid;
       in float vK;
       in float vCosK;
       out vec4 oColor;

       uniform vec2 uResolution;
       uniform float uBrightness;
       uniform float uSheen;
       uniform float uWaves;
       uniform float uExposure;
       uniform float uWhite;

       float line_level(float k) {
         return k <= 0.375
           ? 0.5 - 1.92 * max(k - 0.125, 0.0)
           : 0.02 * clamp((0.625 - k) * 4.0, 0.0, 1.0);
       }

       float sheen_level(float u) {
         float x = (u - 0.058) / 0.0354;
         return u < 0.058
           ? 0.99 * smoothstep(0.031, 0.058, u)
           : 0.99 * pow(1.0 + x * x, -1.53);
       }

       float rim(float n) {
         return min(1.0, min(n, 127.0 - n) * (10.0 / 127.0));
       }

       float tone_curve(float radiance) {
         float x = max(uExposure * radiance, 0.0);
         return x * (1.0 + x / (uWhite * uWhite)) / (1.0 + x);
       }

       void main() {
         float mask = rim(vGrid.x) * rim(vGrid.y);
         float horiz = mix(0.847, 0.925, clamp(gl_FragCoord.x / max(uResolution.x, 1.0), 0.0, 1.0));
         float rawLight = mask * (uBrightness * vK * line_level(vK) + uSheen * vK * sheen_level(vCosK)) * horiz * uWaves;
         float toned = tone_curve(rawLight);
         float light = clamp(toned / (1.0 + toned * 0.45), 0.0, 1.0);
         oColor = vec4(vec3(light), 1.0);
       }`
    );

    const bgVAO = createFullscreenQuad(gl, bgProg);
    const grid = createGrid(gl, waveProg, 128);

    const controlTexData = new Float32Array(CLOTH_COUNT * 4);
    const controlTex = gl.createTexture();

    gl.bindTexture(gl.TEXTURE_2D, controlTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, CLOTH_N, CLOTH_N, 0, gl.RGBA, gl.FLOAT, controlTexData);

    const clothSim = createClothSim();

    const bgU = {
      colorStart: uloc(gl, bgProg, 'uColorStart'),
      colorEnd: uloc(gl, bgProg, 'uColorEnd'),
      dir: uloc(gl, bgProg, 'uDir'),
      tMin: uloc(gl, bgProg, 'uTMin'),
      tSpan: uloc(gl, bgProg, 'uTSpan'),
    };

    const waveU = {
      controlTex: uloc(gl, waveProg, 'uControlTex'),
      resolution: uloc(gl, waveProg, 'uResolution'),
      density: uloc(gl, waveProg, 'uDensity'),
      brightness: uloc(gl, waveProg, 'uBrightness'),
      sheen: uloc(gl, waveProg, 'uSheen'),
      waves: uloc(gl, waveProg, 'uWaves'),
      exposure: uloc(gl, waveProg, 'uExposure'),
      white: uloc(gl, waveProg, 'uWhite'),
    };

    function render(timeSec) {
      const mood = resolveSilkMood(settings);
      clothSim.updateControlPoints(settings, timeSec, controlTexData, mood);

      gl.bindTexture(gl.TEXTURE_2D, controlTex);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, CLOTH_N, CLOTH_N, gl.RGBA, gl.FLOAT, controlTexData);

      const bgGradient = resolveBackgroundGradient(settings);

      gl.disable(gl.DEPTH_TEST);
      gl.disable(gl.BLEND);

      gl.useProgram(bgProg);
      gl.bindVertexArray(bgVAO);
      gl.uniform3f(bgU.colorStart, bgGradient.startRgb[0], bgGradient.startRgb[1], bgGradient.startRgb[2]);
      gl.uniform3f(bgU.colorEnd, bgGradient.endRgb[0], bgGradient.endRgb[1], bgGradient.endRgb[2]);
      gl.uniform2f(bgU.dir, bgGradient.dir[0], bgGradient.dir[1]);
      gl.uniform1f(bgU.tMin, bgGradient.tMin);
      gl.uniform1f(bgU.tSpan, bgGradient.tSpan);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_COLOR);

      const density = mood.density * clamp(num(settings.fresnelPower, 1.0), 0.25, 2.5);
      const brightness = mood.brightness * clamp(num(settings.brightness, 1.0), 0.0, 3.0);
      const sheen = mood.sheen * clamp(num(settings.fresnelScale, 1.0), 0.0, 4.0);
      const waves = K_WAVES * clamp(num(settings.opacity, 1.0), 0.0, 3.0);

      gl.useProgram(waveProg);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, controlTex);
      gl.uniform1i(waveU.controlTex, 0);
      gl.uniform2f(waveU.resolution, Math.max(canvas.width, 1), Math.max(canvas.height, 1));
      gl.uniform1f(waveU.density, density);
      gl.uniform1f(waveU.brightness, brightness);
      gl.uniform1f(waveU.sheen, sheen);
      gl.uniform1f(waveU.waves, waves);
      gl.uniform1f(waveU.exposure, mood.exposure);
      gl.uniform1f(waveU.white, mood.white);

      gl.bindVertexArray(grid.vao);
      gl.drawElements(gl.TRIANGLE_STRIP, grid.indexCount, gl.UNSIGNED_SHORT, 0);
      gl.bindVertexArray(null);
    }

    return { render };
  };
})();
