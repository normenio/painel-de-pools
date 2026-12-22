// SPDX-License-Identifier: GPL-2.0-or-later
// Uniswap v3 lida direto da blockchain, por servidores RPC públicos.
// Taxas a coletar: simulação (eth_call) de collect() com a carteira como remetente,
// que devolve exatamente o que seria coletado. Nada é assinado nem enviado.
// Cotações em dólar: Binance (par XXXUSDT); stablecoins valem 1.

import {tr} from './i18n.js';
import {httpJSON} from './net.js';

const NPM = '0xC36442b4a4522E871399CD717aBDD847Ab11FE88';
const FACTORY = '0x1F98431c8aD98523631AE4a59f267346ea31F984';

export const NETWORKS = {
    ethereum: {name: 'Ethereum', rpc: 'https://ethereum-rpc.publicnode.com', npm: NPM, factory: FACTORY},
    arbitrum: {name: 'Arbitrum', rpc: 'https://arbitrum-one-rpc.publicnode.com', npm: NPM, factory: FACTORY},
    base: {
        name: 'Base', rpc: 'https://base-rpc.publicnode.com',
        npm: '0x03a520b32C04BF3bEEf7BEb72E919cf822Ed34f1', factory: '0x33128a8fC17869897dcE68Ed026d694621f6FDfD',
    },
    optimism: {name: 'Optimism', rpc: 'https://optimism-rpc.publicnode.com', npm: NPM, factory: FACTORY},
    polygon: {name: 'Polygon', rpc: 'https://polygon-bor-rpc.publicnode.com', npm: NPM, factory: FACTORY},
    avalanche: {
        name: 'Avalanche', rpc: 'https://avalanche-c-chain-rpc.publicnode.com',
        npm: '0x655C406EBFa14EE2006250925e54ec43AD184f8B', factory: '0x740b1c1de25031C31FF4fC9A62f554A55cdC1baD',
    },
    bnb: {
        name: 'BNB Chain', rpc: 'https://bsc-rpc.publicnode.com',
        npm: '0x7b8A01B39D58278b5DE7e48c8449c9f4F5170613', factory: '0xdB1d10011AD0Ff90774D0C6Bb92e5C5c8b4461F7',
    },
};

const SEL = {
    balanceOf: '0x70a08231',
    tokenOfOwnerByIndex: '0x2f745c59',
    positions: '0x99fbab88',
    collect: '0xfc6f7865',
    symbol: '0x95d89b41',
    decimals: '0x313ce567',
    getPool: '0x1698ee82',
    slot0: '0x3850c7bd',
};

const STABLES = new Set(['USDC', 'USDT', 'DAI', 'USDC.E', 'USDBC', 'USDT0', 'FDUSD', 'USDE', 'USDS',
    'BUSD', 'TUSD', 'LUSD', 'FRAX', 'PYUSD', 'USDT.E']);
const ALIAS = {WETH: 'ETH', 'WETH.E': 'ETH', WBTC: 'BTC', CBBTC: 'BTC', TBTC: 'BTC', BTCB: 'BTC',
    WBNB: 'BNB', WAVAX: 'AVAX', WMATIC: 'POL', MATIC: 'POL', WPOL: 'POL'};

const MAX128 = (1n << 128n) - 1n;
const pad = h => h.replace(/^0x/, '').toLowerCase().padStart(64, '0');
const encUint = n => pad(BigInt(n).toString(16));
const words = d => (d.replace(/^0x/, '').match(/.{64}/g) || []);
const u = w => BigInt(`0x${w}`);
const s = w => { const v = u(w); return v >= (1n << 255n) ? v - (1n << 256n) : v; };
const addr = w => `0x${w.slice(24)}`;
const hexToStr = h => new TextDecoder().decode(Uint8Array.from(h.match(/../g) || [], b => parseInt(b, 16))).replace(/\0/g, '');

function decodeSymbol(data) {
    const w = words(data);
    if (w.length >= 3)
        return hexToStr(w.slice(2).join('').slice(0, Number(u(w[1])) * 2));
    return w.length === 1 ? hexToStr(w[0]) : '?';
}

async function chainPositions(session, key, owner, cancellable, tokens, st, full) {
    const net = NETWORKS[key];
    // Várias chamadas eth_call num só pedido (JSON-RPC em lote), em blocos de 25.
    const batch = async list => {
        const out = [];
        for (let i = 0; i < list.length; i += 25) {
            const part = list.slice(i, i + 25);
            const body = part.map(([to, data, from], j) =>
                ({jsonrpc: '2.0', id: j, method: 'eth_call', params: [{to, data, ...(from ? {from} : {})}, 'latest']}));
            const res = await httpJSON(session, net.rpc, {body, cancellable});
            if (!Array.isArray(res))
                throw new Error(`${net.name}: ${res?.error?.message || tr('rpcUnexpected')}`);
            const byId = new Map(res.map(r => [r.id, r]));
            part.forEach((_, j) => {
                const r = byId.get(j);
                if (!r || r.error)
                    throw new Error(`${net.name}: ${r?.error?.message || tr('rpcError')}`);
                out.push(r.result);
            });
        }
        return out;
    };

    const enumerate = async (from, to) => (await batch([...Array(to - from).keys()].map(i =>
        [net.npm, SEL.tokenOfOwnerByIndex + pad(owner) + encUint(from + i)]))).map(r => u(words(r)[0]).toString());

    const [bal] = await batch([[net.npm, SEL.balanceOf + pad(owner)]]);
    const n = Number(u(words(bal)[0]));

    // Lista de NFTs da carteira, reaproveitando o cache (carteiras antigas têm
    // centenas de posições, e reler tudo esbarra no limite do RPC público).
    // Mint novo entra no fim da lista; se o último conhecido mudou de lugar,
    // houve transferência ou queima e a lista é lida de novo.
    let ids = st.ids;
    if (full || n < st.ids.length)
        ids = await enumerate(0, n);
    else if (n > st.ids.length) {
        const k = st.ids.length;
        if (!k)
            ids = await enumerate(0, n);
        else {
            const extra = await enumerate(k - 1, n);
            ids = extra[0] === st.ids[k - 1] ? [...st.ids, ...extra.slice(1)] : await enumerate(0, n);
        }
    }
    st.ids = ids;
    if (!n)
        return [];

    // Posições fechadas e já coletadas (sem liquidez e sem tokensOwed) ficam no
    // cache e não são relidas; a releitura completa (full) confere todas de novo.
    const closed = new Set(full ? [] : st.closed);
    const check = ids.filter(id => !closed.has(id));
    const raw = await batch(check.map(id => [net.npm, SEL.positions + encUint(id)]));
    const open = [];
    check.forEach((id, i) => {
        const w = words(raw[i]);
        const p = {id, t0: addr(w[2]), t1: addr(w[3]), fee: u(w[4]), tl: Number(s(w[5])), tu: Number(s(w[6])),
            liq: u(w[7]), f0: u(w[10]), f1: u(w[11])};
        // Sem liquidez não acumula taxa nova: o pendente é só tokensOwed.
        if (p.liq > 0n || p.f0 > 0n || p.f1 > 0n)
            open.push(p);
        else
            closed.add(id);
    });
    st.closed = ids.filter(id => closed.has(id));
    if (!open.length)
        return [];

    // Simulação de collect() só para as posições com liquidez (é a chamada mais pesada).
    const active = open.filter(p => p.liq > 0n);
    const cols = await batch(active.map(p =>
        [net.npm, SEL.collect + encUint(p.id) + pad(owner) + encUint(MAX128) + encUint(MAX128), owner]));
    active.forEach((p, i) => {
        const c = words(cols[i]);
        p.f0 = u(c[0]);
        p.f1 = u(c[1]);
    });

    const need = [...new Set(open.flatMap(p => [p.t0, p.t1]))].filter(a => !tokens.has(`${key}:${a}`));
    const meta = await batch(need.flatMap(a => [[a, SEL.symbol], [a, SEL.decimals]]));
    need.forEach((a, i) => tokens.set(`${key}:${a}`,
        {symbol: decodeSymbol(meta[2 * i]), decimals: Number(u(words(meta[2 * i + 1])[0]))}));

    const pools = (await batch(open.map(p => [net.factory, SEL.getPool + pad(p.t0) + pad(p.t1) + encUint(p.fee)])))
        .map(r => addr(words(r)[0]));
    const slots = await batch(pools.map(a => [a, SEL.slot0]));

    return open.map((p, i) => {
        const k0 = tokens.get(`${key}:${p.t0}`), k1 = tokens.get(`${key}:${p.t1}`);
        const sl = words(slots[i]);
        const sp = Number(u(sl[0])) / 2 ** 96, tick = Number(s(sl[1]));
        // Quantidades atuais a partir da liquidez e da faixa.
        const sa = 1.0001 ** (p.tl / 2), sb = 1.0001 ** (p.tu / 2), L = Number(p.liq);
        let a0 = 0, a1 = 0;
        if (sp <= sa)
            a0 = L * (sb - sa) / (sa * sb);
        else if (sp >= sb)
            a1 = L * (sb - sa);
        else {
            a0 = L * (sb - sp) / (sp * sb);
            a1 = L * (sp - sa);
        }
        // Preço e faixa em token1 por token0, já com as casas decimais.
        const dec = 10 ** (k0.decimals - k1.decimals);
        return {
            price: sp * sp * dec, lo: 1.0001 ** p.tl * dec, hi: 1.0001 ** p.tu * dec,
            id: p.id, chain: net.name, s0: k0.symbol, s1: k1.symbol, fee: Number(p.fee) / 10000,
            amt0: a0 / 10 ** k0.decimals, amt1: a1 / 10 ** k1.decimals,
            fee0: Number(p.f0) / 10 ** k0.decimals, fee1: Number(p.f1) / 10 ** k1.decimals,
            inRange: tick >= p.tl && tick < p.tu,
        };
    });
}

async function prices(session, symbols, cancellable) {
    const out = new Map();
    await Promise.all([...new Set(symbols)].map(async sym => {
        const S = sym.toUpperCase().replace('₮', 'T');
        if (STABLES.has(S)) {
            out.set(sym, 1);
            return;
        }
        const b = ALIAS[S] || S;
        try {
            const r = await httpJSON(session,
                `https://api.binance.com/api/v3/ticker/price?symbol=${encodeURIComponent(b)}USDT`, {cancellable});
            out.set(sym, Number(r.price) || null);
        } catch (e) {
            if (cancellable?.is_cancelled())
                throw e;
            out.set(sym, null); // sem par na Binance
        }
    }));
    return out;
}

const FULL_EVERY_MS = 24 * 3600 * 1000;

// Consulta todas as redes de NETWORKS.
// cache: objeto que a extensão guarda entre atualizações (e em disco); é
// atualizado aqui. Releitura completa uma vez por dia.
// Devolve {rows, failed, unpriced}; rows no formato comum da extensão:
// {chain, s0, s1, fee (% ou null), price, lo, hi (token1 por token0), v0, v1 (US$), pending, inRange}.
export async function fetchUniswap(session, owner, cancellable, cache = {}) {
    const keys = Object.keys(NETWORKS);
    if (cache.owner !== owner.toLowerCase()) {
        cache.owner = owner.toLowerCase();
        cache.nets = {};
        cache.fullAt = Date.now();
    }
    const full = Date.now() - (cache.fullAt || 0) > FULL_EVERY_MS;
    const tokens = new Map();
    const per = await Promise.allSettled(keys.map(k => {
        cache.nets[k] ??= {ids: [], closed: []};
        // Trabalha numa cópia: se a rede falhar no meio, o cache dela fica como estava.
        const st = {ids: [...cache.nets[k].ids], closed: [...cache.nets[k].closed]};
        return chainPositions(session, k, owner, cancellable, tokens, st, full).then(rows => {
            cache.nets[k] = st;
            return rows;
        });
    }));
    if (full && per.every(r => r.status === 'fulfilled'))
        cache.fullAt = Date.now();
    if (cancellable?.is_cancelled())
        throw per.find(r => r.status === 'rejected')?.reason ?? new Error('cancelled');

    const all = [], failed = [];
    per.forEach((r, i) => (r.status === 'fulfilled' ? all.push(...r.value) : failed.push(NETWORKS[keys[i]].name)));
    if (failed.length === keys.length)
        throw per[0].reason;

    const px = await prices(session, all.flatMap(r => [r.s0, r.s1]), cancellable);
    const unpriced = new Set();
    const rows = all.map(r => {
        const p0 = px.get(r.s0), p1 = px.get(r.s1);
        if (p0 == null) unpriced.add(r.s0);
        if (p1 == null) unpriced.add(r.s1);
        return {
            id: r.id, project: 'Uniswap V3', chain: r.chain, s0: r.s0, s1: r.s1, fee: r.fee,
            price: r.price, lo: r.lo, hi: r.hi,
            v0: r.amt0 * (p0 || 0), v1: r.amt1 * (p1 || 0),
            pending: r.fee0 * (p0 || 0) + r.fee1 * (p1 || 0),
            inRange: r.inRange,
        };
    });
    return {rows, failed, unpriced: [...unpriced]};
}
