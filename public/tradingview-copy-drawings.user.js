// ==UserScript==
// @name         Chart and Trade: copy TradingView drawings, notes and watchlists
// @namespace    chart-and-trade
// @version      1.2
// @description  Adds "Copy drawings", "Copy notes" and "Copy watchlists" buttons to TradingView charts. Paste the result into Chart and Trade. Only reads; changes nothing on TradingView.
// @match        https://*.tradingview.com/chart/*
// @run-at       document-idle
// @noframes
// @grant        unsafeWindow
// ==/UserScript==

(() => {
  // TradingView has no official way to do this. These are internals of its page and may change at any time.
  const read = (page) => {
    const chart = page.TradingViewApi.activeChart();
    const plain = (v) => JSON.parse(page.JSON.stringify(v));
    const info = chart.symbolExt();
    const drawings = [];
    const skipped = [];
    const shapes = plain(chart.getAllShapes());
    for (const { id, name } of shapes) {
      try {
        const api = chart.getShapeById(id);
        const source = api._source;
        const owner = source.ownerSource();
        if (!source.isActualSymbol()) { skipped.push({ name, reason: 'belongs to another symbol' }); continue; }
        if (!owner || owner.id() !== source._model.mainSeries().id()) { skipped.push({ name, reason: 'not drawn on the price' }); continue; }
        const { state, pattern, scale } = plain(source.state());
        const shown = plain(source.points());
        // offset = bars after the last one that existed when it was drawn; TradingView knows which time that will be
        const points = plain(source.normalizedPoints()).map((p, i) => ({
          time: p.time_t, offset: p.offset, interval: p.interval, price: p.price, ...(shown[i]?.time ? { shown: shown[i].time } : {}),
        }));
        const visibility = {};
        const iv = source.properties().childs().intervalsVisibilities;
        for (const unit of ['minutes', 'hours', 'days', 'weeks', 'months']) {
          for (const k of [unit, `${unit}From`, `${unit}To`]) {
            const v = iv[k];
            visibility[k] = v && typeof v === 'object' ? v.value() : v;
          }
        }
        let bars;
        if (pattern && pattern.length) {
          // The copied bars are stretched on the screen, so convert them there; this also holds for a logarithmic axis
          const [axis, first] = [source.priceScale(), owner.firstValue()];
          const y = (price) => axis.priceToCoordinate(price, first);
          const [start, base, end] = [y(points[0].price), y(source.firstPatternPrice()), y(source.lastPatternPrice())];
          const factor = Math.abs(end - base) > 0.001 ? (y(points[1].price) - start) / (end - base) : scale;
          bars = pattern.map((row) => row.slice(1, 5).map((price) => axis.coordinateToPrice(start + factor * (y(price) - base), first)));
        }
        drawings.push({ key: source.linkKey().value() || id, name, points, props: state, visibility, ...(bars ? { bars } : {}) });
      } catch (e) {
        skipped.push({ name, reason: `could not be read (${e.message})` });
      }
    }
    return { format: 'etoro-trading-drawings-1', symbol: info.pro_name || info.full_name, type: info.type, drawings, skipped };
  };

  const readNotes = async () => {
    const answer = await fetch(`${location.origin}/textnotes/getall/`, { credentials: 'include' });
    if (!answer.ok) throw new Error(`TradingView answered ${answer.status}`);
    const notes = (await answer.json()).map((n) => ({
      id: n.id, symbol: n.symbol_full || n.symbol || null, title: n.title, text: n.description, created: n.created, modified: n.modified,
    }));
    return { format: 'etoro-trading-notes-1', notes };
  };

  const readWatchlists = async () => {
    const answer = await fetch(`${location.origin}/api/v1/symbols_list/all/`, { credentials: 'include' });
    if (!answer.ok) throw new Error(`TradingView answered ${answer.status}`);
    const lists = (await answer.json()).map((l) => ({ key: String(l.id ?? l.color), type: l.type, name: l.name, color: l.color, symbols: l.symbols }));
    return { format: 'etoro-trading-watchlists-1', lists };
  };

  const page = typeof unsafeWindow === 'undefined' ? window : unsafeWindow;
  const bar = document.createElement('div');
  bar.style.cssText = 'position:fixed;left:64px;bottom:48px;z-index:100;display:flex;gap:6px';

  const addButton = (label, title, get) => {
    const button = document.createElement('button');
    button.textContent = label;
    button.title = title;
    button.style.cssText = 'padding:5px 10px;border:1px solid #5b9dff;border-radius:5px;background:#181d27;color:#dde3ee;font:13px system-ui,sans-serif;cursor:pointer;opacity:.85';
    let timer;
    let ready = null; // read, but the browser refused to copy because the click was too long ago
    const say = (text) => {
      button.textContent = text;
      clearTimeout(timer);
      timer = setTimeout(() => { button.textContent = label; ready = null; }, 8000);
    };
    button.onclick = async () => {
      if (!ready) {
        try {
          ready = await get();
        } catch (e) {
          console.error('chart-and-trade:', e);
          say('Could not be read. The page may still be loading, or TradingView has changed.');
          return;
        }
      }
      try {
        if (ready.data) await navigator.clipboard.writeText(JSON.stringify(ready.data));
        const { text } = ready;
        ready = null;
        say(text);
      } catch {
        say('Ready: click again to copy');
      }
    };
    bar.append(button);
  };

  addButton('Copy drawings', 'Copy the drawings on this chart, to paste into Chart and Trade', async () => {
    const data = read(page);
    const n = data.drawings.length;
    return n || data.skipped.length ? { data, text: `Copied ${n} drawing${n === 1 ? '' : 's'} of ${data.symbol}` } : { text: 'No drawings on this chart' };
  });
  addButton('Copy notes', 'Copy your notes on all tickers, to paste into Chart and Trade', async () => {
    const data = await readNotes();
    const n = data.notes.length;
    return n ? { data, text: `Copied ${n} note${n === 1 ? '' : 's'}` } : { text: 'You have no notes' };
  });
  addButton('Copy watchlists', 'Copy all your watchlists and flags, to paste into Chart and Trade', async () => {
    const data = await readWatchlists();
    const n = data.lists.filter((l) => l.type !== 'colored').length;
    return data.lists.length ? { data, text: `Copied ${n} watchlist${n === 1 ? '' : 's'}` } : { text: 'You have no watchlists' };
  });
  document.body.append(bar);
})();
