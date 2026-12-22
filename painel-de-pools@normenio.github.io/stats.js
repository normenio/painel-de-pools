// SPDX-License-Identifier: GPL-2.0-or-later
// Histórico local (um ponto por atualização) e os números calculados a partir dele.
// Ponto: {t: ms, f: taxas a coletar (US$), v: valor nas pools (US$),
//         p: {rede:id: taxas a coletar da posição}}.
// A blockchain não guarda o "ganho por dia"; ele sai do quanto as taxas a coletar
// subiram entre um ponto e o seguinte. Quedas (coleta das taxas) são ignoradas.

const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;
const KEEP = 30 * DAY;

// Acrescenta o ponto e enxuga: 24 h com todos os pontos; antes disso, um a cada 30 min.
export function addPoint(hist, who, point) {
    if (hist.who !== who) {
        hist.who = who;
        hist.points = [];
    }
    const pts = [...(hist.points || []), point].filter(p => p.t > point.t - KEEP);
    const out = [];
    let lastOld = -Infinity;
    for (const p of pts) {
        if (p.t < point.t - DAY) {
            if (p.t - lastOld < 30 * 60 * 1000)
                continue;
            lastOld = p.t;
        }
        out.push(p);
    }
    hist.points = out;
    return hist;
}

// Soma das subidas das taxas a coletar entre `from` e `to`.
// `get` escolhe o número: o total (padrão) ou o de uma posição.
export function gain(points, from, to, get = p => p.f) {
    let g = 0;
    for (let i = 1; i < points.length; i++) {
        const a = points[i - 1], b = points[i];
        if (b.t <= from || b.t > to || a.t < from - 2 * HOUR)
            continue;
        const va = get(a), vb = get(b);
        if (typeof va !== 'number' || typeof vb !== 'number')
            continue;
        const d = vb - va;
        if (d > 0)
            g += d;
    }
    return g;
}

// Ganho de cada uma das últimas 24 horas (para o gráfico de barras).
export function hourly(points, now) {
    return [...Array(24).keys()].map(i => {
        const from = now - (24 - i) * HOUR;
        return gain(points, from, from + HOUR);
    });
}

// Resumo: ganho 24 h, de ontem, média diária (até 30 dias), APR e projeções.
// `span` é quanto histórico existe; com menos de 24 h, o ganho é proporcional.
export function summary(points, now, value) {
    if (points.length < 2)
        return null;
    const span = Math.min(now - points[0].t, KEEP);
    if (span < 15 * 60 * 1000)
        return null;
    const g24 = gain(points, now - DAY, now);
    const day = span >= DAY ? g24 : g24 * DAY / span;
    const yesterday = span >= 2 * DAY ? gain(points, now - 2 * DAY, now - DAY) : null;
    const avgDay = gain(points, now - span, now) / (span / DAY);
    const perDay = span >= DAY ? avgDay : day;
    return {
        span, partial: span < DAY,
        day, yesterday,
        apr: value > 0 ? day * 365 / value * 100 : 0,
        perDay, perMonth: perDay * 30, perYear: perDay * 365,
        avgDays: Math.min(30, span / DAY),
        valueChange: points[0].v > 0 ? (value - points[0].v) / points[0].v * 100 : null,
    };
}

// Ganho de uma posição nas últimas 24 h (proporcional se houver menos histórico).
export function positionDay(points, now, key) {
    const get = p => p.p?.[key];
    const own = points.filter(p => typeof get(p) === 'number');
    if (own.length < 2)
        return null;
    const span = Math.min(now - own[0].t, DAY);
    if (span < 15 * 60 * 1000)
        return null;
    return {day: gain(own, now - DAY, now, get) * DAY / span, partial: span < DAY};
}

export {DAY, HOUR};
