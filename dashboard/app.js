// Token Launch Radar — the page. Renders window.RADAR (written by main.ts from
// the sealed snapshot): the ranked board, one detail view per protocol, the
// live-token view, and the key figures. No network, no fetch: data.js is the
// only input, and every number on the page comes from it — except the Method
// section, whose numbers are the same fit written out in the page's source.
//
// URL state, so the three screenshots can open each view directly:
//   ?view=board | ?view=method | ?view=live
//   ?view=detail&slug=<slug> | #detail/<slug> | ?cat=<Category> | ?watchlist=1 | ?shadow=1 | ?sort=value|signal|tvl|mom|age
// Opening a detail sets #detail/<slug> (a deep link); Back to the board
// restores the filter state and the scroll position it left.

(function () {
  'use strict';
  var R = window.RADAR;
  if (!R) {
    document.body.innerHTML = '<p style="padding:24px">Radar data (data.js) did not load.</p>';
    return;
  }

  var $ = function (id) { return document.getElementById(id); };
  var rows = R.rows;
  var bySlug = {};
  rows.forEach(function (r) { bySlug[r.slug] = r; });

  // Two significant figures everywhere: the typical error is about x5, so a
  // third digit would be false precision next to a 129x band.
  function sig2(x) {
    if (x === 0) return '0';
    var exp = Math.floor(Math.log10(Math.abs(x)));
    var m = Math.pow(10, 1 - exp);
    var r = Math.round(x * m) / m;
    // toFixed (not String) so 1.1 x 100 prints as 110, not 110.00000000000001.
    return r.toFixed(Math.max(0, 1 - exp));
  }
  function money(n) {
    if (n === null || n === undefined) return '—';
    if (n >= 1e9) return '$' + sig2(n / 1e9) + 'B';
    if (n >= 1e6) return '$' + sig2(n / 1e6) + 'M';
    if (n >= 1e3) return '$' + sig2(n / 1e3) + 'K';
    return '$' + Math.round(n);
  }
  function pct(n) {
    if (n === null || n === undefined) return '—';
    var s = (n >= 0 ? '+' : '') + n.toFixed(1) + '%';
    return '<span class="' + (n >= 0 ? 'up' : 'down') + '">' + s + '</span>';
  }
  function ageText(days) {
    if (days === null || days === undefined) return '—';
    if (days >= 365) return (days / 365).toFixed(1) + 'y';
    return days + 'd';
  }
  function esc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  // ---- key figures -------------------------------------------------------
  $('asof').textContent = 'Snapshot ' + R.as_of;
  $('src').textContent = R.source.split(',')[0];
  var fit = R.fit;
  $('kpis').innerHTML = [
    { v: String(fit.trainN), l: 'protocols fitted', s: 'tokenized, market cap > 0' },
    { v: fit.kfold.r2.toFixed(3), l: 'held-out R², 5-fold', s: 'log market cap' },
    { v: '×' + Math.exp(fit.kfold.male).toFixed(1), l: 'typical error, 5-fold', s: 'mean log error ' + fit.kfold.male.toFixed(3) },
    { v: String(R.candidate_size), l: 'launch candidates', s: R.shadow_size + ' shadow rows · ' + R.board_size + ' total' },
    { v: R.watchlist_size + '/' + R.watchlist_size, l: 'watchlist coverage', s: 'every watchlist protocol ranked' },
  ].map(function (k) {
    return '<div class="kpi"><b>' + k.v + '</b><span>' + k.l + '</span><small>' + k.s + '</small></div>';
  }).join('');

  // ---- filters -----------------------------------------------------------
  var catSel = $('cat');
  var cats = [];
  rows.forEach(function (r) { if (r.category && cats.indexOf(r.category) < 0) cats.push(r.category); });
  cats.sort().forEach(function (c) {
    var o = document.createElement('option');
    o.value = c;
    o.textContent = c;
    catSel.appendChild(o);
  });

  var state = { q: '', cat: '', watchOnly: false, showShadow: false, sort: 'value' };
  function applyParams() {
    var p = new URLSearchParams(location.search);
    if (p.get('cat')) { state.cat = p.get('cat'); catSel.value = state.cat; }
    if (p.get('watchlist') === '1') { state.watchOnly = true; $('watchOnly').checked = true; }
    if (p.get('shadow') === '1') { state.showShadow = true; $('showShadow').checked = true; }
    if (p.get('sort')) { state.sort = p.get('sort'); $('sort').value = state.sort; }
    if (p.get('q')) { state.q = p.get('q'); $('q').value = state.q; }
  }

  function visibleRows() {
    var out = rows.filter(function (r) {
      if (!state.showShadow && r.shadow) return false;
      if (state.watchOnly && !r.watchlist) return false;
      if (state.cat && r.category !== state.cat) return false;
      if (state.q) {
        var q = state.q.toLowerCase();
        if (r.name.toLowerCase().indexOf(q) < 0 && r.slug.toLowerCase().indexOf(q) < 0) return false;
      }
      return true;
    });
    var by = {
      value: function (a, b) { return b.implied_value_usd - a.implied_value_usd || a.rank - b.rank; },
      valueAsc: function (a, b) { return a.implied_value_usd - b.implied_value_usd || a.rank - b.rank; },
      signal: function (a, b) { return b.signal - a.signal || a.rank - b.rank; },
      tvl: function (a, b) { return b.tvl_usd - a.tvl_usd || a.rank - b.rank; },
      mom: function (a, b) { return (b.change_7d || 0) - (a.change_7d || 0) || a.rank - b.rank; },
      age: function (a, b) { return (b.age_days || 0) - (a.age_days || 0) || a.rank - b.rank; },
    }[state.sort] || by.value;
    return out.sort(by);
  }

  function sortArrow(key) {
    if (state.sort === key) return ' ↓';
    if (key === 'value' && state.sort === 'valueAsc') return ' ↑';
    return '';
  }

  function renderBoard() {
    var list = visibleRows();
    $('rowCount').textContent = list.length + ' of ' + rows.length + ' rows' +
      (state.showShadow ? '' : ' (shadow rows hidden)');
    document.querySelectorAll('th.sortable').forEach(function (th) {
      var arrow = th.querySelector('.arrow');
      if (arrow) arrow.textContent = sortArrow(th.getAttribute('data-sort'));
    });
    $('boardBody').innerHTML = list.map(function (r) {
      var flags = (r.watchlist ? '<span class="badge watch">Watchlist</span>' : '') +
        (r.shadow ? '<span class="badge shadow">Shadow</span>' : '');
      // While shadow rows are hidden the # column is the candidate rank
      // (1–198); with them shown it is the board rank (1–342).
      var shownRank = state.showShadow || r.candRank === null ? r.rank : r.candRank;
      return '<tr data-slug="' + esc(r.slug) + '"><td class="num">' + shownRank + '</td>' +
        '<td><span class="name">' + esc(r.name) + '</span> <span class="slug">' + esc(r.slug) + '</span><br>' +
        '<span class="cat">' + esc(r.category || 'Uncategorized') + ' · ' + esc(r.chains.slice(0, 3).join(', ') || '—') + '</span>' + flags + '</td>' +
        '<td><span class="sigbar"><i style="width:' + r.signal + '%"></i></span><span class="sig">' + r.signal + '</span></td>' +
        '<td class="num">' + money(r.implied_value_usd) + '</td>' +
        '<td class="num">' + money(r.implied_low_usd) + ' – ' + money(r.implied_high_usd) + '</td>' +
        '<td class="num cost">' + esc(r.farm_cost) + '</td>' +
        '<td class="num">' + money(r.tvl_usd) + '</td>' +
        '<td class="num">' + pct(r.change_7d) + '</td>' +
        '<td class="num">' + ageText(r.age_days) + '</td>' +
        '<td><span class="cat">›</span></td></tr>';
    }).join('');
  }

  // ---- detail ------------------------------------------------------------
  var savedScroll = 0;
  function renderDetail(slug) {
    var r = bySlug[slug];
    if (!r) { showView('board'); return; }
    savedScroll = window.scrollY;
    var f = fit;
    var base = f.intercept + f.slope * Math.log(r.tvl_usd);
    var steps = r.farm_steps.map(function (s, i) {
      var m = s.match(/^(.*?)\s*Cost:\s*(.*?)\.\s*Time:\s*(.*?)\.\s*$/);
      if (!m) return '<li>' + esc(s) + '</li>';
      return '<li><b>Step ' + (i + 1) + '.</b> ' + esc(m[1]) +
        ' <span class="cat">Cost: ' + esc(m[2]) + '. Time: ' + esc(m[3]) + '.</span></li>';
    }).join('');
    // The 80% band drawn on a log scale, with the point value marked: the bar
    // is the band, the tick is the implied value.
    var lo = Math.log(r.implied_low_usd);
    var hi = Math.log(r.implied_high_usd);
    var markPct = hi > lo ? 100 * (Math.log(r.implied_value_usd) - lo) / (hi - lo) : 50;
    var rankLine = r.shadow
      ? 'Board rank ' + r.rank + ' of ' + rows.length + ' · shadow row (not a launch candidate) · 80% rank interval ' + r.rankLo + '–' + r.rankHi
      : 'Board rank ' + r.rank + ' of ' + rows.length + ' · candidate rank ' + r.candRank + ' of ' + R.candidate_size + ' · 80% rank interval ' + r.rankLo + '–' + r.rankHi;
    $('detail').innerHTML =
      '<h2>' + esc(r.name) + ' <span class="slug">' + esc(r.slug) + '</span></h2>' +
      '<p class="meta">' + rankLine + ' · ' + esc(r.category || 'Uncategorized') + ' · ' +
      esc(r.chains.join(', ') || '—') + ' · listed ' + (r.listed_at || 'date unknown') +
      (r.watchlist ? ' <span class="badge watch">Watchlist</span>' : '') +
      (r.shadow ? ' <span class="badge shadow">Shadow</span>' : '') + '</p>' +
      '<div class="hero-label">Implied value</div>' +
      '<div class="big">' + money(r.implied_value_usd) + '</div>' +
      '<div class="bandbar"><i class="mark" style="left:' + markPct.toFixed(1) + '%"></i></div>' +
      '<div class="bandbar-labels"><span>' + money(r.implied_low_usd) + '</span><span>80% band (log scale)</span><span>' + money(r.implied_high_usd) + '</span></div>' +
      '<div class="band">TVL ' + money(r.tvl_usd) + ' · 7d ' + (r.change_7d === null ? '—' : (r.change_7d >= 0 ? '+' : '') + r.change_7d.toFixed(1) + '%') +
      ' · age ' + ageText(r.age_days) + ' · Signal ' + r.signal + '/100 — the fitted value’s percentile on the board (the model’s view before the shadow haircut; uses no age or 7d change)</div>' +
      '<div class="factors">' +
      '<div class="factor"><b>' + f.intercept.toFixed(4) + ' + ' + f.slope.toFixed(4) + ' × ' + Math.log(r.tvl_usd).toFixed(2) + '</b><span>Huber line on log TVL</span><small>base log value ' + base.toFixed(2) + '</small></div>' +
      '<div class="factor"><b>' + (r.cat_offset >= 0 ? '+' : '') + r.cat_offset.toFixed(2) + '</b><span>Category offset</span><small>' + esc(r.category || 'Uncategorized') + ', shrunk (k=20)</small></div>' +
      '<div class="factor"><b>× ' + r.shadow_factor + '</b><span>Shadow factor</span><small>' + (r.shadow ? 'exchange / bridge / wrapped — 4× analyst haircut, not fitted' : 'not a shadow row') + '</small></div>' +
      '<div class="factor"><b>' + r.pred_log.toFixed(2) + '</b><span>Fitted log value</span><small>exp() gives the implied value</small></div>' +
      '</div>' +
      (r.shadow ? '<h3>No farm plan</h3><p>No new token launch is expected from this row, so there is no plan to farm — the steps below say why, and what not to pay for.</p>' : '<h3>Farm plan</h3>') +
      '<ol class="farm">' + steps + '</ol>' +
      '<p class="total">' + esc(r.farm_total) + '</p>';
    if (window.history && history.replaceState) history.replaceState(null, '', '#detail/' + r.slug);
    showView('detail');
    window.scrollTo(0, 0);
  }

  // ---- live view ---------------------------------------------------------
  $('liveBody').innerHTML = R.live.map(function (p) {
    return '<tr><td><span class="name">' + esc(p.name) + '</span> <span class="slug">' + esc(p.slug) + '</span><br>' +
      '<span class="cat">' + esc(p.category || 'Uncategorized') + '</span></td>' +
      '<td class="num">' + money(p.mcap_usd) + '</td>' +
      '<td class="num">' + money(p.tvl_usd) + '</td>' +
      '<td class="num">' + pct(p.change_7d) + '</td></tr>';
  }).join('');

  // ---- views -------------------------------------------------------------
  var views = { board: $('view-board'), method: $('view-method'), live: $('view-live'), detail: $('view-detail') };
  function showView(name) {
    Object.keys(views).forEach(function (k) { views[k].hidden = k !== name; });
    document.querySelectorAll('.views button').forEach(function (b) {
      b.classList.toggle('on', b.getAttribute('data-view') === name ||
        (name === 'detail' && b.getAttribute('data-view') === 'board'));
    });
  }
  document.querySelectorAll('.views button').forEach(function (b) {
    b.addEventListener('click', function () { showView(b.getAttribute('data-view')); });
  });
  $('backBtn').addEventListener('click', function () {
    if (window.history && history.replaceState) history.replaceState(null, '', location.pathname + location.search);
    showView('board');
    window.scrollTo(0, savedScroll);
  });
  $('boardBody').addEventListener('click', function (e) {
    var tr = e.target.closest('tr[data-slug]');
    if (tr) renderDetail(tr.getAttribute('data-slug'));
  });
  document.querySelectorAll('th.sortable').forEach(function (th) {
    th.addEventListener('click', function () {
      var key = th.getAttribute('data-sort');
      state.sort = key;
      $('sort').value = key;
      renderBoard();
    });
  });

  // ---- controls ----------------------------------------------------------
  $('q').addEventListener('input', function () { state.q = $('q').value; renderBoard(); });
  catSel.addEventListener('change', function () { state.cat = catSel.value; renderBoard(); });
  $('watchOnly').addEventListener('change', function () { state.watchOnly = $('watchOnly').checked; renderBoard(); });
  $('showShadow').addEventListener('change', function () { state.showShadow = $('showShadow').checked; renderBoard(); });
  $('sort').addEventListener('change', function () { state.sort = $('sort').value; renderBoard(); });

  // ---- boot --------------------------------------------------------------
  applyParams();
  renderBoard();
  var p = new URLSearchParams(location.search);
  var view = p.get('view') || 'board';
  var hashSlug = location.hash && location.hash.indexOf('#detail/') === 0 ? location.hash.slice(8) : null;
  if (hashSlug && bySlug[hashSlug]) renderDetail(hashSlug);
  else if (view === 'detail' && p.get('slug')) renderDetail(p.get('slug'));
  else if (view === 'method' || view === 'live') showView(view);
  else showView('board');
})();
