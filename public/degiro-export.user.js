// ==UserScript==
// @name         Chart and Trade: copy the DEGIRO portfolio
// @namespace    chart-and-trade
// @version      1.2
// @description  Adds a "Copy Degiro watchlist" button to DEGIRO. Paste the result into Chart and Trade. Only reads; changes nothing at DEGIRO.
// @match        https://trader.degiro.nl/*
// @run-at       document-idle
// @noframes
// @grant        GM_setClipboard
// ==/UserScript==

(() => {
  // DEGIRO has no official way to do this. These are the requests of its own page, made with your own login, and they may change.

  /** TradingView's name of an exchange, by its market identifier or DEGIRO's short name */
  const EXCHANGES = {
    XNAS: 'NASDAQ', XNCM: 'NASDAQ', XNGS: 'NASDAQ', XNMS: 'NASDAQ', NDQ: 'NASDAQ', XNYS: 'NYSE', NSY: 'NYSE', XASE: 'AMEX', ARCX: 'AMEX', ASE: 'AMEX',
    XETR: 'XETR', XET: 'XETR', XFRA: 'FWB', FRA: 'FWB', TDG: 'TRADEGATE', XGAT: 'TRADEGATE',
    XAMS: 'EURONEXT', EAM: 'EURONEXT', XPAR: 'EURONEXT', EPA: 'EURONEXT', XBRU: 'EURONEXT', EBR: 'EURONEXT', XLIS: 'EURONEXT', ELI: 'EURONEXT',
    XMIL: 'MIL', MTAA: 'MIL', MIL: 'MIL', XMAD: 'BME', XMCE: 'BME', MAD: 'BME', XLON: 'LSE', LSE: 'LSE', XSWX: 'SIX', XVTX: 'SIX', SWX: 'SIX',
    XWAR: 'GPW', WSE: 'GPW', XHKG: 'HKEX', HKS: 'HKEX', XTSE: 'TSX', TOR: 'TSX', XSTO: 'OMXSTO', OMX: 'OMXSTO', XCSE: 'OMXCOP', OMK: 'OMXCOP',
    XHEL: 'OMXHEX', XOSL: 'OSL', OSL: 'OSL', XTKS: 'TSE', XASX: 'ASX', XWBO: 'VIE', WBAG: 'VIE',
  };
  /** How a price in a currency becomes dollars: a factor, a pair to multiply by or one to divide by */
  const DOLLARS = {
    USD: {}, EUR: { times: 'EURUSD' }, GBP: { times: 'GBPUSD' }, GBX: { factor: 0.01, times: 'GBPUSD' }, AUD: { times: 'AUDUSD' },
    PLN: { over: 'USDPLN' }, CHF: { over: 'USDCHF' }, SEK: { over: 'USDSEK' }, NOK: { over: 'USDNOK' }, DKK: { over: 'USDDKK' },
    CAD: { over: 'USDCAD' }, HKD: { over: 'USDHKD' }, JPY: { over: 'USDJPY' }, CZK: { over: 'USDCZK' }, HUF: { over: 'USDHUF' },
  };
  /** The app's formulas have at most 60 tickers, some of them currencies */
  const AT_ONCE = 50;

  /** DEGIRO's rows are lists of {name, value} */
  const fields = (row) => Object.fromEntries(row.value.map((f) => [f.name, f.value]));

  /** holdings = [{symbol, size, currency, category, exchange}], exchange = the codes by which it is looked up */
  const build = (holdings, date) => {
    const sections = new Map();
    const skipped = [];
    for (const h of holdings) {
      const exchange = h.exchange.map((code) => EXCHANGES[code]).find(Boolean);
      const ticker = String(h.symbol ?? '').trim().toUpperCase().replace(/[ /]+/g, '_');
      if (!exchange || !ticker) { skipped.push(`${h.name || h.symbol}: ${exchange ? 'no ticker' : 'unknown exchange'}`); continue; }
      const category = /^[A-D]$/.test(h.category) ? h.category : 'No category';
      if (!sections.has(category)) sections.set(category, new Map());
      const tv = `${exchange}:${ticker}`;
      const old = sections.get(category).get(tv);
      sections.get(category).set(tv, { tv, size: (old?.size ?? 0) + h.size, currency: h.currency });
    }
    const symbols = [];
    for (const category of [...sections.keys()].sort()) {
      const own = [...sections.get(category).values()];
      symbols.push(`###${category}`, ...own.map((h) => h.tv));
      const terms = [];
      for (const h of own) {
        const to = DOLLARS[h.currency];
        // A formula reads - and _ as something else
        if (!to || /[-_]/.test(h.tv.split(':')[1])) { skipped.push(`${h.tv}: in the list, but not in the value of ${category}`); continue; }
        // The number first: a formula that begins with the ticker above it would hang from it as a subitem
        const size = Number((h.size * (to.factor ?? 1)).toFixed(6));
        terms.push(`${size}*${h.tv}${to.times ? `*FX:${to.times}` : ''}${to.over ? `/FX:${to.over}` : ''}`);
      }
      for (let i = 0; i < terms.length; i += AT_ONCE) symbols.push(terms.slice(i, i + AT_ONCE).join('+'));
    }
    const name = `Degiro ${date}`;
    return { data: { format: 'etoro-trading-watchlists-1', lists: [{ key: `degiro-${date}`, type: 'custom', name, symbols }] }, skipped };
  };

  /** The session of the open page: from the addresses it has asked, else its cookie */
  const session = () => {
    const asked = performance.getEntriesByType('resource').map((e) => e.name).reverse();
    const found = asked.map((u) => /(?:sessionId=|jsessionid=)([\w.-]+)/i.exec(u)?.[1]).find(Boolean) ?? /JSESSIONID=([\w.-]+)/.exec(document.cookie)?.[1];
    if (!found) throw new Error('No session found. Log in, open the portfolio and try again.');
    return found;
  };
  const get = async (what, path, options) => {
    const res = await fetch(path, { credentials: 'include', ...options });
    if (!res.ok) throw new Error(`DEGIRO answered ${res.status} when asked for ${what}. Reload the page and try again.`);
    return res.json();
  };

  /** The list of exchanges. DEGIRO has moved it before, so the places where it has been are tried in turn. */
  const exchangeList = async (who) => {
    // The page's own settings say where it is, where they still name it
    const config = await get('its settings', '/login/secure/config').catch(() => null);
    const places = ['/productsearch/secure/v1/config/dictionary', config?.data?.dictionaryUrl, '/product_search/config/dictionary/'].filter(Boolean);
    const answers = [];
    for (const place of places) {
      try {
        const answer = await get('the list of exchanges', `${place}?${who}`);
        const list = answer.exchanges ?? answer.data?.exchanges;
        if (list?.length) return list;
        answers.push(`${place}: no exchanges in the answer`);
      } catch (e) {
        answers.push(`${place}: ${e.message}`);
      }
    }
    throw new Error(`the list of exchanges was not found.\n${answers.join('\n')}`);
  };

  const read = async () => {
    const id = session();
    const account = (await get('the account', `/pa/secure/client?sessionId=${id}`)).data.intAccount;
    const who = `intAccount=${account}&sessionId=${id}`;
    const update = await get('the portfolio', `/trading/secure/v5/update/${account};jsessionid=${id}?portfolio=0`);
    const rows = update.portfolio.value.map(fields).filter((r) => r.positionType === 'PRODUCT' && Number(r.size) > 0);
    const products = (await get('the names of the holdings', `/product_search/secure/v5/products/info?${who}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(rows.map((r) => String(r.id))),
    })).data;
    const exchanges = new Map((await exchangeList(who)).map((e) => [String(e.id), [e.micCode, e.hiqAbbr, e.code]]));
    const holdings = [];
    const other = [];
    for (const r of rows) {
      const p = products[r.id];
      if (!p || !/^(STOCK|ETF)$/i.test(p.productType)) { other.push(`${p?.name ?? r.id}: not a share or fund`); continue; }
      holdings.push({ symbol: p.symbol, name: p.name, size: Number(r.size), currency: p.currency, category: p.category, exchange: exchanges.get(String(p.exchangeId)) ?? [] });
    }
    if (!holdings.length) throw new Error('No shares or funds found in the portfolio.');
    const now = new Date();
    const result = build(holdings, now.toLocaleDateString('sv-SE'));
    return { ...result, skipped: [...other, ...result.skipped], count: holdings.length };
  };

  if (typeof document === 'undefined') { globalThis.degiroBuild = build; return; }

  const button = document.createElement('button');
  button.textContent = 'Copy Degiro watchlist';
  button.title = 'For Chart and Trade: then choose "Import…" there and press Ctrl+V';
  button.style.cssText = 'position:fixed;left:8px;bottom:8px;z-index:2147483647;padding:5px 10px;border:1px solid #5b9dff;border-radius:5px;background:#181d27;color:#dde3ee;font:13px system-ui,sans-serif;cursor:pointer;opacity:.85';
  button.addEventListener('click', async () => {
    button.disabled = true;
    button.textContent = 'Reading…';
    try {
      const { data, skipped, count } = await read();
      GM_setClipboard(JSON.stringify(data), 'text');
      alert(`Copied ${count} holdings. In Chart and Trade choose "Import…" and press Ctrl+V.${skipped.length ? `\n\nPlease check:\n${skipped.join('\n')}` : ''}`);
    } catch (e) {
      alert(`The portfolio could not be copied: ${e.message}`);
    }
    button.disabled = false;
    button.textContent = 'Copy Degiro watchlist';
  });
  document.body.append(button);
})();
