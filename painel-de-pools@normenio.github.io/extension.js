// SPDX-License-Identifier: GPL-2.0-or-later
// Painel de Pools — indicador da barra superior do GNOME Shell 46.
// Mostra o total de taxas a coletar das posições abertas. Fonte escolhida nas
// Configurações: API pública da Krystal (feePending + farmRewardsPending, como o
// painel web) ou Uniswap v3 direto da blockchain (uniswap.js).

import GObject from 'gi://GObject';
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import Soup from 'gi://Soup';
import St from 'gi://St';
import Clutter from 'gi://Clutter';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import {httpJSON} from './net.js';
import {fetchUniswap} from './uniswap.js';
import {addPoint, hourly, summary, positionDay, DAY} from './stats.js';

const API = 'https://api.krystal.app/all';
const ADDR_RE = /^0x[0-9a-fA-F]{40}$/;
const usd = new Intl.NumberFormat('pt-BR', {style: 'currency', currency: 'USD', currencyDisplay: 'narrowSymbol'});
const fmt = v => usd.format(v || 0);

// Cache da leitura da Uniswap (posições já fechadas etc.), guardado entre sessões.
const CACHE_FILE = GLib.build_filenamev([GLib.get_user_cache_dir(), 'painel-de-pools', 'uniswap.json']);

// Histórico local (valor e taxas a coletar), até 30 dias: gráficos, ganho e projeção.
const HIST_FILE = GLib.build_filenamev([GLib.get_user_cache_dir(), 'painel-de-pools', 'historico.json']);

Gio._promisify(Gio.File.prototype, 'load_contents_async', 'load_contents_finish');
Gio._promisify(Gio.File.prototype, 'replace_contents_bytes_async', 'replace_contents_finish');
Gio._promisify(Gio.File.prototype, 'make_directory_async', 'make_directory_finish');

async function loadJSON(path, cancellable) {
    try {
        const [bytes] = await Gio.File.new_for_path(path).load_contents_async(cancellable);
        return JSON.parse(new TextDecoder().decode(bytes));
    } catch {
        return {};
    }
}

async function saveJSON(path, obj, cancellable) {
    const file = Gio.File.new_for_path(path);
    try {
        await file.get_parent().make_directory_async(GLib.PRIORITY_DEFAULT, cancellable);
    } catch (e) {
        if (!e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.EXISTS))
            return;
    }
    try {
        const bytes = new GLib.Bytes(new TextEncoder().encode(JSON.stringify(obj)));
        await file.replace_contents_bytes_async(bytes, null, false, Gio.FileCreateFlags.REPLACE_DESTINATION, cancellable);
    } catch (e) {
        if (!e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
            console.warn(`Painel de Pools: não foi possível gravar ${path}: ${e.message}`);
    }
}

const STABLES = new Set(['USDC', 'USDT', 'USDT0', 'USDC.E', 'DAI', 'BUSD', 'USDBC', 'FDUSD', 'USDE', 'USDS',
    'PYUSD', 'TUSD', 'LUSD', 'FRAX']);
const isStable = s => STABLES.has(s.toUpperCase().replace('₮', 'T'));
const num = new Intl.NumberFormat('pt-BR', {maximumSignificantDigits: 5});
const pct = new Intl.NumberFormat('pt-BR', {maximumFractionDigits: 2});
const GREEN = '#57e389', RED = '#ff7b63';
// Cores em RGBA de 0 a 1, para o cairo.
const rgba = (h, a = 1) => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16) / 255).concat(a);
const BLUE = rgba('#3584e4'), TEAL = rgba('#26a269');

// Mostra o par como a Uniswap: a moeda estável fica como cotação (ex.: AAVE/USDC).
function orient(r) {
    let base = r.s0, quote = r.s1, price = r.price, lo = r.lo, hi = r.hi, vb = r.v0, vq = r.v1;
    if (isStable(r.s0) && !isStable(r.s1)) {
        [base, quote, price, lo, hi, vb, vq] = [r.s1, r.s0, 1 / r.price, 1 / r.hi, 1 / r.lo, r.v1, r.v0];
    }
    const value = (vb || 0) + (vq || 0);
    return {...r, base, quote, price, lo, hi, value, share: value > 0 ? vb / value : 0};
}

// Cores da rosca de alocação.
const PALETTE = ['#3ec7b0', '#6b8afd', '#c18cf2', '#f5c04a', '#f78c6b', '#57c7e3', '#e66f8f', '#9bd16b'];
const signed = v => `${v >= 0 ? '▲' : '▼'} ${pct.format(Math.abs(v))}%`;

const CARD = 'padding: 8px 10px; border-radius: 10px; background-color: rgba(127, 127, 127, 0.12);';
const dim = actor => {
    actor.opacity = 160;
    return actor;
};

const sumQ = arr => (arr || []).reduce((s, a) => s + (a?.quotes?.usd?.value || 0), 0);

const PoolsIndicator = GObject.registerClass(
class PoolsIndicator extends PanelMenu.Button {
    constructor(ext) {
        super(0.0, 'Painel de Pools');
        this._ext = ext;
        this._settings = ext.getSettings();
        this._session = new Soup.Session({timeout: 30});
        this._cancellable = null;
        this._timerId = 0;
        this._ioCancellable = new Gio.Cancellable();
        this._uniCache = {};
        this._hist = {};
        // Cache e histórico são lidos sem bloquear; a primeira atualização espera por eles.
        this._loaded = Promise.all([loadJSON(CACHE_FILE, this._ioCancellable), loadJSON(HIST_FILE, this._ioCancellable)])
            .then(([cache, hist]) => {
                this._uniCache = cache;
                this._hist = hist;
            });

        const box = new St.BoxLayout({style_class: 'panel-status-menu-box'});
        box.add_child(new St.Icon({
            gicon: Gio.icon_new_for_string(`${ext.path}/icons/pools-symbolic.svg`),
            style_class: 'system-status-icon',
        }));
        this._label = new St.Label({text: '…', y_align: Clutter.ActorAlign.CENTER});
        box.add_child(this._label);
        this.add_child(box);

        this._buildMenu();

        this._settingsIds = [
            this._settings.connect('changed::wallet', () => this._refresh()),
            this._settings.connect('changed::source', () => this._refresh()),
            this._settings.connect('changed::refresh-minutes', () => this._armTimer()),
        ];

        this._refresh();
        this._armTimer();
    }

    _buildMenu() {
        const item = new PopupMenu.PopupBaseMenuItem({reactive: false, can_focus: false});
        const box = new St.BoxLayout({vertical: true, x_expand: true, style: 'min-width: 440px; spacing: 8px;'});
        item.add_child(box);
        this.menu.addMenuItem(item);

        // Abas: Resumo (indicadores, projeção, alocação) e Posições (cartões).
        const tabs = new St.BoxLayout({style: 'spacing: 6px;'});
        this._pages = {};
        this._tabButtons = {};
        for (const [key, text] of [['resumo', 'Resumo'], ['posicoes', 'Posições']]) {
            const b = new St.Button({label: text, can_focus: true, x_expand: true,
                style_class: 'button', style: 'padding: 4px 10px;'});
            b.connect('clicked', () => this._showPage(key));
            tabs.add_child(b);
            this._tabButtons[key] = b;
        }
        box.add_child(tabs);

        const scrollOf = child => {
            const scroll = new St.ScrollView({
                hscrollbar_policy: St.PolicyType.NEVER,
                vscrollbar_policy: St.PolicyType.AUTOMATIC,
                overlay_scrollbars: false, // barra ao lado, sem cobrir os valores
                style: 'max-height: 520px;',
            });
            if (scroll.set_child)
                scroll.set_child(child);
            else
                scroll.add_actor(child);
            box.add_child(scroll);
            return scroll;
        };

        // ---- Resumo ----
        const sum = new St.BoxLayout({vertical: true, style: 'spacing: 8px; padding-right: 10px;'});
        this._pages.resumo = scrollOf(sum);
        const grid = [0, 1, 2].map(() => {
            const row = new St.BoxLayout({style: 'spacing: 8px;'});
            sum.add_child(row);
            return row;
        });
        const tile = (row, title) => {
            const t = new St.BoxLayout({vertical: true, x_expand: true, style: `${CARD} spacing: 2px;`});
            t.add_child(dim(new St.Label({text: title, style: 'font-size: 0.85em;'})));
            const v = new St.Label({text: '—', style: 'font-size: 1.3em; font-weight: bold;'});
            t.add_child(v);
            const sub = dim(new St.Label({text: '', style: 'font-size: 0.8em;'}));
            grid[row].add_child(t);
            return {t, v, sub};
        };
        const graph = (t, draw) => {
            const a = new St.DrawingArea({style: 'height: 30px; margin: 2px 0;', x_expand: true});
            a.connect('repaint', draw);
            t.t.add_child(a);
            t.t.add_child(t.sub);
            return a;
        };
        this._tValue = tile(0, 'Valor total');
        this._gValue = graph(this._tValue, a => this._drawLine(a, 'v', [0.96, 0.42, 0.42]));
        this._tFees = tile(0, 'Taxas a coletar');
        this._gFees = graph(this._tFees, a => this._drawLine(a, 'f', [0.34, 0.89, 0.54]));
        this._tGain = tile(1, 'Ganho 24h');
        this._gGain = graph(this._tGain, a => this._drawBars(a));
        this._tApr = tile(1, 'APR atual');
        this._tApr.t.add_child(this._tApr.sub);
        this._tRange = tile(2, 'Em range');
        this._dots = new St.BoxLayout({style: 'spacing: 4px; margin: 4px 0;'});
        this._tRange.t.add_child(this._dots);
        this._tRange.t.add_child(this._tRange.sub);
        this._tProj = tile(2, 'Rende por mês');
        this._tProj.t.add_child(this._tProj.sub);

        // Alocação por pool: rosca com o total no meio e a legenda ao lado.
        const alloc = new St.BoxLayout({vertical: true, style: `${CARD} spacing: 6px;`});
        alloc.add_child(dim(new St.Label({text: 'Alocação por pool', style: 'font-size: 0.85em;'})));
        const ab = new St.BoxLayout({style: 'spacing: 12px;'});
        const donutBox = new St.Widget({layout_manager: new Clutter.BinLayout(), style: 'width: 120px; height: 120px;'});
        this._donut = new St.DrawingArea({style: 'width: 120px; height: 120px;'});
        this._donutId = this._donut.connect('repaint', a => this._drawDonut(a));
        donutBox.add_child(this._donut);
        const center = new St.BoxLayout({vertical: true, x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER});
        center.add_child(dim(new St.Label({text: 'Total', style: 'font-size: 0.8em;', x_align: Clutter.ActorAlign.CENTER})));
        this._donutTotal = new St.Label({text: '—', style: 'font-weight: bold;', x_align: Clutter.ActorAlign.CENTER});
        center.add_child(this._donutTotal);
        this._donutCount = dim(new St.Label({text: '', style: 'font-size: 0.8em;', x_align: Clutter.ActorAlign.CENTER}));
        center.add_child(this._donutCount);
        donutBox.add_child(center);
        ab.add_child(donutBox);
        this._legend = new St.BoxLayout({vertical: true, x_expand: true, style: 'spacing: 5px;', y_align: Clutter.ActorAlign.CENTER});
        ab.add_child(this._legend);
        alloc.add_child(ab);
        sum.add_child(alloc);

        // ---- Posições ----
        this._cards = new St.BoxLayout({vertical: true, style: 'spacing: 6px; padding-right: 10px;'});
        this._pages.posicoes = scrollOf(this._cards);

        this._statusLabel = dim(new St.Label({text: '', style: 'font-size: 0.85em;'}));
        this._statusLabel.clutter_text.line_wrap = true;
        box.add_child(this._statusLabel);

        this._showPage('resumo');

        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        this.menu.addAction('Atualizar agora', () => this._refresh());
        this.menu.addAction('Abrir painel', () => {
            const url = this._settings.get_string('dashboard-url').trim();
            if (url)
                Gio.AppInfo.launch_default_for_uri(url, null);
        });
        this.menu.addAction('Configurações', () => this._ext.openPreferences());
    }

    _showPage(key) {
        for (const [k, page] of Object.entries(this._pages)) {
            page.visible = k === key;
            this._tabButtons[k].style = `padding: 4px 10px;${k === key ? ' font-weight: bold;' : ''}`;
            this._tabButtons[k].opacity = k === key ? 255 : 150;
        }
    }

    // Linha com área (valor ou taxas) sobre o histórico disponível, até 30 dias.
    _drawLine(area, key, [r, g, b]) {
        const cr = area.get_context();
        const [w, h] = area.get_surface_size();
        const pts = (this._hist.points || []).filter(p => typeof p[key] === 'number');
        if (pts.length >= 2) {
            const t0 = pts[0].t, dt = Math.max(1, pts.at(-1).t - t0);
            const vals = pts.map(p => p[key]);
            const max = Math.max(...vals), min = Math.min(...vals), span = max - min || 1;
            const xy = p => [(p.t - t0) / dt * (w - 2) + 1, h - 2 - (p[key] - min) / span * (h - 4)];
            cr.setLineWidth(1.5);
            cr.moveTo(...xy(pts[0]));
            for (const p of pts.slice(1))
                cr.lineTo(...xy(p));
            cr.setSourceRGBA(r, g, b, 1);
            cr.strokePreserve();
            cr.lineTo(w - 1, h);
            cr.lineTo(1, h);
            cr.closePath();
            cr.setSourceRGBA(r, g, b, 0.15);
            cr.fill();
        }
        cr.$dispose();
    }

    // Barras: ganho de cada uma das últimas 24 horas.
    _drawBars(area) {
        const cr = area.get_context();
        const [w, h] = area.get_surface_size();
        const bars = hourly(this._hist.points || [], Date.now());
        const max = Math.max(...bars);
        if (max > 0) {
            const bw = w / 24;
            bars.forEach((v, i) => {
                const bh = Math.max(1, v / max * (h - 2));
                cr.rectangle(i * bw + 1, h - bh, Math.max(1, bw - 2), bh);
            });
            cr.setSourceRGBA(0.42, 0.54, 0.99, 0.85);
            cr.fill();
        }
        cr.$dispose();
    }

    _drawDonut(area) {
        const cr = area.get_context();
        const [w, h] = area.get_surface_size();
        const rows = this._rows || [];
        const total = rows.reduce((s, r) => s + r.value, 0);
        const cx = w / 2, cy = h / 2, rad = Math.min(w, h) / 2 - 8;
        cr.setLineWidth(14);
        if (total > 0) {
            let a = -Math.PI / 2;
            rows.forEach((r, i) => {
                const da = r.value / total * 2 * Math.PI;
                cr.arc(cx, cy, rad, a + 0.02, a + da - 0.02);
                cr.setSourceRGBA(...rgba(PALETTE[i % PALETTE.length]));
                cr.stroke();
                a += da;
            });
        }
        cr.$dispose();
    }

    _bar(r) {
        // Barra de distribuição: parte azul = moeda base, verde = cotação;
        // o triângulo marca o preço atual dentro da faixa (na ponta se estiver fora).
        const area = new St.DrawingArea({style: 'height: 12px;', x_expand: true});
        area.connect('repaint', a => {
            const cr = a.get_context();
            const [w] = a.get_surface_size();
            const y = 6, bh = 4, split = Math.round(w * r.share);
            cr.setSourceRGBA(...BLUE);
            cr.rectangle(0, y, split, bh);
            cr.fill();
            cr.setSourceRGBA(...TEAL);
            cr.rectangle(split, y, w - split, bh);
            cr.fill();
            let pos = r.hi > r.lo ? (r.price - r.lo) / (r.hi - r.lo) : 0.5;
            pos = Math.min(1, Math.max(0, pos));
            const x = 4 + pos * (w - 8);
            cr.setSourceColor(a.get_theme_node().get_foreground_color());
            cr.moveTo(x - 4, 0);
            cr.lineTo(x + 4, 0);
            cr.lineTo(x, y - 1);
            cr.closePath();
            cr.fill();
            cr.$dispose();
        });
        return area;
    }

    // Cartão da posição, no estilo da página da pool do painel web.
    _card(r) {
        const card = new St.BoxLayout({vertical: true, style: `${CARD} spacing: 6px; padding: 10px 12px;`});
        const label = (text, style = '') => new St.Label({text, style, y_align: Clutter.ActorAlign.CENTER});
        const row = (...kids) => {
            const b = new St.BoxLayout({style: 'spacing: 6px;'});
            kids.forEach(k => b.add_child(k));
            return b;
        };

        // Cabeçalho: par, número, rede/protocolo/taxa e a situação.
        const name = row(label(`${r.base}/${r.quote}`, 'font-weight: bold; font-size: 1.05em;'));
        if (r.id)
            name.add_child(dim(label(`#${r.id}`, 'font-size: 0.85em;')));
        name.x_expand = true;
        const chip = label(r.inRange ? 'Em range' : 'Fora do range',
            `font-size: 0.8em; font-weight: bold; padding: 2px 8px; border-radius: 99px; color: ${r.inRange ? GREEN : RED};` +
            `background-color: ${r.inRange ? 'rgba(87, 227, 137, 0.15)' : 'rgba(255, 123, 99, 0.15)'};`);
        card.add_child(row(name, chip));
        card.add_child(dim(label([r.chain, r.project, r.fee != null ? `${pct.format(r.fee)}%` : null]
            .filter(Boolean).join(' · '), 'font-size: 0.85em;')));

        // Valor da posição e, quando a fonte informa, o depositado e o resultado.
        const hero = new St.BoxLayout({style: 'margin-top: 4px;'});
        const left = new St.BoxLayout({vertical: true, x_expand: true});
        left.add_child(dim(label('Valor da posição', 'font-size: 0.85em;')));
        left.add_child(label(fmt(r.value), 'font-size: 1.6em; font-weight: bold;'));
        hero.add_child(left);
        if (typeof r.deposited === 'number') {
            const right = new St.BoxLayout({vertical: true});
            right.add_child(dim(label('Depositado', 'font-size: 0.85em;', )));
            right.add_child(label(fmt(r.deposited), 'font-weight: bold;'));
            if (typeof r.pnl === 'number') {
                right.add_child(label(`${r.pnl >= 0 ? '▲ +' : '▼ '}${fmt(r.pnl)}${typeof r.roi === 'number' ? `  ${r.roi >= 0 ? '+' : ''}${pct.format(r.roi)}%` : ''}`,
                    `font-size: 0.85em; color: ${r.pnl >= 0 ? GREEN : RED};`));
            }
            [...right.get_children()].forEach(c => (c.x_align = Clutter.ActorAlign.END));
            hero.add_child(right);
        }
        card.add_child(hero);

        // Faixa, barra de distribuição e composição.
        const range = new St.BoxLayout();
        range.add_child(dim(label(`${num.format(r.lo)} → ${num.format(r.hi)} ${r.quote}`, 'font-size: 0.85em;')));
        range.get_first_child().x_expand = true;
        const sb = Math.round(r.share * 100);
        range.add_child(dim(label(`${sb}% ${r.base} · ${100 - sb}% ${r.quote}`, 'font-size: 0.8em;')));
        card.add_child(range);
        card.add_child(this._bar(r));

        // Três indicadores: pendentes, ganho 24h e APR médio (ou projeção do mês).
        const tiles = new St.BoxLayout({style: 'spacing: 6px; margin-top: 2px;'});
        const mini = (title, value, sub, color = '') => {
            const t = new St.BoxLayout({vertical: true, x_expand: true,
                style: 'padding: 6px 8px; border-radius: 8px; background-color: rgba(127, 127, 127, 0.10);'});
            t.add_child(dim(label(title, 'font-size: 0.8em;')));
            t.add_child(label(value, `font-weight: bold;${color ? ` color: ${color};` : ''}`));
            if (sub)
                t.add_child(dim(label(sub, 'font-size: 0.75em;')));
            tiles.add_child(t);
        };
        mini('Pendentes', fmt(r.pending), typeof r.feesTotal === 'number' ? `Total ${fmt(r.feesTotal)}` : 'a coletar', GREEN);
        if (r.day == null)
            mini('Ganho 24h', '—', 'coletando dados…');
        else
            mini('Ganho 24h', fmt(r.day), `APR 24h ${pct.format(r.value > 0 ? r.day * 365 / r.value * 100 : 0)}%${r.dayPartial ? ' (est.)' : ''}`);
        if (typeof r.days === 'number' && typeof r.deposited === 'number' && r.deposited > 0 && typeof r.feesTotal === 'number') {
            mini('APR médio', `${pct.format(r.feesTotal / r.deposited / r.days * 365 * 100)}%`,
                `em ${pct.format(r.days)} dias`);
        } else {
            mini('Rende no mês', r.day == null ? '—' : fmt(r.day * 30), r.day == null ? '' : 'no ritmo de 24h');
        }
        card.add_child(tiles);
        return card;
    }

    _armTimer() {
        if (this._timerId)
            GLib.source_remove(this._timerId);
        const min = Math.max(1, this._settings.get_int('refresh-minutes'));
        this._timerId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, min * 60, () => {
            this._refresh();
            return GLib.SOURCE_CONTINUE;
        });
    }

    async _refresh() {
        const addr = this._settings.get_string('wallet').trim();
        if (!ADDR_RE.test(addr)) {
            this._label.text = 'Configurar';
            this._statusLabel.text = 'Informe a carteira em Configurações.';
            return;
        }

        this._cancellable?.cancel();
        const cancellable = this._cancellable = new Gio.Cancellable();
        this._statusLabel.text = 'Atualizando…';
        await this._loaded;
        if (cancellable.is_cancelled())
            return;

        const source = this._settings.get_string('source');
        try {
            let rows, notes = [];
            if (source === 'uniswap') {
                const r = await fetchUniswap(this._session, addr, cancellable, this._uniCache);
                saveJSON(CACHE_FILE, this._uniCache, this._ioCancellable);
                rows = r.rows;
                if (r.failed.length)
                    notes.push(`sem resposta: ${r.failed.join(', ')}`);
                if (r.unpriced.length)
                    notes.push(`sem cotação: ${r.unpriced.join(', ')}`);
            } else {
                rows = await this._fetchKrystal(addr, cancellable);
            }
            this._show(rows, source === 'uniswap' ? 'Uniswap v3' : 'Krystal', notes);
        } catch (e) {
            if (e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED) || cancellable.is_cancelled())
                return;
            this._statusLabel.text = `Falha ao atualizar: ${e.message}`;
            if (this._label.text === '…')
                this._label.text = '—';
        }
    }

    async _fetchKrystal(addr, cancellable) {
        // refreshAll=true: sem isso a Krystal devolve taxas pendentes em cache.
        const url = `${API}/v2/lp/userPositions?addresses=${addr}&walletAddress=${addr}` +
            '&quoteSymbols=usd&offset=0&orderBy=liquidity&positionStatus=open&limit=1000' +
            '&isIncludeSpamPosition=false&refreshAll=true';
        const data = await httpJSON(this._session, url, {cancellable});
        return (data?.positions || []).map(p => {
            const a = p.currentAmounts || [];
            return {
                id: String(p.tokenId ?? ''), project: p.pool?.project || '',
                chain: p.chainName ? p.chainName[0].toUpperCase() + p.chainName.slice(1) : '?',
                s0: a[0]?.token?.symbol || '?', s1: a[1]?.token?.symbol || '?',
                fee: typeof p.pool?.fees?.[0] === 'number' ? p.pool.fees[0] : null,
                // Só a Krystal informa aporte, resultado, ganho 24h e taxas já coletadas.
                deposited: p.initialUnderlyingValue, pnl: p.pnl, roi: p.returnOnInvestment,
                day: p.earning24h,
                feesTotal: sumQ(p.feesClaimed) + sumQ(p.farmRewardsClaimed) + sumQ(p.feePending) + sumQ(p.farmRewardsPending),
                days: p.openedTime ? Math.max((Date.now() / 1000 - p.openedTime) / 86400, 0.01) : null,
                price: p.pool?.price, lo: p.minPrice, hi: p.maxPrice,
                v0: a[0]?.quotes?.usd?.value || 0, v1: a[1]?.quotes?.usd?.value || 0,
                pending: sumQ(p.feePending) + sumQ(p.farmRewardsPending),
                inRange: p.status === 'IN_RANGE',
            };
        });
    }

    _show(raw, sourceName, notes = []) {
        const rows = raw.map(orient);
        const total = rows.reduce((s, r) => s + r.pending, 0);
        const value = rows.reduce((s, r) => s + r.value, 0);
        const inRange = rows.filter(r => r.inRange).length;

        this._label.text = fmt(total);

        // Histórico (por carteira e fonte) e números calculados a partir dele.
        const now = Date.now();
        const who = `${this._settings.get_string('wallet').trim().toLowerCase()}:${sourceName}`;
        addPoint(this._hist, who, {t: now, f: total, v: value,
            p: Object.fromEntries(rows.map(r => [`${r.chain}:${r.id}`, r.pending]))});
        for (const r of rows) {
            if (r.day == null) {
                const d = positionDay(this._hist.points, now, `${r.chain}:${r.id}`);
                r.day = d?.day ?? null;
                r.dayPartial = d?.partial;
            }
        }
        saveJSON(HIST_FILE, this._hist, this._ioCancellable);
        const st = summary(this._hist.points, now, value);
        const days = st ? Math.max(1, Math.round(st.span / DAY)) : 0;

        this._tValue.v.text = fmt(value);
        this._tValue.sub.text = st?.valueChange != null && st.span >= 3600 * 1000
            ? `${signed(st.valueChange)} em ${st.span >= DAY ? `${days} d` : `${Math.round(st.span / 3600000)} h`}` : '';
        this._tFees.v.text = fmt(total);
        this._tFees.sub.text = `${rows.length} posições`;
        this._tGain.v.text = st ? fmt(st.day) : '—';
        this._tGain.sub.text = !st ? 'coletando dados…'
            : st.partial ? `estimado (${Math.round(st.span / 3600000)} h de histórico)`
                : st.yesterday != null ? `ontem ${fmt(st.yesterday)}` : 'últimas 24 h';
        this._tApr.v.text = st ? `${pct.format(st.apr)}%` : '—';
        this._tApr.sub.text = 'ganho 24h anualizado';
        this._tRange.v.text = `${inRange}/${rows.length}`;
        this._tRange.v.style = `font-size: 1.3em; font-weight: bold; color: ${inRange === rows.length ? GREEN : '#f5c04a'};`;
        this._tRange.sub.text = `${rows.length - inRange} fora`;
        this._dots.destroy_all_children();
        for (const r of rows) {
            this._dots.add_child(new St.Widget({style:
                `width: 10px; height: 10px; border-radius: 3px; background-color: ${r.inRange ? GREEN : RED};`}));
        }
        this._tProj.v.text = st ? fmt(st.perMonth) : '—';
        this._tProj.v.style = `font-size: 1.3em; font-weight: bold; color: ${GREEN};`;
        this._tProj.sub.text = st ? `${fmt(st.perDay)}/dia · ${fmt(st.perYear)}/ano${st.span >= DAY
            ? ` · média de ${days} d` : ' · estimado'}` : 'coletando dados…';
        for (const a of [this._gValue, this._gFees, this._gGain])
            a.queue_repaint();

        // Alocação: maiores primeiro.
        this._rows = [...rows].sort((x, y) => y.value - x.value);
        this._donutTotal.text = fmt(value);
        this._donutCount.text = `${rows.length} posições`;
        this._donut.queue_repaint();
        this._legend.destroy_all_children();
        this._rows.forEach((r, i) => {
            const line = new St.BoxLayout({style: 'spacing: 8px;'});
            line.add_child(new St.Widget({y_align: Clutter.ActorAlign.CENTER, style:
                `width: 10px; height: 10px; border-radius: 3px; background-color: ${PALETTE[i % PALETTE.length]};`}));
            const name = new St.BoxLayout({vertical: true, x_expand: true});
            name.add_child(new St.Label({text: `${r.base}/${r.quote}`, style: 'font-size: 0.9em; font-weight: bold;'}));
            name.add_child(dim(new St.Label({text: r.fee != null ? `${r.chain} · ${pct.format(r.fee)}%` : r.chain,
                style: 'font-size: 0.75em;'})));
            line.add_child(name);
            const right = new St.BoxLayout({vertical: true});
            right.add_child(new St.Label({text: `${pct.format(value > 0 ? r.value / value * 100 : 0)}%`,
                style: 'font-size: 0.9em; font-weight: bold;', x_align: Clutter.ActorAlign.END}));
            right.add_child(dim(new St.Label({text: fmt(r.value), style: 'font-size: 0.75em;', x_align: Clutter.ActorAlign.END})));
            line.add_child(right);
            this._legend.add_child(line);
        });

        // Agrupa por rede: título com o total da rede e os cartões abaixo.
        const groups = new Map();
        for (const r of rows) {
            if (!groups.has(r.chain))
                groups.set(r.chain, []);
            groups.get(r.chain).push(r);
        }
        const list = [...groups].map(([chain, ps]) => ({
            chain, ps: ps.sort((x, y) => y.value - x.value),
            pending: ps.reduce((s, r) => s + r.pending, 0),
            value: ps.reduce((s, r) => s + r.value, 0),
        })).sort((x, y) => y.value - x.value);

        this._cards.destroy_all_children();
        if (!list.length)
            this._cards.add_child(dim(new St.Label({text: 'Nenhuma posição aberta.'})));
        for (const g of list) {
            const h = new St.BoxLayout({style: 'margin-top: 4px;'});
            h.add_child(new St.Label({text: g.chain, x_expand: true, style: 'font-weight: bold;'}));
            h.add_child(dim(new St.Label({text: `${fmt(g.value)} · taxas ${fmt(g.pending)}`, style: 'font-size: 0.9em;'})));
            this._cards.add_child(h);
            for (const r of g.ps)
                this._cards.add_child(this._card(r));
        }

        const hhmm = GLib.DateTime.new_now_local().format('%H:%M');
        this._statusLabel.text = [`${sourceName} · atualizado às ${hhmm}`, ...notes].join('\n');
    }

    destroy() {
        this._cancellable?.cancel();
        this._ioCancellable.cancel();
        if (this._donutId) {
            this._donut.disconnect(this._donutId);
            this._donutId = 0;
        }
        if (this._timerId) {
            GLib.source_remove(this._timerId);
            this._timerId = 0;
        }
        for (const id of this._settingsIds || [])
            this._settings.disconnect(id);
        this._settingsIds = null;
        this._session?.abort();
        this._session = null;
        super.destroy();
    }
});

export default class PainelDePoolsExtension extends Extension {
    enable() {
        this._indicator = new PoolsIndicator(this);
        Main.panel.addToStatusArea(this.uuid, this._indicator);
    }

    disable() {
        this._indicator?.destroy();
        this._indicator = null;
    }
}
