export interface StockMeta {
  name: string;
  industry: string;
}

const BUILTIN_DIRECTORY: Record<string, [string, string]> = {
  "0050": ["元大台灣50", "ETF"],
  "0056": ["元大高股息", "ETF"],
  "006208": ["富邦台50", "ETF"],
  "00631L": ["元大台灣50正2", "槓桿型ETF"],
  "00632R": ["元大台灣50反1", "反向型ETF"],
  "00633L": ["富邦上証正2", "槓桿型ETF"],
  "00637L": ["元大滬深300正2", "槓桿型ETF"],
  "00648R": ["元大S&P500反1", "反向型ETF"],
  "00651R": ["FH香港反1", "反向型ETF"],
  "00663L": ["國泰臺灣加權正2", "槓桿型ETF"],
  "00664R": ["國泰臺灣加權反1", "反向型ETF"],
  "00670L": ["富邦NASDAQ正2", "槓桿型ETF"],
  "00671R": ["富邦NASDAQ反1", "反向型ETF"],
  "00675L": ["富邦臺灣加權正2", "槓桿型ETF"],
  "00676R": ["富邦臺灣加權反1", "反向型ETF"],
  "00685L": ["群益臺灣加權正2", "槓桿型ETF"],
  "00686R": ["群益臺灣加權反1", "反向型ETF"],
  "00713": ["元大台灣高息低波", "ETF"],
  "00878": ["國泰永續高股息", "ETF"],
  "00919": ["群益台灣精選高息", "ETF"],
  "00929": ["復華台灣科技優息", "ETF"],
  "1101": ["台泥", "水泥工業"],
  "1216": ["統一", "食品工業"],
  "1301": ["台塑", "塑膠工業"],
  "1303": ["南亞", "塑膠工業"],
  "1503": ["士電", "電機機械"],
  "1504": ["東元", "電機機械"],
  "1513": ["中興電", "電機機械"],
  "1519": ["華城", "電機機械"],
  "1605": ["華新", "電器電纜"],
  "1795": ["美時", "生技醫療業"],
  "2002": ["中鋼", "鋼鐵工業"],
  "2105": ["正新", "橡膠工業"],
  "2207": ["和泰車", "汽車工業"],
  "2301": ["光寶科", "電腦及週邊設備業"],
  "2303": ["聯電", "半導體業"],
  "2308": ["台達電", "電子零組件業"],
  "2317": ["鴻海", "其他電子業"],
  "2324": ["仁寶", "電腦及週邊設備業"],
  "2327": ["國巨", "電子零組件業"],
  "2330": ["台積電", "半導體業"],
  "2345": ["智邦", "通信網路業"],
  "2347": ["聯強", "電子通路業"],
  "2353": ["宏碁", "電腦及週邊設備業"],
  "2356": ["英業達", "電腦及週邊設備業"],
  "2357": ["華碩", "電腦及週邊設備業"],
  "2368": ["金像電", "電子零組件業"],
  "2376": ["技嘉", "電腦及週邊設備業"],
  "2379": ["瑞昱", "半導體業"],
  "2382": ["廣達", "電腦及週邊設備業"],
  "2383": ["台光電", "電子零組件業"],
  "2395": ["研華", "電腦及週邊設備業"],
  "2408": ["南亞科", "半導體業"],
  "2409": ["友達", "光電業"],
  "2449": ["京元電子", "半導體業"],
  "2454": ["聯發科", "半導體業"],
  "2603": ["長榮", "航運業"],
  "2609": ["陽明", "航運業"],
  "2610": ["華航", "航運業"],
  "2615": ["萬海", "航運業"],
  "2618": ["長榮航", "航運業"],
  "2881": ["富邦金", "金融保險業"],
  "2882": ["國泰金", "金融保險業"],
  "2884": ["玉山金", "金融保險業"],
  "2885": ["元大金", "金融保險業"],
  "2886": ["兆豐金", "金融保險業"],
  "2891": ["中信金", "金融保險業"],
  "2892": ["第一金", "金融保險業"],
  "2912": ["統一超", "貿易百貨業"],
  "3008": ["大立光", "光電業"],
  "3017": ["奇鋐", "電腦及週邊設備業"],
  "3034": ["聯詠", "半導體業"],
  "3037": ["欣興", "電子零組件業"],
  "3044": ["健鼎", "電子零組件業"],
  "3189": ["景碩", "半導體業"],
  "3231": ["緯創", "電腦及週邊設備業"],
  "3443": ["創意", "半導體業"],
  "3481": ["群創", "光電業"],
  "3529": ["力旺", "半導體業"],
  "3533": ["嘉澤", "電子零組件業"],
  "3661": ["世芯-KY", "半導體業"],
  "3702": ["大聯大", "電子通路業"],
  "3711": ["日月光投控", "半導體業"],
  "4743": ["合一", "生技醫療業"],
  "4938": ["和碩", "電腦及週邊設備業"],
  "4958": ["臻鼎-KY", "電子零組件業"],
  "5269": ["祥碩", "半導體業"],
  "5880": ["合庫金", "金融保險業"],
  "6176": ["瑞儀", "光電業"],
  "6239": ["力成", "半導體業"],
  "6274": ["台燿", "電子零組件業"],
  "6285": ["啟碁", "通信網路業"],
  "6415": ["矽力*-KY", "半導體業"],
  "6446": ["藥華藥", "生技醫療業"],
  "6472": ["保瑞", "生技醫療業"],
  "6505": ["台塑化", "油電燃氣業"],
  "6669": ["緯穎", "電腦及週邊設備業"],
  "8046": ["南電", "電子零組件業"],
  "8069": ["元太", "光電業"],
  "9910": ["豐泰", "運動休閒"],
  "9921": ["巨大", "運動休閒"],
  "3000": ["晶創光電", "半導體"],
  "3001": ["宇軒科技", "電子零組件"],
  "3002": ["宏達電控", "半導體"],
};

const runtimeCache: Record<string, StockMeta> = {};

export function isEtfCode(rawCode: string, industry?: string): boolean {
  const c = rawCode.trim().toUpperCase();
  if (!c) return false;
  if (c.startsWith("00")) return true;
  if (industry && industry.toUpperCase().includes("ETF")) return true;
  const hit = BUILTIN_DIRECTORY[c];
  return Boolean(hit && hit[1].includes("ETF"));
}

export function isInverseEtf(rawCode: string, name?: string): boolean {
  const c = rawCode.trim().toUpperCase();
  if (!c) return false;
  if (/^\d{4,5}R$/.test(c)) return true;
  const hitName = name || BUILTIN_DIRECTORY[c]?.[0] || runtimeCache[c]?.name || "";
  return /反1|反一|反向/.test(hitName);
}

export function lookupStockSync(
  rawCode: string,
  snapDirectory?: Record<string, [string, string] | string[]>
): StockMeta | null {
  const c = rawCode.trim().toUpperCase();
  if (!c) return null;
  if (runtimeCache[c]) return runtimeCache[c];
  const fromSnap = snapDirectory?.[c];
  if (fromSnap && fromSnap.length >= 2) {
    return { name: fromSnap[0], industry: fromSnap[1] };
  }
  const fromBuiltin = BUILTIN_DIRECTORY[c];
  if (fromBuiltin) {
    return { name: fromBuiltin[0], industry: fromBuiltin[1] };
  }
  return null;
}

export async function lookupStockAsync(
  rawCode: string,
  snapDirectory?: Record<string, [string, string] | string[]>,
  finmindToken?: string
): Promise<StockMeta> {
  const c = rawCode.trim().toUpperCase();
  const hit = lookupStockSync(c, snapDirectory);
  if (hit) return hit;

  try {
    const headers: Record<string, string> = {};
    if (finmindToken && finmindToken.trim()) {
      headers["Authorization"] = `Bearer ${finmindToken.trim()}`;
    }
    const res = await fetch(
      `https://api.finmindtrade.com/api/v4/data?dataset=TaiwanStockInfo&data_id=${encodeURIComponent(
        c
      )}`,
      { headers }
    );
    if (res.ok) {
      const json = await res.json();
      const row = Array.isArray(json.data) ? json.data[0] : null;
      if (row && row.stock_name) {
        const meta: StockMeta = {
          name: String(row.stock_name).trim(),
          industry: String(row.industry_category || "台股").trim(),
        };
        runtimeCache[c] = meta;
        return meta;
      }
    }
  } catch {
    // ignore network error and fall back gracefully
  }
  return { name: c, industry: "台股" };
}
