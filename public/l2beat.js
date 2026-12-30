// ═════════════════════════════════════════════════════════════════════════
// L2BEAT data on a network's profile, from the API's own copy of it (the API collects it on a
// schedule; nothing here makes it ask L2BEAT): /scaling/:id, /scaling/:id/history, /tokens and
// /contracts, and /interop/chains.
//
// The risks and the reasoning behind them, value secured and transactions over time, the tokens
// and contracts, and the transfers in and out of the chain. The profile is the only place the
// dashboard shows L2BEAT's data.
//
// Loaded after profile.js and built from the helpers of app.js and profile.js. Every part is
// hidden until it has something to show, so an API without these routes, or one that has not
// collected the data yet, leaves no empty cards.
// All text from L2BEAT is set as text, never as markup.
// ═════════════════════════════════════════════════════════════════════════
// The API collects this data on a schedule and starts empty: what is not there yet (503) is
// looked for again after these waits, then left until the next visit.
const L2B_RETRY_MS = [15000, 45000, 120000];
const L2B_RANGES = [['30d', '30 days'], ['90d', '90 days'], ['1y', '1 year'], ['max', 'All']];
const L2B_SENTIMENT = {
    good: ['is-good', 'good'], warning: ['is-warning', 'warning'], bad: ['is-bad', 'bad'],
    neutral: ['', 'neutral'], UnderReview: ['', 'under review']
};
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
        if (wait && live()) setTimeout(() => { if (live()) void l2bUntilShown(look, live, attempt + 1); }, wait);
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
    const read = async (path, card, render) => {
        try {
            const d = await profileFetch(path);
            const body = live() ? render(d) : null;
            if (body) {
                cardBody(card).append(...[].concat(body));
                card.classList.remove('hidden');
            }
            return true;
        } catch (err) { return err?.status !== 503; }
    };
    const fill = (path, card, render) => l2bUntilShown(() => read(path, card, render), live);

    void fill('/interop/chains', cards.transfers, d => {
        const c = d.chains.find(x => x.chainId === chainId);
        return c ? l2bTransfersOf(c) : null;
    });
    // The rest is asked for only where L2BEAT lists the network; when that list itself did not
    // load, the API is left to say so (404), so one failure does not take these cards with it.
    if (state.l2beatProjects.length && !state.l2beat.has(chainId)) return;
    const base = `/scaling/${chainId}`;
    void fill(base, cards.risks, d => l2bRisks(d.l2Beat || {}));
    void fill(`${base}/tokens`, cards.tokens, d => l2bTokens(d, cards.tokens));
    void fill(`${base}/contracts`, cards.contracts, d => {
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
    void l2bUntilShown(() => load(), live);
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
