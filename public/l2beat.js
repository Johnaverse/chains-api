// ═════════════════════════════════════════════════════════════════════════
// L2BEAT data beyond the headline figures, from the API's own copy of it (the API collects it
// on a schedule; nothing here makes it ask L2BEAT): /scaling/history, /scaling/:id/history,
// /tokens and /contracts, /interop/* and /reviews/*.
//
// On a network's profile: the risks and the reasoning behind them, value secured and
// transactions over time, the tokens and contracts, and the transfers in and out of the chain.
// On the overview: the same history for all layer 2s and 3s, transfers per chain and per
// bridge, and the DeFi and CROPS reviews.
//
// Loaded after profile.js and built from the helpers of app.js and profile.js. Every part is
// hidden until it has something to show, so an API without these routes, or one that has not
// collected the data yet, leaves no empty cards.
// All text from L2BEAT is set as text, never as markup.
// ═════════════════════════════════════════════════════════════════════════
// The API collects this data on a schedule and starts empty: what is not there yet (503) is
// looked for again after these waits, then left until the next visit.
const L2B_RETRY_MS = [15000, 45000, 120000];
// Transfers and totals are collected hourly: a visit this long after the last look reads again.
const L2B_REFRESH_MS = 10 * 60 * 1000;
const L2B_RANGES = [['30d', '30 days'], ['90d', '90 days'], ['1y', '1 year'], ['max', 'All']];
const L2B_SENTIMENT = {
    good: ['is-good', 'good'], warning: ['is-warning', 'warning'], bad: ['is-bad', 'bad'],
    neutral: ['', 'neutral'], UnderReview: ['', 'under review']
};
const L2B_CROPS = [['censorshipResistance', 'Censorship'], ['openSource', 'Open source'], ['privacy', 'Privacy'], ['security', 'Security']];
const L2B_SOURCES = { native: 'Minted here', canonical: 'Canonical bridge', external: 'Other bridges' };
const L2B_ASSETS = { stablecoins: 'Stablecoins', eth: 'ETH', btc: 'Bitcoin', publicRwa: 'Real-world assets', restrictedRwa: 'Restricted real-world assets', other: 'Other tokens' };

function l2bMark(sentiment) {
    const [cls, label] = L2B_SENTIMENT[sentiment] || ['', String(sentiment || 'unknown')];
    return el('span', { class: `l2b-mark ${cls}`.trim(), text: label });
}
function l2bCredit(url) {
    return el('p', { class: 'l2b-credit' }, ['Data: ', extLink(url || 'https://ethbeat.org', 'L2BEAT')]);
}
function l2bChange(v) {
    if (!Number.isFinite(v)) return null;
    const pct = v * 100;
    return `${pct > 0 ? '+' : ''}${pct.toFixed(Math.abs(pct) < 10 ? 1 : 0)}%`;
}
// A token amount: whole above a thousand, and never a holding below one shown as nothing.
function l2bAmount(v) {
    if (!Number.isFinite(v)) return '—';
    const size = Math.abs(v);
    if (size >= 1000) return Math.round(v).toLocaleString('en-US');
    return v.toLocaleString('en-US', size >= 1 ? { maximumFractionDigits: 2 } : { maximumSignificantDigits: 3 });
}
function l2bSeconds(s) {
    if (!Number.isFinite(s)) return '—';
    if (s < 90) return `${Math.round(s)} s`;
    if (s < 5400) return `${Math.round(s / 60)} min`;
    return s < 172800 ? `${(s / 3600).toFixed(1)} h` : `${(s / 86400).toFixed(1)} days`;
}
// `cell` of a column gives a string or a node.
function l2bTable(columns, items, caption) {
    return el('div', { class: 'l2b-scroll' }, [el('table', { class: 'l2b-table' }, [
        el('caption', { class: 'sr-only', text: caption }),
        el('thead', {}, [el('tr', {}, columns.map(c => el('th', { scope: 'col', class: c.num ? 'num' : null, text: c.label })))]),
        el('tbody', {}, items.map(item => el('tr', {}, columns.map(c => el('td', { class: c.num ? 'num' : null }, [c.cell(item) ?? '—'])))))
    ])]);
}
// The first rows of a table, and a button for all of them.
function l2bMoreTable(columns, items, caption, shown = 8) {
    const box = el('div');
    const draw = all => {
        clear(box);
        box.appendChild(l2bTable(columns, all ? items : items.slice(0, shown), caption));
        if (items.length > shown) box.appendChild(el('button', {
            class: 'btn r-more', type: 'button', 'aria-expanded': String(all),
            text: all ? 'Show less' : `Show all ${fmtNum(items.length)}`, onclick: () => draw(!all)
        }));
    };
    draw(false);
    return box;
}
// One choice out of a few, as the dashboard's chips. The buttons are made once and then only
// updated, so the one just pressed stays where the keyboard focus is.
function l2bChoice(host, options, current, onPick) {
    if (host.childElementCount !== options.length) {
        clear(host);
        for (const [, label] of options) host.appendChild(el('button', { class: 'chip', type: 'button', text: label }));
    }
    [...host.children].forEach((button, i) => {
        const [key] = options[i];
        button.setAttribute('aria-pressed', String(key === current));
        button.onclick = () => { if (key !== current) onPick(key); };
    });
}
// A titled chart with its table button; `draw(host)` returns what Viz returns.
function l2bChart(title, draw) {
    const actions = el('span', { class: 'card-actions' });
    const host = el('div');
    const box = el('div', {}, [el('div', { class: 'l2b-sub' }, [el('span', { text: title }), actions]), host]);
    return {
        box,
        // After the box is in the page: a chart is laid out against its width.
        paint() {
            clear(actions);
            const res = draw(host);
            if (!res?.table) return;
            host.appendChild(res.table);
            Viz.attachTableToggle(host, res.table, actions);
        }
    };
}

// Value secured and transactions of one network (`path` = /scaling/<id>/history) or of all of
// them (/scaling/history): one point per day. Resolves to the charts there is data for: the
// series, then how the value splits now.
async function l2bHistory(path, range) {
    const d = await profileFetch(`${path}?range=${range}`).catch(() => null);
    const value = d?.valueSecured, act = d?.activity;
    const series = (times, values) => times.map((t, i) => ({ t: t * 1000, value: values[i] })).filter(p => Number.isFinite(p.value));
    const charts = [], split = [];
    if (value?.count) {
        charts.push(l2bChart('Value secured', host => Viz.lineChart(host, {
            points: series(value.timestamps, value.totalUsd),
            valueFmt: fmtUsd, axisFmt: Viz.fmtAxisUsd, unit: 'Value secured (USD)', tableCaption: 'Value secured over time'
        })));
    }
    if (act?.count) {
        charts.push(l2bChart('Transactions per day', host => Viz.lineChart(host, {
            points: series(act.timestamps, act.transactions),
            valueFmt: fmtNum, unit: 'Transactions', tableCaption: 'Transactions per day'
        })));
        // Only where user operations tell something else than transactions.
        if (act.userOperations.some((u, i) => u > act.transactions[i] * 1.01)) {
            charts.push(l2bChart('User operations per day', host => Viz.lineChart(host, {
                points: series(act.timestamps, act.userOperations),
                valueFmt: fmtNum, unit: 'User operations', tableCaption: 'User operations per day'
            })));
        }
    }
    if (value?.count) {
        const bars = (title, names, columns) => l2bChart(title, host => Viz.barChart(host, {
            data: Object.entries(columns || {}).map(([k, v]) => [k, v.at(-1)]).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]).map(([k, v]) => ({ label: names[k] || k, value: v })),
            valueFmt: fmtUsd, axisFmt: Viz.fmtAxisUsd, unit: 'Value secured (USD)', tableCaption: title
        }));
        split.push(bars('How the value got there', L2B_SOURCES, value.bySource), bars('What the value is', L2B_ASSETS, value.byAsset));
    }
    return [charts, split].filter(group => group.length);
}

// The charts with a period choice above them; a newer choice drops the answer to an older one.
// `load(range)` resolves to whether there is something to show; without a range it reads the
// period the reader chose last again. With `keep`, charts already drawn stay when the new read
// brings nothing (a refresh, not a choice of the reader).
function l2bHistoryPanel({ path, card, chips, host, live = () => true }) {
    let turn = 0;
    let range = '30d';
    const load = async (next = range, { keep = false } = {}) => {
        range = next;
        const mine = ++turn;
        l2bChoice(chips, L2B_RANGES, range, load);
        host.setAttribute('aria-busy', 'true');
        const groups = await l2bHistory(path, range);
        if (mine !== turn || !live()) return true;
        host.removeAttribute('aria-busy');
        if (!groups.length) {
            if (!host.childElementCount) return false;
            if (keep) return true;
            clear(host);
            host.appendChild(emptyNote('Not available right now. Try again in a few minutes.'));
            return true;
        }
        clear(host);
        card.classList.remove('hidden');
        for (const group of groups) host.appendChild(el('div', { class: 'l2b-charts' }, group.map(c => c.box)));
        for (const c of groups.flat()) c.paint();
        host.appendChild(l2bCredit());
        return true;
    };
    return load;
}

// Run `look()` (resolves to "shown"), and again after each wait until it has shown or the waits are used up.
function l2bUntilShown(look, live = () => true, attempt = 0) {
    return Promise.resolve(look()).then(shown => {
        const wait = shown ? null : L2B_RETRY_MS[attempt];
        if (wait && live()) setTimeout(() => { if (live()) l2bUntilShown(look, live, attempt + 1); }, wait);
        return shown;
    });
}

// ── profile ──────────────────────────────────────────────────────────────
function l2beatProfileCards() {
    const cards = {
        risks: profileCard('Risk assessment', { wide: true, meta: 'L2BEAT' }),
        history: profileCard('Value secured and activity', { wide: true }),
        tokens: profileCard('Tokens behind the value secured', { wide: true }),
        transfers: profileCard('Transfers to and from other chains', { wide: true, meta: 'last 24 hours' }),
        contracts: profileCard('Contracts', { wide: true, meta: 'L2BEAT' })
    };
    for (const card of Object.values(cards)) card.classList.add('hidden');
    return cards;
}

function fillL2BeatProfile(cards, chainId, { live }) {
    // Resolves to false only for "not collected yet": that is worth another look, a 404 is not.
    const read = (path, card, render) => profileFetch(path).then(d => {
        if (!live()) return true;
        const body = render(d);
        if (!body) return true;
        cardBody(card).append(...[].concat(body));
        card.classList.remove('hidden');
        return true;
    }).catch(err => err?.status !== 503);
    const fill = (path, card, render) => l2bUntilShown(() => read(path, card, render), live);

    fill('/interop/chains', cards.transfers, d => {
        const c = d.chains.find(x => x.chainId === chainId);
        return c ? l2bTransfersOf(c) : null;
    });
    // The rest is asked for only where L2BEAT lists the network; when that list itself did not
    // load, the API is left to say so (404), so one failure does not take these cards with it.
    if (state.l2beatProjects.length && !state.l2beat.has(chainId)) return;
    const base = `/scaling/${chainId}`;
    fill(base, cards.risks, d => l2bRisks(d.l2Beat || {}));
    fill(`${base}/tokens`, cards.tokens, d => l2bTokens(d, cards.tokens));
    fill(`${base}/contracts`, cards.contracts, d => {
        if (!d.count) return null;
        setCardMeta(cards.contracts, `${fmtNum(d.count)} · L2BEAT`);
        return [l2bMoreTable([
            { label: 'Name', cell: c => c.name },
            { label: 'Chain', cell: c => c.chain },
            { label: 'Address', cell: c => el('span', { class: 'mono', text: c.address }) }
        ], d.contracts, 'Contracts of the project'), l2bCredit(d.project.url)];
    });

    const chips = el('div', { class: 'chip-row', role: 'group', 'aria-label': 'Period' });
    cards.history.querySelector('.card-head').appendChild(el('div', { class: 'card-actions' }, [chips]));
    const host = cardBody(cards.history);
    const load = l2bHistoryPanel({ path: `${base}/history`, card: cards.history, chips, host, live });
    l2bUntilShown(() => load(), live);
}

function l2bRisks(p) {
    if (!p.risks?.length) return null;
    const detail = (label, r) => (r ? el('div', { class: 'l2b-risk-text' }, [`${label}: ${r.value} `, l2bMark(r.sentiment), r.description ? ` ${r.description}` : null]) : null);
    const rows = p.risks.map(r => el('div', { class: 'l2b-risk' }, [
        el('span', { class: 'l2b-risk-name', text: r.name }),
        el('span', { class: 'l2b-risk-head' }, [el('span', { class: 'l2b-risk-value', text: r.value || '—' }), l2bMark(r.sentiment)]),
        r.description ? el('div', { class: 'l2b-risk-text', text: r.description }) : null,
        detail('Warning', r.warning),
        detail('Ordinary upgrades', r.regular)
    ]));
    return [
        p.isUnderReview ? el('p', { class: 'dim', text: 'L2BEAT is reviewing this network again, so its stage and risks may be out of date.' }) : null,
        el('div', {}, rows),
        l2bCredit(p.url)
    ].filter(Boolean);
}

function l2bTokens(d, card) {
    if (!d.count) return null;
    setCardMeta(card, `${fmtNum(d.count)} tokens`);
    const total = d.tokens.reduce((sum, t) => sum + (t.valueUsd || 0), 0);
    const columns = [
        // The name beside the symbol, in the text: a tooltip is out of reach of a keyboard or a screen reader.
        { label: 'Token', cell: t => (t.name && t.name !== t.symbol ? el('span', {}, [t.symbol, el('span', { class: 'dim', text: ` ${t.name}` })]) : t.symbol) },
        { label: 'Value', num: true, cell: t => fmtUsd(t.valueUsd) },
        { label: 'Share', num: true, cell: t => (total ? Viz.fmtPct(((t.valueUsd || 0) / total) * 100) : '—') },
        { label: 'Amount', num: true, cell: t => l2bAmount(t.amount) },
        { label: 'How it got there', cell: t => [L2B_SOURCES[t.source] || t.source, (t.bridges || []).join(', ')].filter(Boolean).join(' · ') },
        { label: 'Note', cell: t => [t.isGasToken && 'gas token', t.isAssociated && "the project's own", t.warning].filter(Boolean).join(' · ') || '' }
    ];
    return [l2bMoreTable(columns, d.tokens, 'Tokens behind the value secured'), l2bCredit(d.project.url)];
}

function l2bTransfersOf(c) {
    const facts = [['Moved', fmtUsd(c.volumeUsd)], ['In', fmtUsd(c.inflowsUsd)], ['Out', fmtUsd(c.outflowsUsd)],
        ['Transfers', fmtNum(c.transfers)], ['Average time', l2bSeconds(c.avgTransferSeconds)]];
    return [
        el('div', {}, facts.map(([label, value]) => detailRow(label, el('span', { text: value })))),
        l2bMoreTable([
            { label: 'Bridge', cell: p => p.name },
            { label: 'Volume', num: true, cell: p => fmtUsd(p.volumeUsd) },
            { label: 'Transfers', num: true, cell: p => fmtNum(p.transfers) }
        ], c.bridges || [], 'Bridges used'),
        l2bCredit('https://ethbeat.org/interop/summary')
    ];
}

// ── overview ─────────────────────────────────────────────────────────────
const l2bOverview = { started: false, width: 0, load: null, interop: 'chains', loadedAt: 0, timer: null, interopKey: '', reviewKeys: {} };

function renderL2BeatOverview({ force = false } = {}) {
    const width = byId('view-overview')?.clientWidth || 0;
    if (l2bOverview.started) {
        if (!l2bOverview.load) return;
        if (Date.now() - l2bOverview.loadedAt > L2B_REFRESH_MS) {
            l2bOverview.width = width;
            loadL2BeatOverview({ keep: true });
        } else if (force && width !== l2bOverview.width) {
            // A chart is laid out against its width.
            l2bOverview.width = width;
            l2bOverview.load({ keep: true });
        }
        return;
    }
    const anchor = byId('chartConcentration');
    if (!anchor || !byId('l2bHistoryCard')) return;
    l2bOverview.started = true;
    l2bOverview.width = width;
    // The cards are hidden and have no place on the page yet, so the one above them says when.
    renderWhenVisible(anchor.closest('.card'), () => {
        const load = l2bHistoryPanel({ path: '/scaling/history', card: byId('l2bHistoryCard'), chips: byId('l2bHistoryRange'), host: byId('l2bHistory') });
        // The period stays the panel's: a redraw or a refresh reads the one the reader chose.
        l2bOverview.load = options => load(undefined, options);
        loadL2BeatOverview();
    });
}

// All three parts, and again after a wait for those the API has not collected yet.
async function loadL2BeatOverview({ keep = false, attempt = 0 } = {}) {
    clearTimeout(l2bOverview.timer);
    l2bOverview.loadedAt = Date.now();
    const shown = await Promise.all([l2bOverview.load({ keep }), renderL2BeatInterop(), renderL2BeatReviews()]);
    const wait = shown.every(Boolean) ? null : L2B_RETRY_MS[attempt];
    if (wait) l2bOverview.timer = setTimeout(() => loadL2BeatOverview({ keep: true, attempt: attempt + 1 }), wait);
}

async function renderL2BeatInterop() {
    const view = l2bOverview.interop;
    const host = byId('l2bInterop');
    const choice = () => l2bChoice(byId('l2bInteropView'), [['chains', 'By chain'], ['bridges', 'By bridge']], view, key => { l2bOverview.interop = key; renderL2BeatInterop(); });
    // Before the read: when it fails, the way back to the other grouping must still work.
    choice();
    const d = await profileFetch(`/interop/${view}`).catch(() => null);
    if (view !== l2bOverview.interop) return true;
    const items = d?.[view];
    if (!items?.length) {
        // What is shown of this grouping stays when a later read brings nothing.
        if (l2bOverview.interopKey.startsWith(`${view}|`)) return true;
        if (host.childElementCount) {
            l2bOverview.interopKey = '';
            clear(host);
            host.appendChild(emptyNote('Not available right now. Try again in a few minutes.'));
        }
        return false;
    }
    const key = `${view}|${d.collectedAt}`;
    if (key === l2bOverview.interopKey) return true;
    l2bOverview.interopKey = key;
    const top = list => (list || []).slice(0, 3).map(x => x.name).join(', ');
    const usd = (label, key) => ({ label, num: true, cell: x => fmtUsd(x[key]) });
    const columns = view === 'chains' ? [
        { label: 'Chain', cell: c => (c.chainId != null && state.byId.has(c.chainId) ? profileLink(c.chainId, c.name, 'l2b-link') : c.name) },
        usd('Moved', 'volumeUsd'), usd('In', 'inflowsUsd'), usd('Out', 'outflowsUsd'),
        { label: 'Transfers', num: true, cell: c => fmtNum(c.transfers) },
        { label: 'Average time', num: true, cell: c => l2bSeconds(c.avgTransferSeconds) },
        { label: 'Main bridges', cell: c => top(c.bridges) }
    ] : [
        { label: 'Bridge', cell: b => b.name },
        usd('Moved', 'volumeUsd'),
        { label: 'Transfers', num: true, cell: b => fmtNum(b.transfers) },
        { label: 'Average time', num: true, cell: b => l2bTransferTime(b) },
        { label: 'Main chains', cell: b => top(b.chains) }
    ];
    clear(host);
    host.append(l2bMoreTable(columns, items, 'Transfers between chains in the last 24 hours', 10), l2bCredit('https://ethbeat.org/interop/summary'));
    byId('l2bInteropCard').classList.remove('hidden');
    return true;
}
// One duration for a bridge, or one per direction; either can be unknown.
function l2bTransferTime(b) {
    const directions = b?.avgTransferSecondsByDirection;
    if (Array.isArray(directions)) return directions.map(d => `${d.direction ? `${d.direction} ` : ''}${l2bSeconds(d.seconds)}`).join(' / ');
    return l2bSeconds(b?.avgTransferSeconds);
}

async function renderL2BeatReviews() {
    const [defi, crops] = await Promise.all([profileFetch('/reviews/defi').catch(() => null), profileFetch('/reviews/crops').catch(() => null)]);
    if (!defi && !crops) return false;
    byId('l2bReviews').classList.remove('hidden');
    const review = (name, marks, body) => el('details', { class: 'l2b-review' }, [
        el('summary', {}, [el('span', { class: 'l2b-review-name', text: name }), el('span', { class: 'l2b-review-marks' }, marks)]), ...body
    ]);
    // Each list on its own: one whose read failed keeps what it shows, and one is drawn again only
    // when it is newer, so a review somebody has open is not closed under them.
    const fill = (id, meta, d, rowOf, url) => {
        const host = byId(id);
        if (!d) {
            if (!host.childElementCount) host.appendChild(emptyNote('Not available right now.'));
            return;
        }
        if (l2bOverview.reviewKeys[id] === d.collectedAt) return;
        l2bOverview.reviewKeys[id] = d.collectedAt;
        const rows = (d.projects || []).map(rowOf);
        clear(host);
        host.append(...(rows.length ? [moreList(rows, { shown: 6 })] : [emptyNote('L2BEAT lists none.')]), l2bCredit(url));
        byId(meta).textContent = d.count ? fmtNum(d.count) : '';
    };
    fill('l2bDefi', 'l2bDefiMeta', defi, p => {
        const tally = {};
        for (const r of p.risks || []) tally[r.sentiment] = (tally[r.sentiment] || 0) + 1;
        const marks = ['bad', 'warning', 'neutral', 'good'].filter(s => tally[s]).map(s => {
            const mark = l2bMark(s);
            mark.textContent = `${tally[s]} ${mark.textContent}`;
            return mark;
        });
        if (p.isUnderReview) marks.push(l2bMark('UnderReview'));
        else if (!marks.length) marks.push(el('span', { class: 'dim', text: 'no risks published' }));
        return review(p.name, marks, [
            ...(p.risks || []).map(r => el('div', { class: 'l2b-risk' }, [
                el('span', { class: 'l2b-risk-name', text: r.name }),
                el('span', { class: 'l2b-risk-head' }, [el('span', { class: 'l2b-risk-value', text: r.value || '—' }), r.detail ? el('span', { class: 'dim', text: r.detail }) : null, l2bMark(r.sentiment)]),
                r.description ? el('div', { class: 'l2b-risk-text', text: r.description }) : null
            ])),
            ...(p.metrics || []).map(m => detailRow(m.name, el('span', { text: `${l2bMetric(m)}${m.isEstimated ? ' (estimate)' : ''}` })))
        ]);
    }, 'https://ethbeat.org/defi/liquid-staking');
    fill('l2bCrops', 'l2bCropsMeta', crops, p => review(p.name,
        L2B_CROPS.map(([key, label]) => {
            const mark = l2bMark(p.review?.[key]?.sentiment);
            mark.textContent = `${label}: ${mark.textContent}`;
            return mark;
        }),
        [
            ...L2B_CROPS.filter(([key]) => p.review?.[key]).map(([key, label]) => {
                const c = p.review[key];
                const part = (title, list) => (list?.length ? [el('div', { class: 'dim', text: title }), el('ul', {}, list.map(t => el('li', { text: t })))] : []);
                return el('div', { class: 'l2b-risk' }, [
                    el('span', { class: 'l2b-risk-name', text: label }),
                    el('span', { class: 'l2b-risk-head' }, [l2bMark(c.sentiment), c.license?.name ? extLink(c.license.url, c.license.name) : null]),
                    el('div', { class: 'l2b-risk-text' }, [...part('Found', c.found), ...part('Missing', c.missing), ...part('Also', c.alsoConsidered), ...part('Not reviewed', c.notReviewed)])
                ]);
            }),
            p.url ? extLink(p.url, 'Full review') : null
        ]
    ), 'https://ethbeat.org');
    return Boolean(defi && crops);
}
function l2bMetric(m) {
    if (!Number.isFinite(m.value)) return '—';
    if (m.unit === 'usd') return fmtUsd(m.value);
    if (m.unit === 'fraction' || m.unit === 'percent') return Viz.fmtPct(m.unit === 'fraction' ? m.value * 100 : m.value, 2);
    return `${m.value.toLocaleString(undefined, { maximumFractionDigits: m.value < 100 ? 4 : 0 })} ${m.unit === 'eth' ? 'ETH' : m.unit || ''}`.trim();
}
