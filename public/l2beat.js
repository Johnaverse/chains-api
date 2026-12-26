// ═════════════════════════════════════════════════════════════════════════
// L2BEAT data (GET /l2beat/*): what L2BEAT's API provides beyond the headline figures.
//
// On a network's profile: the risks and the reasoning behind them, value secured and
// transactions over time, the tokens and contracts, and the transfers in and out of the chain.
// On the overview: the same history for all layer 2s and 3s, transfers per chain and per
// protocol, and the DeFi and CROPS reviews.
//
// Loaded after profile.js and built from the helpers of app.js and profile.js. Every part is
// hidden until it has something to show, so an API without these routes leaves no empty cards.
// All text from L2BEAT is set as text, never as markup.
// ═════════════════════════════════════════════════════════════════════════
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
// One choice out of a few, as the dashboard's chips.
function l2bChoice(host, options, current, onPick) {
    clear(host);
    for (const [key, label] of options) host.appendChild(el('button', {
        class: 'chip', type: 'button', 'aria-pressed': String(key === current), text: label,
        onclick: () => { if (key !== current) onPick(key); }
    }));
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

// Value secured and transactions, for one project (`base` = /l2beat/projects/<id>) or for all of
// them (/l2beat). Resolves to the charts there is data for: the series, then the split of today.
async function l2bHistory(base, range) {
    const [tvs, act] = await Promise.all([
        profileFetch(`${base}/tvs?range=${range}`).catch(() => null),
        profileFetch(`${base}/activity?range=${range}`).catch(() => null)
    ]);
    const charts = [], split = [];
    const last = tvs?.points?.at(-1);
    if (last) {
        charts.push(l2bChart('Value secured', host => Viz.lineChart(host, {
            points: tvs.points.map(p => ({ t: p.timestamp * 1000, value: p.totalTvs })), withTime: range === '30d' || range === '90d',
            valueFmt: fmtUsd, axisFmt: Viz.fmtAxisUsd, unit: 'Value secured (USD)', tableCaption: 'Value secured over time'
        })));
    }
    if (act?.points?.length) {
        charts.push(l2bChart('Transactions per day', host => Viz.lineChart(host, {
            points: act.points.map(p => ({ t: p.timestamp * 1000, value: p.txCount })),
            valueFmt: fmtNum, unit: 'Transactions', tableCaption: 'Transactions per day'
        })));
        // Only where user operations tell something else than transactions.
        if (act.points.some(p => p.uopsCount > p.txCount * 1.01)) {
            charts.push(l2bChart('User operations per day', host => Viz.lineChart(host, {
                points: act.points.map(p => ({ t: p.timestamp * 1000, value: p.uopsCount })),
                valueFmt: fmtNum, unit: 'User operations', tableCaption: 'User operations per day'
            })));
        }
    }
    if (last) {
        const bars = (title, names, values) => l2bChart(title, host => Viz.barChart(host, {
            data: Object.entries(values || {}).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]).map(([k, v]) => ({ label: names[k] || k, value: v })),
            valueFmt: fmtUsd, axisFmt: Viz.fmtAxisUsd, unit: 'Value secured (USD)', tableCaption: title
        }));
        split.push(bars('How the value got there', L2B_SOURCES, last.bySource), bars('What the value is', L2B_ASSETS, last.byCategory));
    }
    return [charts, split].filter(group => group.length);
}

// The charts with a period choice above them; a newer choice drops the answer to an older one.
function l2bHistoryPanel({ base, card, chips, host, live = () => true }) {
    let turn = 0;
    const load = async range => {
        const mine = ++turn;
        l2bChoice(chips, L2B_RANGES, range, load);
        host.setAttribute('aria-busy', 'true');
        const groups = await l2bHistory(base, range);
        if (mine !== turn || !live()) return;
        host.removeAttribute('aria-busy');
        if (!groups.length) {
            if (!host.childElementCount) return;
            clear(host);
            host.appendChild(emptyNote('L2BEAT has not answered for this period. Try again in a minute.'));
            return;
        }
        clear(host);
        card.classList.remove('hidden');
        for (const group of groups) host.appendChild(el('div', { class: 'l2b-charts' }, group.map(c => c.box)));
        for (const c of groups.flat()) c.paint();
        host.appendChild(l2bCredit());
    };
    return load;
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
    const fill = (path, card, render) => profileFetch(path).then(d => {
        if (!live()) return;
        const body = render(d);
        if (!body) return;
        cardBody(card).append(...[].concat(body));
        card.classList.remove('hidden');
    }).catch(() => { /* not covered, or not answering: the card stays hidden */ });

    fill('/l2beat/interop/chains', cards.transfers, d => {
        const c = d.chains.find(x => x.chainId === chainId);
        return c ? l2bTransfersOf(c) : null;
    });
    if (!state.l2beat.has(chainId)) return;
    const base = `/l2beat/projects/${chainId}`;
    fill(base, cards.risks, d => l2bRisks(d.project));
    fill(`${base}/tokens`, cards.tokens, d => l2bTokens(d, cards.tokens));
    fill(`${base}/contracts`, cards.contracts, d => {
        if (!d.count) return null;
        setCardMeta(cards.contracts, `${fmtNum(d.count)} · L2BEAT`);
        return [l2bMoreTable([
            { label: 'Name', cell: c => c.name },
            { label: 'Chain', cell: c => c.chain },
            { label: 'Address', cell: c => el('span', { class: 'mono', text: c.contractAddress }) }
        ], d.contracts, 'Contracts of the project'), l2bCredit(d.project.url)];
    });

    const chips = el('div', { class: 'chip-row', role: 'group', 'aria-label': 'Period' });
    cards.history.querySelector('.card-head').appendChild(el('div', { class: 'card-actions' }, [chips]));
    const host = cardBody(cards.history);
    l2bHistoryPanel({ base, card: cards.history, chips, host, live })('30d');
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
    const history = el('div');
    const open = async t => {
        clear(history);
        history.appendChild(el('p', { class: 'dim', text: `Loading ${t.symbol}…` }));
        const mine = history.firstChild;
        const h = await profileFetch(`/l2beat/tokens/${encodeURIComponent(t.tokenId)}?range=90d`).catch(() => null);
        if (history.firstChild !== mine) return;
        clear(history);
        if (!h?.points?.length) { history.appendChild(emptyNote(`No history for ${t.symbol}.`)); return; }
        const line = (title, key, valueFmt, axisFmt) => l2bChart(title, host => Viz.lineChart(host, {
            points: h.points.map(p => ({ t: p.timestamp * 1000, value: p[key] })), withTime: true, valueFmt, axisFmt, unit: title, tableCaption: title
        }));
        const charts = [line(`${t.symbol}: value, 90 days`, 'valueUsd', fmtUsd, Viz.fmtAxisUsd), line(`${t.symbol}: amount, 90 days`, 'amount', fmtNum, Viz.fmtAxisNum)];
        history.appendChild(el('div', { class: 'l2b-charts' }, charts.map(c => c.box)));
        for (const c of charts) c.paint();
        history.scrollIntoView({ block: 'nearest', behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
    };
    const columns = [
        { label: 'Token', cell: t => el('button', { class: 'l2b-link', type: 'button', title: `${t.name || t.symbol}: show its history`, text: t.symbol, onclick: () => open(t) }) },
        { label: 'Value', num: true, cell: t => fmtUsd(t.valueUsd) },
        { label: 'Share', num: true, cell: t => (total ? Viz.fmtPct(((t.valueUsd || 0) / total) * 100) : '—') },
        { label: 'Amount', num: true, cell: t => (Number.isFinite(t.amount) ? Math.round(t.amount).toLocaleString() : '—') },
        { label: 'How it got there', cell: t => [L2B_SOURCES[t.source] || t.source, (t.bridgedUsing?.bridges || []).map(b => b.name).join(', ')].filter(Boolean).join(' · ') },
        { label: 'Note', cell: t => [t.isGasToken && 'gas token', t.isAssociated && "the project's own", l2bWarning(t.bridgedUsing?.warning)].filter(Boolean).join(' · ') || '' }
    ];
    return [l2bMoreTable(columns, d.tokens, 'Tokens behind the value secured'), history, l2bCredit(d.project.url)];
}
function l2bWarning(w) { return typeof w === 'string' ? w : w?.value || null; }

function l2bTransfersOf(c) {
    const facts = [['Moved', fmtUsd(c.totalVolume)], ['In', fmtUsd(c.inflowsUsd)], ['Out', fmtUsd(c.outflowsUsd)],
        ['Transfers', fmtNum(c.totalTransferCount)], ['Average time', l2bSeconds(c.avgTransferTimeSeconds)]];
    return [
        el('div', {}, facts.map(([label, value]) => detailRow(label, el('span', { text: value })))),
        l2bMoreTable([
            { label: 'Bridge', cell: p => p.name },
            { label: 'Volume', num: true, cell: p => fmtUsd(p.volume) },
            { label: 'Transfers', num: true, cell: p => fmtNum(p.transferCount) }
        ], c.protocolsBreakdown || [], 'Bridges used'),
        l2bCredit('https://ethbeat.org/interop/summary')
    ];
}

// ── overview ─────────────────────────────────────────────────────────────
const l2bOverview = { started: false, range: '30d', width: 0, load: null, interop: 'chains' };

function renderL2BeatOverview({ force = false } = {}) {
    const width = byId('view-overview')?.clientWidth || 0;
    if (l2bOverview.started) {
        // A chart is laid out against its width; new data arrives with the next period or visit.
        if (force && width !== l2bOverview.width && l2bOverview.load) { l2bOverview.width = width; l2bOverview.load(l2bOverview.range); }
        return;
    }
    const anchor = byId('chartConcentration');
    if (!anchor || !byId('l2bHistoryCard')) return;
    l2bOverview.started = true;
    l2bOverview.width = width;
    // The cards are hidden and have no place on the page yet, so the one above them says when.
    renderWhenVisible(anchor.closest('.card'), () => {
        const load = l2bHistoryPanel({ base: '/l2beat', card: byId('l2bHistoryCard'), chips: byId('l2bHistoryRange'), host: byId('l2bHistory') });
        l2bOverview.load = range => { l2bOverview.range = range; return load(range); };
        l2bOverview.load(l2bOverview.range);
        renderL2BeatInterop();
        renderL2BeatReviews();
    });
}

async function renderL2BeatInterop() {
    const view = l2bOverview.interop;
    const host = byId('l2bInterop');
    const d = await profileFetch(`/l2beat/interop/${view}`).catch(() => null);
    if (view !== l2bOverview.interop) return;
    const items = d?.[view];
    if (!items?.length) {
        if (host.childElementCount) { clear(host); host.appendChild(emptyNote('L2BEAT has not answered. Try again in a minute.')); }
        return;
    }
    l2bChoice(byId('l2bInteropView'), [['chains', 'By chain'], ['protocols', 'By bridge']], view, key => { l2bOverview.interop = key; renderL2BeatInterop(); });
    const top = (list, key) => (list || []).slice(0, 3).map(x => x[key]).join(', ');
    const usd = (label, key) => ({ label, num: true, cell: x => fmtUsd(x[key]) });
    const columns = view === 'chains' ? [
        { label: 'Chain', cell: c => (c.chainId != null && state.byId.has(c.chainId) ? profileLink(c.chainId, c.name, 'l2b-link') : c.name) },
        usd('Moved', 'totalVolume'), usd('In', 'inflowsUsd'), usd('Out', 'outflowsUsd'),
        { label: 'Transfers', num: true, cell: c => fmtNum(c.totalTransferCount) },
        { label: 'Average time', num: true, cell: c => l2bSeconds(c.avgTransferTimeSeconds) },
        { label: 'Main bridges', cell: c => top(c.protocolsBreakdown, 'name') }
    ] : [
        { label: 'Bridge', cell: p => p.name },
        usd('Moved', 'totalVolume'),
        { label: 'Transfers', num: true, cell: p => fmtNum(p.totalTransferCount) },
        { label: 'Average time', num: true, cell: p => l2bTransferTime(p.avgTransferTime) },
        { label: 'Main chains', cell: p => top(p.chainsBreakdown, 'name') }
    ];
    clear(host);
    host.append(l2bMoreTable(columns, items, 'Transfers between chains in the last 24 hours', 10), l2bCredit('https://ethbeat.org/interop/summary'));
    byId('l2bInteropCard').classList.remove('hidden');
}
// One duration, or one per direction; the API also says when it does not know.
function l2bTransferTime(t) {
    if (Array.isArray(t?.splits)) return t.splits.map(s => `${s.label ? `${s.label} ` : ''}${l2bSeconds(s.duration)}`).join(' / ');
    return l2bSeconds(t?.duration);
}

async function renderL2BeatReviews() {
    const [defi, crops] = await Promise.all([profileFetch('/l2beat/defi').catch(() => null), profileFetch('/l2beat/crops').catch(() => null)]);
    if (!defi && !crops) return;
    byId('l2bReviews').classList.remove('hidden');
    const review = (name, marks, body) => el('details', { class: 'l2b-review' }, [
        el('summary', {}, [el('span', { class: 'l2b-review-name', text: name }), el('span', { class: 'l2b-review-marks' }, marks)]), ...body
    ]);
    const fill = (id, meta, count, rows, url) => {
        byId(id).append(...(rows.length ? [moreList(rows, { shown: 6 })] : [emptyNote('L2BEAT has not answered.')]), l2bCredit(url));
        if (count) byId(meta).textContent = fmtNum(count);
    };
    fill('l2bDefi', 'l2bDefiMeta', defi?.count, (defi?.projects || []).map(p => {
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
                el('span', { class: 'l2b-risk-head' }, [el('span', { class: 'l2b-risk-value', text: r.value || '—' }), r.secondLine ? el('span', { class: 'dim', text: r.secondLine }) : null, l2bMark(r.sentiment)]),
                r.description ? el('div', { class: 'l2b-risk-text', text: r.description }) : null
            ])),
            ...(p.metrics || []).map(m => detailRow(m.name, el('span', { text: `${l2bMetric(m)}${m.isEstimated ? ' (estimate)' : ''}` })))
        ]);
    }), 'https://ethbeat.org/defi/liquid-staking');
    fill('l2bCrops', 'l2bCropsMeta', crops?.count, (crops?.projects || []).map(p => review(p.name,
        L2B_CROPS.map(([key, label]) => {
            const mark = l2bMark(p.crops?.[key]?.sentiment);
            mark.textContent = `${label}: ${mark.textContent}`;
            return mark;
        }),
        [
            ...L2B_CROPS.filter(([key]) => p.crops?.[key]).map(([key, label]) => {
                const c = p.crops[key];
                const part = (title, list) => (list?.length ? [el('div', { class: 'dim', text: title }), el('ul', {}, list.map(t => el('li', { text: t })))] : []);
                return el('div', { class: 'l2b-risk' }, [
                    el('span', { class: 'l2b-risk-name', text: label }),
                    el('span', { class: 'l2b-risk-head' }, [l2bMark(c.sentiment), c.license?.name ? extLink(c.license.url, c.license.name) : null]),
                    el('div', { class: 'l2b-risk-text' }, [...part('Found', c.points), ...part('Missing', c.missing), ...part('Also', c.additionalConsiderations), ...part('Not reviewed', c.notReviewed)])
                ]);
            }),
            p.href ? extLink(p.href, 'Full review') : null
        ]
    )), 'https://ethbeat.org');
}
function l2bMetric(m) {
    if (!Number.isFinite(m.value)) return '—';
    if (m.unit === 'usd') return fmtUsd(m.value);
    if (m.unit === 'fraction' || m.unit === 'percent') return Viz.fmtPct(m.unit === 'fraction' ? m.value * 100 : m.value, 2);
    return `${m.value.toLocaleString(undefined, { maximumFractionDigits: m.value < 100 ? 4 : 0 })} ${m.unit === 'eth' ? 'ETH' : m.unit || ''}`.trim();
}
