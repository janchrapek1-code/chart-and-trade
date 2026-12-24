// ==UserScript==
// @name         Chart and Trade: one TradingView tab
// @namespace    chart-and-trade
// @version      1.0
// @description  When Chart and Trade opens a TradingView chart, close the chart tab it opened before.
// @match        https://*.tradingview.com/chart/*
// @run-at       document-start
// @noframes
// @grant        window.close
// ==/UserScript==

(() => {
  // The app adds this to its links. Charts opened in any other way are never touched.
  const MARK = '#etoro-trading';
  const KEY = 'etoro-trading-tab';

  // sessionStorage belongs to one tab, so the tab stays recognised after a reload or when the address changes
  const isNew = location.hash === MARK && !sessionStorage.getItem(KEY);
  if (isNew) sessionStorage.setItem(KEY, '1');
  if (!sessionStorage.getItem(KEY)) return;

  // Ask the page the question the browser asks before leaving it: is there anything unsaved?
  const hasUnsavedChanges = () => {
    const e = document.createEvent('BeforeUnloadEvent');
    e.initEvent('beforeunload', false, true);
    window.dispatchEvent(e);
    return e.defaultPrevented || !!e.returnValue;
  };

  const channel = new BroadcastChannel(KEY);
  channel.onmessage = () => { if (!hasUnsavedChanges()) window.close(); };
  // A channel doesn't deliver a tab's own messages back to it, so only the older tabs react
  if (isNew) channel.postMessage('opened');
})();
